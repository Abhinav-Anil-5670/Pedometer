import { PROVIDER_IDS, SOURCE_CLASSIFICATIONS } from '@/constants/tracking';
import { createRawObservation } from '@/engine/events/activityEvent';

/**
 * Isolated mock sensor provider strictly for automated tests.
 * Never used in production tracking paths.
 */
export function createMockSensorProvider() {
  const isTestEnv =
    typeof process !== 'undefined' &&
    process.env &&
    process.env.NODE_ENV === 'test';

  if (!isTestEnv && typeof __DEV__ !== 'undefined' && !__DEV__) {
    throw new Error('Mock sensor provider is forbidden in production builds.');
  }

  let onObservationCb = null;
  let active = false;
  let currentSessionId = null;

  return {
    id: PROVIDER_IDS.MOCK_TEST,
    async start({ sessionId = null, onObservation }) {
      active = true;
      currentSessionId = sessionId;
      onObservationCb = onObservation;
      return { started: true, source: PROVIDER_IDS.MOCK_TEST };
    },
    async stop() {
      active = false;
      onObservationCb = null;
      return { stopped: true };
    },
    emit(raw) {
      if (!active || !onObservationCb) return;
      onObservationCb(
        createRawObservation({
          providerId: PROVIDER_IDS.MOCK_TEST,
          sourceClassification:
            raw.sourceClassification || SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
          sessionId: currentSessionId,
          ...raw,
        })
      );
    },
    isActive: () => active,
  };
}
