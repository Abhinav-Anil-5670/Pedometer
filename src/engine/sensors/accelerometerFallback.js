import {
  ACCELEROMETER_CONFIG,
  DATA_QUALITY,
  DIAGNOSTICS_LIMITS,
  PROVIDER_IDS,
  SOURCE_CLASSIFICATIONS,
} from '@/constants/tracking';
import { createRawObservation } from '@/engine/events/activityEvent';

/**
 * Pure, orientation-independent baseline accelerometer step detector.
 *
 * Signal processing pipeline:
 * 1. Validate sample finiteness, range, and timestamp monotonicity.
 * 2. Compute Euclidean magnitude sqrt(x^2 + y^2 + z^2) in m/s^2 (orientation independent).
 * 3. Track gravity component with a first-order low-pass EMA filter (alpha = 0.9).
 * 4. Subtract gravity estimate to obtain dynamic linear acceleration magnitude.
 * 5. Smooth residual with a light low-pass EMA filter to suppress high-frequency jitter.
 * 6. Detect peaks crossing `peakThresholdMps2` with hysteresis release and refractory
 *    period (`minStepIntervalMs = 280 ms`).
 * 7. Apply rhythmic movement gating (`confirmationStepsRequired = 3` peaks inside
 *    `maxBoutIntervalMs = 2000 ms`) before emitting accepted steps, rejecting isolated
 *    bumps, desk taps, and brief handling noise.
 *
 * Phase 1 baseline only: Phase 2 will add bandpass filtering and empirical tuning
 * against physical-device ground-truth datasets.
 */
export class AccelerometerStepDetector {
  constructor(config = {}) {
    this.config = { ...ACCELEROMETER_CONFIG, ...config };
    this.recordingEnabled = false;
    this.reset();
  }

  reset({ preserveRecordingFlag = false } = {}) {
    const keepRecording = preserveRecordingFlag ? this.recordingEnabled : false;
    this.gravityEstimate = null;
    this.smoothedDynamic = 0;
    this.prevSmoothed = 0;
    this.prevPrevSmoothed = 0;
    this.lastTimestampMs = null;
    this.lastPeakTimestampMs = null;
    this.aboveThreshold = false;
    this.armed = true;
    this.pendingPeaks = [];
    this.boutActive = false;
    this.stepSequence = 0;
    this.estimatedActiveBoutMs = 0;

    // Diagnostics counters
    this.sampleCount = 0;
    this.rejectedSampleCount = 0;
    this.detectedPeakCount = 0;
    this.acceptedStepCount = 0;
    this.rejectedPeakCount = 0;
    this.lastFilteredMagnitude = 0;
    this.recentIntervalsMs = [];
    this.recordedSamples = [];
    this.rejectedCandidates = [];
    this.recordingEnabled = keepRecording;
  }

  recordRejectedCandidate(timestampMs, reason, magnitude = null) {
    this.rejectedCandidates.push({
      t: Math.round(timestampMs),
      reason,
      m: typeof magnitude === 'number' && Number.isFinite(magnitude) ? Number(magnitude.toFixed(3)) : null,
    });
    if (this.rejectedCandidates.length > DIAGNOSTICS_LIMITS.maxRejectedCandidateEvents) {
      this.rejectedCandidates.shift();
    }
  }

  setRecordingEnabled(enabled) {
    this.recordingEnabled = Boolean(enabled);
    if (!this.recordingEnabled) {
      this.recordedSamples = [];
    }
  }

