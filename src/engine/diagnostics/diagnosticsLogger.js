import {
  ACCELEROMETER_CONFIG,
  DIAGNOSTICS_LIMITS,
  MAX_PLAUSIBLE_SINGLE_DELTA,
  MAX_PLAUSIBLE_STEPS_PER_SEC,
  MAX_RELIABLE_HOUR_ATTRIBUTION_GAP_MS,
} from '@/constants/tracking';
import { getDatabase } from '@/database/client';
import { recordDiagnosticEvent } from '@/repositories/diagnosticsRepository';

/**
 * Privacy-conscious, bounded diagnostics logger.
 *
 * Production logging rules:
 * - Never log user height, weight, or personal profile fields.
 * - Bound both in-memory ring buffer and persisted SQLite event table.
 * - Export sanitized diagnostic reports without personal identity or profile info.
 */
class DiagnosticsLogger {
  constructor() {
    this.events = [];
    this.lifecycleTransitions = [];
    this.persistEnabled = false;
  }

  recordLifecycleTransition(transition) {
    const entry = {
      state: transition?.state || 'unknown',
      source: transition?.source || 'none',
      foregroundServiceRunning: Boolean(transition?.foregroundServiceRunning),
      timestampMs: Date.now(),
    };
    this.lifecycleTransitions.unshift(entry);
    if (this.lifecycleTransitions.length > DIAGNOSTICS_LIMITS.maxLifecycleTransitions) {
      this.lifecycleTransitions.length = DIAGNOSTICS_LIMITS.maxLifecycleTransitions;
    }
  }

  getLifecycleTransitions(limit = 30) {
    return this.lifecycleTransitions.slice(0, limit);
  }

  setPersistenceEnabled(enabled) {
    this.persistEnabled = Boolean(enabled);
  }

  log(level, category, message, metadata = null) {
    const entry = {
      level,
      category,
      message: String(message),
      metadata: sanitizeMetadata(metadata),
      createdAtMs: Date.now(),
    };

    this.events.unshift(entry);
    if (this.events.length > DIAGNOSTICS_LIMITS.maxInMemoryEvents) {
      this.events.length = DIAGNOSTICS_LIMITS.maxInMemoryEvents;
    }

    if (this.persistEnabled || level === 'error' || level === 'warn') {
      getDatabase()
        .then((db) => recordDiagnosticEvent(db, entry))
        .catch(() => {
          // Never throw from logging path
        });
    }
  }

  info(category, message, metadata = null) {
    this.log('info', category, message, metadata);
  }

  warn(category, message, metadata = null) {
    this.log('warn', category, message, metadata);
  }

  error(category, message, metadata = null) {
    this.log('error', category, message, metadata);
  }

  getInMemoryEvents(limit = 50) {
    return this.events.slice(0, limit);
  }

  clearInMemory() {
    this.events = [];
    this.lifecycleTransitions = [];
  }

