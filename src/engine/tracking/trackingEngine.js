import {
  PROVIDER_IDS,
  SOURCE_CLASSIFICATIONS,
  TRACKING_STATUS,
} from '@/constants/tracking';
import {
  getDeviceTimeZone,
  getLocalDayKey,
  getStartOfLocalDayMs,
  splitRangeByLocalDays,
} from '@/utils/calendar';
import { generateId } from '@/utils/id';
import { detectDeviceCapabilities } from '@/engine/sensors/capabilities';
import { createNativePedometerProvider } from '@/engine/sensors/nativeProvider';
import { createAccelerometerFallbackProvider } from '@/engine/sensors/accelerometerFallback';
import { reconcileObservation } from '@/engine/reconciliation/stepReconciler';
import { computeDailyMetricsSnapshot } from '@/engine/metrics/activityMetrics';
import { diagnosticsLogger } from '@/engine/diagnostics/diagnosticsLogger';
import { workoutEventBus } from '@/features/workouts/workoutEventBus';
import {
  applyReconciliationAtomically,
  getCheckpoint,
  getDailyActivity,
  getHourlyActivity,
  getRecentLedgerEvents,
} from '@/repositories/activityRepository';
import { getPreferences } from '@/repositories/preferencesRepository';
import { createTrackingSession, endTrackingSession } from '@/repositories/sessionRepository';

/**
 * Central daily activity tracking engine.
 *
 * Architectural guarantees:
 * - Strictly ONE authoritative counting provider active at any time.
 * - Never activates accelerometer fallback while a hardware step counter is authoritative.
 * - Serializes reconciliation & atomic DB writes via a sequential promise queue so
 *   concurrent sensor bursts cannot race checkpoints or double-count steps.
 * - Exposes throttled state snapshots to React/Zustand so raw samples never trigger
 *   excessive component re-renders.
 */