  /**
   * Processes one accelerometer sample.
   * Expects x, y, z in m/s^2 (use `processSampleInG` for expo-sensors raw output).
   * Returns { acceptedSteps: number, events: Array, rejected: boolean, reason: string|null, filteredMagnitude: number }.
   */
  processSample({ x, y, z, timestampMs, sessionId = null }) {
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof z !== 'number' ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z) ||
      typeof timestampMs !== 'number' ||
      !Number.isFinite(timestampMs)
    ) {
      this.rejectedSampleCount += 1;
      return {
        acceptedSteps: 0,
        events: [],
        rejected: true,
        reason: 'invalid_sample_values',
        filteredMagnitude: this.lastFilteredMagnitude,
      };
    }

    const magnitude = Math.sqrt(x * x + y * y + z * z);
    if (!Number.isFinite(magnitude) || magnitude > this.config.maxPlausibleAccelMps2) {
      this.rejectedSampleCount += 1;
      return {
        acceptedSteps: 0,
        events: [],
        rejected: true,
        reason: 'implausible_magnitude',
        filteredMagnitude: this.lastFilteredMagnitude,
      };
    }

    // Handle out-of-order timestamps safely
    if (this.lastTimestampMs !== null && timestampMs <= this.lastTimestampMs) {
      this.rejectedSampleCount += 1;
      return {
        acceptedSteps: 0,
        events: [],
        rejected: true,
        reason: 'non_monotonic_timestamp',
        filteredMagnitude: this.lastFilteredMagnitude,
      };
    }

    // Compute dt and reset filter state after long sensor pauses
    let dtMs = this.config.updateIntervalMs;
    if (this.lastTimestampMs !== null) {
      dtMs = timestampMs - this.lastTimestampMs;
      if (dtMs > this.config.maxSampleGapMs) {
        this.gravityEstimate = magnitude;
        this.smoothedDynamic = 0;
        this.prevSmoothed = 0;
        this.prevPrevSmoothed = 0;
        this.pendingPeaks = [];
        this.boutActive = false;
        this.armed = true;
      } else {
        this.recentIntervalsMs.push(dtMs);
        if (this.recentIntervalsMs.length > 50) {
          this.recentIntervalsMs.shift();
        }
      }
    }

    this.lastTimestampMs = timestampMs;
    this.sampleCount += 1;

    // Timestamp-aware low-pass filter adjustment for irregular sampling rates
    const nominalDt = this.config.updateIntervalMs;
    const gravityAlpha =
      dtMs > 0
        ? Math.pow(this.config.gravityAlpha, Math.max(0.25, Math.min(4, dtMs / nominalDt)))
        : this.config.gravityAlpha;

    if (this.gravityEstimate === null) {
      this.gravityEstimate = magnitude;
    } else {
      this.gravityEstimate = gravityAlpha * this.gravityEstimate + (1 - gravityAlpha) * magnitude;
    }

    const dynamicLinear = magnitude - this.gravityEstimate;
    const sAlpha = this.config.smoothingAlpha;
    this.prevPrevSmoothed = this.prevSmoothed;
    this.prevSmoothed = this.smoothedDynamic;
    this.smoothedDynamic = sAlpha * dynamicLinear + (1 - sAlpha) * this.smoothedDynamic;
    this.lastFilteredMagnitude = this.smoothedDynamic;

    if (this.recordingEnabled) {
      this.recordedSamples.push({
        t: Math.round(timestampMs),
        x: Number(x.toFixed(4)),
        y: Number(y.toFixed(4)),
        z: Number(z.toFixed(4)),
        m: Number(magnitude.toFixed(3)),
        f: Number(this.smoothedDynamic.toFixed(3)),
      });
      if (this.recordedSamples.length > DIAGNOSTICS_LIMITS.maxRecordedAccelSamples) {
        this.recordedSamples.shift();
      }
    }

    const threshold = this.config.peakThresholdMps2;
    const hysteresisLow = threshold * this.config.hysteresisRatio;

    // Re-arm peak detector once signal drops below hysteresis level
    if (!this.armed && this.prevSmoothed < hysteresisLow) {
      this.armed = true;
    }

    // Expire pending unconfirmed bout if gap exceeded maxBoutIntervalMs
    if (
      this.lastPeakTimestampMs !== null &&
      timestampMs - this.lastPeakTimestampMs > this.config.maxBoutIntervalMs
    ) {
      if (this.pendingPeaks.length > 0 && !this.boutActive) {
        this.rejectedPeakCount += this.pendingPeaks.length;
        for (const pendingTs of this.pendingPeaks) {
          this.recordRejectedCandidate(pendingTs, 'unconfirmed_short_bout_expired', null);
        }
      }
      this.pendingPeaks = [];
      this.boutActive = false;
    }

    // Detect local maximum at the previous sample: prevPrev < prev >= current
    const isLocalPeak =
      this.armed &&
      this.prevSmoothed >= threshold &&
      this.prevSmoothed > this.prevPrevSmoothed &&
      this.prevSmoothed >= this.smoothedDynamic;

    if (!isLocalPeak) {
      return {
        acceptedSteps: 0,
        events: [],
        rejected: false,
        reason: null,
        filteredMagnitude: this.smoothedDynamic,
      };
    }

    const peakTimestampMs = timestampMs - dtMs;
    this.detectedPeakCount += 1;

    // Enforce refractory period (minimum plausible interval between steps)
    if (
      this.lastPeakTimestampMs !== null &&
      peakTimestampMs - this.lastPeakTimestampMs < this.config.minStepIntervalMs
    ) {
      this.rejectedPeakCount += 1;
      this.recordRejectedCandidate(peakTimestampMs, 'below_min_step_interval', this.prevSmoothed);
      return {
        acceptedSteps: 0,
        events: [],
        rejected: true,
        reason: 'below_min_step_interval',
        filteredMagnitude: this.smoothedDynamic,
      };
    }

    const prevPeakMs = this.lastPeakTimestampMs;
    this.lastPeakTimestampMs = peakTimestampMs;
    this.armed = false;

    const events = [];
    if (this.boutActive) {
      // Active rhythmic walking bout confirmed: accept this step immediately
      if (prevPeakMs !== null) {
        this.estimatedActiveBoutMs += Math.min(
          this.config.maxBoutIntervalMs,
          Math.max(0, peakTimestampMs - prevPeakMs)
        );
      }
      this.stepSequence += 1;
      this.acceptedStepCount += 1;
      events.push(
        createRawObservation({
          providerId: PROVIDER_IDS.ACCELEROMETER_FALLBACK,
          sourceClassification: SOURCE_CLASSIFICATIONS.SOFTWARE_ACCELEROMETER,
          stepDelta: 1,
          sequence: this.stepSequence,
          sensorTimestampMs: peakTimestampMs,
          wallClockMs: Date.now(),
          sessionId,
          dataQuality: DATA_QUALITY.ESTIMATED_FALLBACK,
        })
      );
      return {
        acceptedSteps: 1,
        events,
        rejected: false,
        reason: null,
        filteredMagnitude: this.smoothedDynamic,
      };
    }

    // Not yet confirmed as walking bout: buffer candidate peak
    this.pendingPeaks.push(peakTimestampMs);
    if (this.pendingPeaks.length >= this.config.confirmationStepsRequired) {
      this.boutActive = true;
      const flushedPeaks = this.pendingPeaks;
      this.pendingPeaks = [];
      for (let i = 0; i < flushedPeaks.length; i += 1) {
        if (i > 0) {
          this.estimatedActiveBoutMs += Math.max(0, flushedPeaks[i] - flushedPeaks[i - 1]);
        }
        this.stepSequence += 1;
        this.acceptedStepCount += 1;
        events.push(
          createRawObservation({
            providerId: PROVIDER_IDS.ACCELEROMETER_FALLBACK,
            sourceClassification: SOURCE_CLASSIFICATIONS.SOFTWARE_ACCELEROMETER,
            stepDelta: 1,
            sequence: this.stepSequence,
            sensorTimestampMs: flushedPeaks[i],
            wallClockMs: Date.now(),
            sessionId,
            dataQuality: DATA_QUALITY.ESTIMATED_FALLBACK,
          })
        );
      }
      return {
        acceptedSteps: events.length,
        events,
        rejected: false,
        reason: null,
        filteredMagnitude: this.smoothedDynamic,
      };
    }

    return {
      acceptedSteps: 0,
      events: [],
      rejected: false,
      reason: 'awaiting_bout_confirmation',
      filteredMagnitude: this.smoothedDynamic,
    };
  }

  /**
   * Convenience helper for expo-sensors Accelerometer output (units of g).
   */
  processSampleInG({ x, y, z, timestampMs, sessionId = null }) {
    const g = this.config.standardGravityMps2;
    return this.processSample({
      x: typeof x === 'number' ? x * g : x,
      y: typeof y === 'number' ? y * g : y,
      z: typeof z === 'number' ? z * g : z,
      timestampMs,
      sessionId,
    });
  }

  getDiagnostics() {
    let measuredSamplingHz = 0;
    if (this.recentIntervalsMs.length > 0) {
      const avgDt =
        this.recentIntervalsMs.reduce((sum, v) => sum + v, 0) /
        this.recentIntervalsMs.length;
      if (avgDt > 0) {
        measuredSamplingHz = Number((1000 / avgDt).toFixed(1));
      }
    }
    return {
      measuredSamplingHz,
      filteredMagnitudeMps2: Number(this.lastFilteredMagnitude.toFixed(3)),
      detectionThresholdMps2: this.config.peakThresholdMps2,
      minStepIntervalMs: this.config.minStepIntervalMs,
      confirmationStepsRequired: this.config.confirmationStepsRequired,
      sampleCount: this.sampleCount,
      rejectedSampleCount: this.rejectedSampleCount,
      detectedPeakCount: this.detectedPeakCount,
      acceptedStepCount: this.acceptedStepCount,
      rejectedPeakCount: this.rejectedPeakCount,
      boutActive: this.boutActive,
      pendingCandidateCount: this.pendingPeaks.length,
      estimatedActiveBoutSeconds: Math.round(this.estimatedActiveBoutMs / 1000),
      recordingEnabled: this.recordingEnabled,
      recordedSampleCount: this.recordedSamples.length,
      rejectedCandidates: [...this.rejectedCandidates],
    };
  }

  getRecordedSamples() {
    return [...this.recordedSamples];
  }

  getRecordedCsv() {
    const header = 'timestamp_ms,x_mps2,y_mps2,z_mps2,magnitude_mps2,filtered_mps2';
    const lines = this.recordedSamples.map(
      (s) => `${s.t},${s.x},${s.y},${s.z},${s.m},${s.f}`
    );
    return [header, ...lines].join('\n');
  }
}

