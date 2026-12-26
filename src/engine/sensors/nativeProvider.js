import {
  addLifecycleChangeListener,
  addSensorErrorListener,
  addStepObservationListener,
  drainPendingObservations as drainNativePendingObservations,
  flushSensors,
  getLastReading as getNativeLastReading,
  getTrackingState as getNativeTrackingState,
  isNativeModuleLinked,
  queryHistoricalSteps as queryNativeHistoricalSteps,
  startTracking as startNativeTracking,
  stopTracking as stopNativeTracking,
} from '../../../modules/pedometer-native';
import { createRawObservation } from '@/engine/events/activityEvent';
import {
  DATA_QUALITY,
  PROVIDER_IDS,
  SOURCE_CLASSIFICATIONS,
} from '@/constants/tracking';

/**
 * Normalized native provider adapter over modules/pedometer-native.
 * Presents one consistent interface for Android SensorManager and iOS CMPedometer.
 */
export function createNativePedometerProvider() {
  let obsSubscription = null;
  let lifecycleSubscription = null;
  let errorSubscription = null;

  function clearSubscriptions() {
    if (obsSubscription) {
      obsSubscription.remove();
      obsSubscription = null;
    }
    if (lifecycleSubscription) {
      lifecycleSubscription.remove();
      lifecycleSubscription = null;
    }
    if (errorSubscription) {
      errorSubscription.remove();
      errorSubscription = null;
    }
  }

  return {
    isLinked: () => isNativeModuleLinked(),

    async start({
      preferredSource = null,
      sessionId = null,
      batchLatencyMs = 5000,
      useForegroundService = false,
      startTimestampMs = null,
      onObservation,
      onLifecycleChange,
      onError,
    }) {
      clearSubscriptions();

      obsSubscription = addStepObservationListener((raw) => {
        if (!raw || typeof onObservation !== 'function') return;
        const observation = createRawObservation({
          providerId: raw.providerId || preferredSource || PROVIDER_IDS.NONE,
          sourceClassification:
            raw.sourceClassification || SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
          cumulativeValue: raw.cumulativeValue ?? null,
          stepDelta: raw.stepDelta ?? null,
          sequence: raw.sequence ?? null,
          sensorTimestampMs: raw.sensorTimestampMs ?? raw.wallClockMs ?? Date.now(),
          wallClockMs: raw.wallClockMs ?? Date.now(),
          elapsedRealtimeMs: raw.elapsedRealtimeMs ?? null,
          bootGeneration: raw.bootGeneration ?? null,
          rangeStartWallMs: raw.rangeStartWallMs ?? null,
          rangeEndWallMs: raw.rangeEndWallMs ?? null,
          accuracy: raw.accuracy ?? null,
          sessionId: raw.sessionId || sessionId,
          dataQuality: DATA_QUALITY.HARDWARE_MEASURED,
        });
        onObservation(observation);
      });

      lifecycleSubscription = addLifecycleChangeListener((state) => {
        if (typeof onLifecycleChange === 'function') {
          onLifecycleChange(state);
        }
      });

      errorSubscription = addSensorErrorListener((err) => {
        if (typeof onError === 'function') {
          onError(err);
        }
      });

      const result = await startNativeTracking({
        preferredSource,
        sessionId,
        batchLatencyMs,
        useForegroundService,
        startTimestampMs,
      });

      if (!result || !result.started) {
        clearSubscriptions();
      }
      return result;
    },

    async stop() {
      clearSubscriptions();
      return stopNativeTracking();
    },

    async flush() {
      return flushSensors();
    },

    async getTrackingState() {
      return getNativeTrackingState();
    },

    async getLastReading() {
      return getNativeLastReading();
    },

    async drainPendingObservations(fallbackSessionId = null) {
      const items = await drainNativePendingObservations();
      if (!Array.isArray(items) || items.length === 0) return [];
      return items
        .filter((raw) => raw && typeof raw === 'object')
        .map((raw) =>
          createRawObservation({
            providerId: raw.providerId || PROVIDER_IDS.NONE,
            sourceClassification:
              raw.sourceClassification || SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
            cumulativeValue: raw.cumulativeValue ?? null,
            stepDelta: raw.stepDelta ?? null,
            sequence: raw.sequence ?? null,
            sensorTimestampMs: raw.sensorTimestampMs ?? raw.wallClockMs ?? Date.now(),
            wallClockMs: raw.wallClockMs ?? Date.now(),
            elapsedRealtimeMs: raw.elapsedRealtimeMs ?? null,
            bootGeneration: raw.bootGeneration ?? null,
            rangeStartWallMs: raw.rangeStartWallMs ?? null,
            rangeEndWallMs: raw.rangeEndWallMs ?? null,
            accuracy: raw.accuracy ?? null,
            sessionId: raw.sessionId || fallbackSessionId,
            dataQuality: DATA_QUALITY.HARDWARE_MEASURED,
          })
        );
    },

    async queryHistoricalSteps(startMs, endMs, sessionId = null) {
      const response = await queryNativeHistoricalSteps(startMs, endMs);
      if (!response || !response.supported || typeof response.steps !== 'number') {
        return { supported: Boolean(response?.supported), observation: null, raw: response };
      }

      const observation = createRawObservation({
        providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
        sourceClassification: SOURCE_CLASSIFICATIONS.OS_PEDOMETER_HISTORICAL,
        cumulativeValue: response.steps,
        stepDelta: response.steps,
        rangeStartWallMs: response.rangeStartWallMs ?? startMs,
        rangeEndWallMs: response.rangeEndWallMs ?? endMs,
        sensorTimestampMs: response.rangeEndWallMs ?? endMs,
        wallClockMs: Date.now(),
        sessionId,
        dataQuality: DATA_QUALITY.OS_HISTORICAL,
      });

      return { supported: true, observation, raw: response };
    },
  };
}