  /**
   * Builds a sanitized, machine-readable JSON-serializable report (v2) suitable
   * for controlled physical-device testing and future deterministic sensor replay.
   * Excludes user profile data (height, weight, step length) and location data.
   */
  buildExportReport({
    appVersion,
    schemaVersion,
    capabilities,
    trackingSnapshot,
    nativeState = null,
    checkpoints,
    recentLedger,
    accelerometerDiagnostics,
    accelerometerRecording = null,
    recentErrors,
    recordedSteps = null,
    groundTruthSteps = null,
  }) {
    const parsedGroundTruth =
      typeof groundTruthSteps === 'number' && Number.isFinite(groundTruthSteps) && groundTruthSteps >= 0
        ? Math.round(groundTruthSteps)
        : null;

    const parsedRecorded =
      typeof recordedSteps === 'number' && Number.isFinite(recordedSteps) && recordedSteps >= 0
        ? Math.round(recordedSteps)
        : null;

    let errorSummary = null;
    if (parsedGroundTruth !== null && parsedRecorded !== null) {
      const absoluteError = Math.abs(parsedRecorded - parsedGroundTruth);
      errorSummary = {
        groundTruthSteps: parsedGroundTruth,
        recordedSteps: parsedRecorded,
        signedError: parsedRecorded - parsedGroundTruth,
        absoluteError,
        percentageError:
          parsedGroundTruth > 0
            ? Number(((absoluteError / parsedGroundTruth) * 100).toFixed(2))
            : null,
      };
    }

    return {
      reportSchema: 'pedometer.diagnostics.v2',
      generatedAtIso: new Date().toISOString(),
      appVersion,
      databaseSchemaVersion: schemaVersion,
      privacyNotice:
        'This diagnostic report excludes personal profile data (height, weight, step length) and location data.',
      validation: {
        groundTruthSteps: parsedGroundTruth,
        recordedSteps: parsedRecorded,
        errorSummary,
      },
      algorithmConfig: {
        accelerometerFallback: { ...ACCELEROMETER_CONFIG },
        reconciler: {
          maxPlausibleSingleDelta: MAX_PLAUSIBLE_SINGLE_DELTA,
          maxPlausibleStepsPerSec: MAX_PLAUSIBLE_STEPS_PER_SEC,
          maxReliableHourAttributionGapMs: MAX_RELIABLE_HOUR_ATTRIBUTION_GAP_MS,
        },
      },
      platform: capabilities
        ? {
            os: capabilities.platform,
            osVersion: capabilities.osVersion,
            apiLevel: capabilities.apiLevel,
            deviceModel: capabilities.deviceModel,
            manufacturer: capabilities.manufacturer,
            nativeModuleLinked: capabilities.nativeModuleLinked,
            stepCounterAvailable: capabilities.stepCounterAvailable,
            stepDetectorAvailable: capabilities.stepDetectorAvailable,
            accelerometerAvailable: capabilities.accelerometerAvailable,
            gyroscopeAvailable: capabilities.gyroscopeAvailable,
            stepCounterSensor: capabilities.stepCounterSensor || null,
            historicalQuerySupported: capabilities.historicalQuerySupported,
            foregroundServiceSupported: capabilities.foregroundServiceSupported,
            permissionStatus: capabilities.permissionStatus,
            recommendedProvider: capabilities.recommendedProvider,
            backgroundLimitation: capabilities.backgroundLimitation,
            limitations: capabilities.limitations,
          }
        : null,
      tracking: trackingSnapshot
        ? {
            status: trackingSnapshot.status,
            activeProviderId: trackingSnapshot.activeProviderId,
            activeSessionId: trackingSnapshot.activeSessionId,
            nativeLifecycleState: trackingSnapshot.nativeLifecycleState,
            foregroundServiceRunning: trackingSnapshot.foregroundServiceRunning,
            lastEventWallMs: trackingSnapshot.lastEventWallMs,
            lastSensorTimestampMs: trackingSnapshot.lastSensorTimestampMs,
            lastRawCumulative: trackingSnapshot.lastRawCumulative,
            lastResetDetectedAtMs: trackingSnapshot.lastResetDetectedAtMs,
            lastError: trackingSnapshot.lastError,
            nativeState,
          }
        : null,
      lifecycleTransitions: this.getLifecycleTransitions(40),
      checkpoints: (checkpoints || []).map((c) => ({
        providerId: c.providerId,
        sessionId: c.sessionId || null,
        lastCumulativeValue: c.lastCumulativeValue,
        lastSensorTimestampMs: c.lastSensorTimestampMs,
        lastWallClockMs: c.lastWallClockMs,
        lastElapsedRealtimeMs: c.lastElapsedRealtimeMs ?? null,
        bootGeneration: c.bootGeneration,
        lastRangeEndWallMs: c.lastRangeEndWallMs ?? null,
        lastDayKey: c.lastDayKey,
      })),
      recentLedger: (recentLedger || []).slice(0, 50).map((e) => ({
        eventId: e.eventId,
        providerId: e.providerId,
        sessionId: e.sessionId || null,
        sourceClassification: e.sourceClassification,
        status: e.status,
        cumulativeValue: e.cumulativeValue,
        stepDelta: e.stepDelta,
        reason: e.reason,
        qualityFlag: e.qualityFlag,
        dayKey: e.dayKey,
        hour: e.hour ?? null,
        sensorTimestampMs: e.sensorTimestampMs,
        wallClockMs: e.wallClockMs,
        elapsedRealtimeMs: e.elapsedRealtimeMs ?? null,
        bootGeneration: e.bootGeneration ?? null,
      })),
      accelerometerFallback: accelerometerDiagnostics || null,
      accelerometerRecording:
        accelerometerDiagnostics?.recordingEnabled && accelerometerRecording?.samples?.length
          ? {
              unit: 'm/s^2',
              sampleCount: accelerometerRecording.samples.length,
              samples: accelerometerRecording.samples,
            }
          : null,
      recentErrors: (recentErrors || []).slice(0, 30),
    };
  }
}

const SENSITIVE_KEYS = new Set([
  'height',
  'heightCm',
  'weight',
  'weightKg',
  'manualStepLengthM',
  'location',
  'latitude',
  'longitude',
]);

function sanitizeMetadata(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const out = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEYS.has(key)) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export const diagnosticsLogger = new DiagnosticsLogger();