/**
 * Runtime sensor adapter for expo-sensors Accelerometer fallback.
 * Only started when no reliable hardware step counter source is available.
 */
export function createAccelerometerFallbackProvider() {
  const detector = new AccelerometerStepDetector();
  let subscription = null;
  let active = false;
  let currentSessionId = null;

  return {
    id: PROVIDER_IDS.ACCELEROMETER_FALLBACK,
    getDetector: () => detector,

    async isAvailable() {
      try {
        const { Accelerometer } = require('expo-sensors');
        return await Accelerometer.isAvailableAsync();
      } catch {
        return false;
      }
    },

    async start({ sessionId = null, onObservation, onError }) {
      if (active) {
        return { started: true, alreadyRunning: true, source: PROVIDER_IDS.ACCELEROMETER_FALLBACK };
      }
      try {
        const { Accelerometer } = require('expo-sensors');
        const available = await Accelerometer.isAvailableAsync();
        if (!available) {
          return { started: false, reason: 'accelerometer_unavailable' };
        }
        currentSessionId = sessionId;
        // Preserve recordingEnabled flag so enabling diagnostics before start() works cleanly.
        detector.reset({ preserveRecordingFlag: true });
        Accelerometer.setUpdateInterval(ACCELEROMETER_CONFIG.updateIntervalMs);
        subscription = Accelerometer.addListener((sample) => {
          const ts =
            typeof sample.timestamp === 'number' && Number.isFinite(sample.timestamp)
              ? sample.timestamp * (sample.timestamp < 1e12 ? 1000 : 1)
              : Date.now();
          const result = detector.processSampleInG({
            x: sample.x,
            y: sample.y,
            z: sample.z,
            timestampMs: ts,
            sessionId: currentSessionId,
          });
          if (result.events.length > 0 && typeof onObservation === 'function') {
            for (const evt of result.events) {
              onObservation(evt);
            }
          }
        });
        active = true;
        return {
          started: true,
          alreadyRunning: false,
          source: PROVIDER_IDS.ACCELEROMETER_FALLBACK,
        };
      } catch (error) {
        if (typeof onError === 'function') {
          onError({
            code: 'accelerometer_start_failed',
            message: error ? String(error.message || error) : 'Failed to start accelerometer fallback',
          });
        }
        return { started: false, reason: 'accelerometer_start_failed' };
      }
    },

    async stop() {
      if (subscription && typeof subscription.remove === 'function') {
        subscription.remove();
      }
      subscription = null;
      active = false;
      return { stopped: true };
    },

    isActive: () => active,
    getDiagnostics: () => detector.getDiagnostics(),
    getRecordedData: () => ({
      samples: detector.getRecordedSamples(),
      csv: detector.getRecordedCsv(),
    }),
    setRecordingEnabled: (enabled) => detector.setRecordingEnabled(enabled),
  };
}