export function createTrackingEngine({
  getDb,
  nativeProvider = createNativePedometerProvider(),
  fallbackProvider = createAccelerometerFallbackProvider(),
  capabilitiesDetector = detectDeviceCapabilities,
  onSnapshot = null,
} = {}) {
  let capabilities = null;
  let activeProviderId = PROVIDER_IDS.NONE;
  let activeSessionId = null;
  let status = TRACKING_STATUS.IDLE;
  let lastError = null;
  let lastEventWallMs = null;
  let lastSensorTimestampMs = null;
  let lastRawCumulative = null;
  let lastResetDetectedAtMs = null;
  let foregroundServiceRunning = false;
  let nativeLifecycleState = 'idle';
  let diagnosticsRecordingEnabled = false;
  let currentDayKey = getLocalDayKey(Date.now());
  let writeQueue = Promise.resolve();
  let seenEventIds = new Set();
  let snapshotTimer = null;
  let started = false;

  function emitSnapshotNow(extra = {}) {
    if (typeof onSnapshot !== 'function') return;
    onSnapshot({
      status,
      activeProviderId,
      activeSessionId,
      capabilities,
      lastError,
      lastEventWallMs,
      lastSensorTimestampMs,
      lastRawCumulative,
      lastResetDetectedAtMs,
      foregroundServiceRunning,
      nativeLifecycleState,
      currentDayKey,
      accelerometerDiagnostics:
        activeProviderId === PROVIDER_IDS.ACCELEROMETER_FALLBACK
          ? fallbackProvider.getDiagnostics()
          : null,
      ...extra,
    });
  }

  function scheduleSnapshot() {
    if (snapshotTimer) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      emitSnapshotNow();
    }, 150);
  }

  async function processObservation(observation) {
    // Queue sequentially so checkpoint read -> reconcile -> atomic write never races.
    writeQueue = writeQueue
      .then(async () => {
        const db = await getDb();
        const timeZone = getDeviceTimeZone();
        const preferences = await getPreferences(db);
        const checkpoint = await getCheckpoint(db, observation.providerId);

        const decision = reconcileObservation({
          observation,
          checkpoint,
          seenEventIds,
          timeZone,
        });

        const dayKeyForRow = decision.dayKey || getLocalDayKey(Date.now(), timeZone);
        const result = await applyReconciliationAtomically(db, {
          ledgerEvent: decision.ledgerEvent,
          nextCheckpoint: decision.nextCheckpoint,
          acceptedDelta: decision.acceptedDelta,
          dayKey: dayKeyForRow,
          hour: decision.hour,
          attributedReliable: decision.attributedReliable,
          timezoneId: decision.timezoneId,
          utcOffsetMinutes: decision.utcOffsetMinutes,
          goalSnapshot: preferences.dailyStepGoal,
          metricsCalculator: (nextSteps, existingDay) => {
            const snapshot = computeDailyMetricsSnapshot(nextSteps, preferences, existingDay);
            if (
              activeProviderId === PROVIDER_IDS.ACCELEROMETER_FALLBACK &&
              fallbackProvider.getDiagnostics
            ) {
              const diag = fallbackProvider.getDiagnostics();
              snapshot.estimatedActiveSeconds = Math.max(
                existingDay?.estimatedActiveSeconds ?? 0,
                diag.estimatedActiveBoutSeconds ?? 0
              );
            }
            return snapshot;
          },
          dataQuality: decision.ledgerEvent.qualityFlag,
          attributionNotes: decision.attributionNotes,
        });

        // Mark event ID seen ONLY after durable SQLite transaction succeeds,
        // so transient DB failures never cause retried valid observations to be dropped.
        seenEventIds.add(observation.eventId);
        if (seenEventIds.size > 1000) {
          const oldest = seenEventIds.values().next().value;
          seenEventIds.delete(oldest);
        }

        if (result.duplicate) {
          diagnosticsLogger.info('reconciliation', 'Duplicate observation ignored by DB ledger', {
            providerId: observation.providerId,
          });
          return;
        }

        if (observation.cumulativeValue !== null && observation.cumulativeValue !== undefined) {
          lastRawCumulative = observation.cumulativeValue;
        }
        lastSensorTimestampMs = observation.sensorTimestampMs;
        lastEventWallMs = observation.wallClockMs;
        if (decision.resetDetected) {
          lastResetDetectedAtMs = Date.now();
          diagnosticsLogger.warn('reconciliation', decision.reason, {
            providerId: observation.providerId,
            cumulativeValue: observation.cumulativeValue,
          });
        }

        if (decision.accepted && decision.acceptedDelta > 0) {
          currentDayKey = dayKeyForRow;
          workoutEventBus.emitAcceptedActivity({
            eventId: observation.eventId,
            providerId: observation.providerId,
            sourceClassification: observation.sourceClassification,
            stepDelta: decision.acceptedDelta,
            sensorTimestampMs: observation.sensorTimestampMs,
            wallClockMs: observation.wallClockMs,
            dayKey: dayKeyForRow,
            hour: decision.hour,
          });

          const [daily, hourly] = await Promise.all([
            getDailyActivity(db, dayKeyForRow),
            getHourlyActivity(db, dayKeyForRow),
          ]);
          emitSnapshotNow({ daily, hourly });
        } else {
          scheduleSnapshot();
        }
      })
      .catch((error) => {
        lastError = error ? String(error.message || error) : 'Observation processing failed';
        diagnosticsLogger.error('engine', 'Failed to process observation', {
          error: lastError,
        });
        scheduleSnapshot();
      });

    return writeQueue;
  }

  /**
   * Drains observations buffered natively while the JS runtime was detached
   * (e.g., foreground service running across background/destroy transitions).
   */
  async function drainNativePendingIfSupported() {
    if (!nativeProvider || typeof nativeProvider.drainPendingObservations !== 'function') {
      return 0;
    }
    try {
      const pending = await nativeProvider.drainPendingObservations(activeSessionId);
      for (const obs of pending) {
        await processObservation(obs);
      }
      if (pending.length > 0) {
        diagnosticsLogger.info('engine', 'Drained buffered native observations', {
          count: pending.length,
        });
      }
      return pending.length;
    } catch {
      return 0;
    }
  }

  /**
   * Queries Core Motion historical intervals from checkpoint high-water mark
   * (or local midnight if no checkpoint exists yet) up to now, splitting across
   * local calendar day boundaries so multi-day gaps are attributed per day.
   */
  async function reconcileIosHistoryIfSupported() {
    if (!capabilities || !capabilities.historicalQuerySupported) return { reconciled: false };
    const db = await getDb();
    const checkpoint = await getCheckpoint(db, PROVIDER_IDS.IOS_CM_PEDOMETER);
    const nowMs = Date.now();
    const timeZone = getDeviceTimeZone();
    const todayKey = getLocalDayKey(nowMs, timeZone);
    const startOfTodayMs = getStartOfLocalDayMs(todayKey, timeZone);

    const startMs =
      checkpoint && typeof checkpoint.lastRangeEndWallMs === 'number'
        ? checkpoint.lastRangeEndWallMs
        : startOfTodayMs;

    if (!startMs || nowMs - startMs < 5000) {
      return { reconciled: false, reason: 'window_too_small' };
    }

    const segments = splitRangeByLocalDays(startMs, nowMs, timeZone);
    if (segments.length === 0) {
      return { reconciled: false, reason: 'no_valid_segments' };
    }

    let totalSteps = 0;
    let reconciledAny = false;
    for (const seg of segments) {
      if (seg.endMs - seg.startMs < 1000) continue;
      const hist = await nativeProvider.queryHistoricalSteps(
        seg.startMs,
        seg.endMs,
        activeSessionId
      );
      if (hist.supported && hist.observation) {
        await processObservation(hist.observation);
        totalSteps += hist.observation.stepDelta || 0;
        reconciledAny = true;
      }
    }

    return reconciledAny
      ? { reconciled: true, steps: totalSteps, segments: segments.length }
      : { reconciled: false, reason: 'no_historical_data' };
  }

  async function start() {
    if (started) {
      await refreshDayIfRolledOver();
      return getSnapshot();
    }

    status = TRACKING_STATUS.INITIALIZING;
    lastError = null;
    emitSnapshotNow();

    try {
      const db = await getDb();
      const preferences = await getPreferences(db);
      capabilities = await capabilitiesDetector();

      // Rehydrate current dayKey
      currentDayKey = getLocalDayKey(Date.now());

      const recommended = capabilities.recommendedProvider;

      // Handle missing sensor hardware explicitly
      if (recommended === PROVIDER_IDS.NONE) {
        activeProviderId = PROVIDER_IDS.NONE;
        status = TRACKING_STATUS.SENSOR_UNAVAILABLE;
        diagnosticsLogger.warn('capabilities', 'No supported motion sensor available');
        emitSnapshotNow();
        return getSnapshot();
      }

      // If hardware/OS step source is recommended, verify permission before starting
      if (
        recommended === PROVIDER_IDS.ANDROID_STEP_COUNTER ||
        recommended === PROVIDER_IDS.ANDROID_STEP_DETECTOR ||
        recommended === PROVIDER_IDS.IOS_CM_PEDOMETER
      ) {
        if (
          capabilities.permissionStatus === 'denied' ||
          capabilities.permissionStatus === 'restricted'
        ) {
          activeProviderId = PROVIDER_IDS.NONE;
          status = TRACKING_STATUS.PERMISSION_DENIED;
          diagnosticsLogger.warn('permission', 'Motion permission denied; tracking paused', {
            status: capabilities.permissionStatus,
          });
          emitSnapshotNow();
          return getSnapshot();
        }

        const sessionId = generateId('sess');
        activeSessionId = sessionId;
        await createTrackingSession(db, {
          sessionId,
          providerId: recommended,
          startedAtWallMs: Date.now(),
        });

        // On iOS, reconcile missed historical intervals BEFORE anchoring live updates
        if (recommended === PROVIDER_IDS.IOS_CM_PEDOMETER) {
          await reconcileIosHistoryIfSupported();
        } else {
          // On Android, drain any observations buffered while JS was detached
          await drainNativePendingIfSupported();
        }

        const startRes = await nativeProvider.start({
          preferredSource: recommended,
          sessionId,
          batchLatencyMs: 5000,
          useForegroundService: Boolean(preferences.foregroundServiceEnabled),
          startTimestampMs: Date.now(),
          onObservation: processObservation,
          onLifecycleChange: (state) => {
            nativeLifecycleState = state?.state || nativeLifecycleState;
            foregroundServiceRunning = Boolean(state?.foregroundServiceRunning);
            diagnosticsLogger.recordLifecycleTransition({
              state: nativeLifecycleState,
              source: state?.source || activeProviderId,
              foregroundServiceRunning,
            });
            scheduleSnapshot();
          },
          onError: (err) => {
            lastError = err?.message || err?.code || 'Native sensor error';
            if (err?.code === 'permission_denied' || err?.code === 'permission_revoked') {
              status = TRACKING_STATUS.PERMISSION_DENIED;
            } else {
              status = TRACKING_STATUS.ERROR;
            }
            diagnosticsLogger.error('native', lastError, { code: err?.code });
            emitSnapshotNow();
          },
        });

        if (startRes && startRes.started) {
          activeProviderId = startRes.source || recommended;
          status = TRACKING_STATUS.TRACKING;
          nativeLifecycleState = 'tracking';
          started = true;
          diagnosticsLogger.info('engine', 'Started native step provider', {
            providerId: activeProviderId,
            rebootDetected: Boolean(startRes.rebootDetected),
          });
          emitSnapshotNow();
          return getSnapshot();
        }

        await endTrackingSession(db, sessionId, { endReason: startRes?.reason || 'start_failed' });
        activeSessionId = null;

        if (startRes?.reason === 'permission_denied') {
          status = TRACKING_STATUS.PERMISSION_DENIED;
          emitSnapshotNow();
          return getSnapshot();
        }

        // Fall through to accelerometer fallback ONLY if native step sensors unavailable
        if (!capabilities.accelerometerAvailable) {
          status = TRACKING_STATUS.SENSOR_UNAVAILABLE;
          lastError = startRes?.reason || 'native_start_failed';
          emitSnapshotNow();
          return getSnapshot();
        }
      }

      // Single authoritative baseline accelerometer fallback (never runs alongside hardware counter)
      const sessionId = generateId('sess');
      activeSessionId = sessionId;
      await createTrackingSession(db, {
        sessionId,
        providerId: PROVIDER_IDS.ACCELEROMETER_FALLBACK,
        startedAtWallMs: Date.now(),
      });

      fallbackProvider.setRecordingEnabled(diagnosticsRecordingEnabled);
      const fbRes = await fallbackProvider.start({
        sessionId,
        onObservation: processObservation,
        onError: (err) => {
          lastError = err?.message || 'Accelerometer fallback error';
          status = TRACKING_STATUS.ERROR;
          diagnosticsLogger.error('fallback', lastError);
          emitSnapshotNow();
        },
      });

      if (fbRes && fbRes.started) {
        activeProviderId = PROVIDER_IDS.ACCELEROMETER_FALLBACK;
        status = TRACKING_STATUS.FALLBACK_TRACKING;
        nativeLifecycleState = 'fallback_active';
        started = true;
        diagnosticsLogger.info('engine', 'Started baseline accelerometer fallback');
      } else {
        await endTrackingSession(db, sessionId, { endReason: fbRes?.reason || 'fallback_failed' });
        activeSessionId = null;
        activeProviderId = PROVIDER_IDS.NONE;
        status = TRACKING_STATUS.SENSOR_UNAVAILABLE;
        lastError = fbRes?.reason || 'fallback_unavailable';
      }
      emitSnapshotNow();
      return getSnapshot();
    } catch (error) {
      lastError = error ? String(error.message || error) : 'Engine initialization error';
      status = TRACKING_STATUS.ERROR;
      diagnosticsLogger.error('engine', lastError);
      emitSnapshotNow();
      return getSnapshot();
    }
  }

  async function stop(reason = 'stopped') {
    if (snapshotTimer) {
      clearTimeout(snapshotTimer);
      snapshotTimer = null;
    }

    if (activeProviderId === PROVIDER_IDS.ACCELEROMETER_FALLBACK) {
      await fallbackProvider.stop();
    } else if (
      activeProviderId === PROVIDER_IDS.ANDROID_STEP_COUNTER ||
      activeProviderId === PROVIDER_IDS.ANDROID_STEP_DETECTOR ||
      activeProviderId === PROVIDER_IDS.IOS_CM_PEDOMETER
    ) {
      await nativeProvider.stop();
    }

    if (activeSessionId) {
      try {
        const db = await getDb();
        await endTrackingSession(db, activeSessionId, { endReason: reason });
      } catch {
        // Ignore teardown error
      }
      activeSessionId = null;
    }

    started = false;
    activeProviderId = PROVIDER_IDS.NONE;
    status = TRACKING_STATUS.PAUSED;
    nativeLifecycleState = 'stopped';
    emitSnapshotNow();
  }

  async function handleAppForeground() {
    await refreshDayIfRolledOver();
    if (!started) {
      await start();
      return;
    }

    // Re-check runtime permission on foreground return in case user revoked access in OS Settings
    try {
      const updatedCaps = await capabilitiesDetector();
      capabilities = updatedCaps;
      if (
        (activeProviderId === PROVIDER_IDS.ANDROID_STEP_COUNTER ||
          activeProviderId === PROVIDER_IDS.ANDROID_STEP_DETECTOR ||
          activeProviderId === PROVIDER_IDS.IOS_CM_PEDOMETER) &&
        (updatedCaps.permissionStatus === 'denied' || updatedCaps.permissionStatus === 'restricted')
      ) {
        await stop('permission_revoked');
        status = TRACKING_STATUS.PERMISSION_DENIED;
        diagnosticsLogger.recordLifecycleTransition({
          state: 'permission_revoked',
          source: activeProviderId,
        });
        emitSnapshotNow();
        return;
      }
    } catch {
      // Non-fatal capability refresh failure
    }

    if (
      activeProviderId === PROVIDER_IDS.ANDROID_STEP_COUNTER ||
      activeProviderId === PROVIDER_IDS.ANDROID_STEP_DETECTOR
    ) {
      await drainNativePendingIfSupported();
      await nativeProvider.flush();
    } else if (activeProviderId === PROVIDER_IDS.IOS_CM_PEDOMETER) {
      const histResult = await reconcileIosHistoryIfSupported();
      if (histResult.reconciled) {
        // Re-anchor live CMPedometer stream strictly after historical high-water mark
        // so subsequent live updates do not collide with the historical query window.
        await restartAfterPermissionOrSettingChange();
        return;
      }
    }
    emitSnapshotNow();
  }

  async function refreshDayIfRolledOver() {
    const todayKey = getLocalDayKey(Date.now());
    if (todayKey && todayKey !== currentDayKey) {
      currentDayKey = todayKey;
      const db = await getDb();
      const [daily, hourly] = await Promise.all([
        getDailyActivity(db, todayKey),
        getHourlyActivity(db, todayKey),
      ]);
      emitSnapshotNow({ daily, hourly });
    }
  }

  async function restartAfterPermissionOrSettingChange() {
    await stop('reconfigure');
    await start();
  }

  function setDiagnosticsRecordingEnabled(enabled) {
    diagnosticsRecordingEnabled = Boolean(enabled);
    diagnosticsLogger.setPersistenceEnabled(diagnosticsRecordingEnabled);
    if (typeof fallbackProvider.setRecordingEnabled === 'function') {
      fallbackProvider.setRecordingEnabled(diagnosticsRecordingEnabled);
    }
  }

  async function getDiagnosticsPayload() {
    const db = await getDb();
    const [checkpoint, recentLedger, nativeState] = await Promise.all([
      activeProviderId !== PROVIDER_IDS.NONE
        ? getCheckpoint(db, activeProviderId)
        : Promise.resolve(null),
      getRecentLedgerEvents(db, 30),
      nativeProvider && typeof nativeProvider.getTrackingState === 'function'
        ? nativeProvider.getTrackingState().catch(() => null)
        : Promise.resolve(null),
    ]);
    return {
      snapshot: getSnapshot(),
      nativeState,
      checkpoint,
      recentLedger,
      accelerometerDiagnostics:
        activeProviderId === PROVIDER_IDS.ACCELEROMETER_FALLBACK
          ? fallbackProvider.getDiagnostics()
          : null,
      accelerometerRecording:
        activeProviderId === PROVIDER_IDS.ACCELEROMETER_FALLBACK &&
        typeof fallbackProvider.getRecordedData === 'function'
          ? fallbackProvider.getRecordedData()
          : null,
      diagnosticsRecordingEnabled,
    };
  }

  function getSnapshot() {
    return {
      status,
      activeProviderId,
      activeSessionId,
      capabilities,
      lastError,
      lastEventWallMs,
      lastSensorTimestampMs,
      lastRawCumulative,
      lastResetDetectedAtMs,
      foregroundServiceRunning,
      nativeLifecycleState,
      currentDayKey,
      started,
    };
  }

  // Expose pure observation ingestion for deterministic integration testing
  async function __ingestObservationForTesting(rawObservation) {
    await processObservation(rawObservation);
  }

  return {
    start,
    stop,
    handleAppForeground,
    refreshDayIfRolledOver,
    restartAfterPermissionOrSettingChange,
    setDiagnosticsRecordingEnabled,
    getDiagnosticsPayload,
    getSnapshot,
    __ingestObservationForTesting,
    __sourceClassifications: SOURCE_CLASSIFICATIONS,
  };
}
