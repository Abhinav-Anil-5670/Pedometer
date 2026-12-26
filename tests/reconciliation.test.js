import { createRawObservation } from '@/engine/events/activityEvent';
import { reconcileObservation } from '@/engine/reconciliation/stepReconciler';
import {
  EVENT_STATUSES,
  PROVIDER_IDS,
  SOURCE_CLASSIFICATIONS,
} from '@/constants/tracking';

const TZ = 'UTC';
const BASE_WALL = Date.UTC(2026, 11, 25, 10, 0, 0); // 2026-12-25 10:00:00 UTC

describe('Step Reconciliation Engine', () => {
  test('establishes initial cumulative baseline without adding sensor total', () => {
    const obs = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 4820,
      sensorTimestampMs: 100000,
      elapsedRealtimeMs: 100000,
      wallClockMs: BASE_WALL,
      bootGeneration: 1,
    });

    const decision = reconcileObservation({ observation: obs, checkpoint: null, timeZone: TZ });

    expect(decision.accepted).toBe(false);
    expect(decision.acceptedDelta).toBe(0);
    expect(decision.status).toBe(EVENT_STATUSES.RESET_MARKER);
    expect(decision.reason).toBe('initial_baseline_established');
    expect(decision.nextCheckpoint.lastCumulativeValue).toBe(4820);
  });

  test('computes normal cumulative delta across consecutive observations', () => {
    const obs1 = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 1000,
      sensorTimestampMs: 100000,
      elapsedRealtimeMs: 100000,
      wallClockMs: BASE_WALL,
      bootGeneration: 1,
    });
    const d1 = reconcileObservation({ observation: obs1, checkpoint: null, timeZone: TZ });

    const obs2 = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 1125,
      sensorTimestampMs: 160000,
      elapsedRealtimeMs: 160000,
      wallClockMs: BASE_WALL + 60000,
      bootGeneration: 1,
    });
    const d2 = reconcileObservation({
      observation: obs2,
      checkpoint: d1.nextCheckpoint,
      timeZone: TZ,
    });

    expect(d2.accepted).toBe(true);
    expect(d2.acceptedDelta).toBe(125);
    expect(d2.status).toBe(EVENT_STATUSES.ACCEPTED);
    expect(d2.nextCheckpoint.lastCumulativeValue).toBe(1125);
  });

  test('ignores duplicate event IDs and unchanged cumulative readings', () => {
    const obs1 = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 500,
      sensorTimestampMs: 20000,
      elapsedRealtimeMs: 20000,
      wallClockMs: BASE_WALL,
      bootGeneration: 1,
    });
    const d1 = reconcileObservation({ observation: obs1, checkpoint: null, timeZone: TZ });
    const seen = new Set([obs1.eventId]);

    const dup = reconcileObservation({
      observation: obs1,
      checkpoint: d1.nextCheckpoint,
      seenEventIds: seen,
      timeZone: TZ,
    });
    expect(dup.accepted).toBe(false);
    expect(dup.status).toBe(EVENT_STATUSES.DUPLICATE);

    const sameValueLater = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 500,
      sensorTimestampMs: 40000,
      elapsedRealtimeMs: 40000,
      wallClockMs: BASE_WALL + 20000,
      bootGeneration: 1,
    });
    const dZero = reconcileObservation({
      observation: sameValueLater,
      checkpoint: d1.nextCheckpoint,
      seenEventIds: seen,
      timeZone: TZ,
    });
    expect(dZero.accepted).toBe(false);
    expect(dZero.acceptedDelta).toBe(0);
    expect(dZero.reason).toBe('unchanged_cumulative_value');
  });

  test('rejects out-of-order observations within same boot session', () => {
    const checkpoint = {
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      lastCumulativeValue: 2000,
      lastSensorTimestampMs: 500000,
      lastElapsedRealtimeMs: 500000,
      lastWallClockMs: BASE_WALL + 300000,
      bootGeneration: 1,
      lastDayKey: '2026-12-25',
    };

    const older = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 1950,
      sensorTimestampMs: 450000,
      elapsedRealtimeMs: 450000,
      wallClockMs: BASE_WALL + 250000,
      bootGeneration: 1,
    });
    const decision = reconcileObservation({ observation: older, checkpoint, timeZone: TZ });

    expect(decision.accepted).toBe(false);
    expect(decision.status).toBe(EVENT_STATUSES.REJECTED);
    expect(decision.reason).toBe('out_of_order_sensor_timestamp');
    expect(decision.nextCheckpoint).toBe(checkpoint);
  });

  test('rejects negative, NaN, and implausible step jumps/rates', () => {
    const checkpoint = {
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      lastCumulativeValue: 1000,
      lastSensorTimestampMs: 100000,
      lastElapsedRealtimeMs: 100000,
      lastWallClockMs: BASE_WALL,
      bootGeneration: 1,
      lastDayKey: '2026-12-25',
    };

    const neg = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: -5,
      sensorTimestampMs: 120000,
      elapsedRealtimeMs: 120000,
      wallClockMs: BASE_WALL + 20000,
      bootGeneration: 1,
    });
    expect(reconcileObservation({ observation: neg, checkpoint, timeZone: TZ }).status).toBe(
      EVENT_STATUSES.REJECTED
    );

    const nanObs = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: Number.NaN,
      sensorTimestampMs: 120000,
      elapsedRealtimeMs: 120000,
      wallClockMs: BASE_WALL + 20000,
      bootGeneration: 1,
    });
    expect(reconcileObservation({ observation: nanObs, checkpoint, timeZone: TZ }).status).toBe(
      EVENT_STATUSES.REJECTED
    );

    const implausibleRate = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 6000, // 5000 steps in 20 seconds -> 250 steps/s!
      sensorTimestampMs: 120000,
      elapsedRealtimeMs: 120000,
      wallClockMs: BASE_WALL + 20000,
      bootGeneration: 1,
    });
    const rateDecision = reconcileObservation({
      observation: implausibleRate,
      checkpoint,
      timeZone: TZ,
    });
    expect(rateDecision.accepted).toBe(false);
    expect(rateDecision.reason).toBe('implausible_step_rate');
  });

  test('handles sensor counter reset without losing prior totals or producing negative delta', () => {
    const checkpoint = {
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      lastCumulativeValue: 5000,
      lastSensorTimestampMs: 500000,
      lastElapsedRealtimeMs: 500000,
      lastWallClockMs: BASE_WALL,
      bootGeneration: 1,
      lastDayKey: '2026-12-25',
    };

    const resetObs = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 40,
      sensorTimestampMs: 560000,
      elapsedRealtimeMs: 560000,
      wallClockMs: BASE_WALL + 60000,
      bootGeneration: 1,
    });
    const dReset = reconcileObservation({ observation: resetObs, checkpoint, timeZone: TZ });

    expect(dReset.accepted).toBe(false);
    expect(dReset.acceptedDelta).toBe(0);
    expect(dReset.resetDetected).toBe(true);
    expect(dReset.nextCheckpoint.lastCumulativeValue).toBe(40);

    const nextObs = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 100,
      sensorTimestampMs: 620000,
      elapsedRealtimeMs: 620000,
      wallClockMs: BASE_WALL + 120000,
      bootGeneration: 1,
    });
    const dNext = reconcileObservation({
      observation: nextObs,
      checkpoint: dReset.nextCheckpoint,
      timeZone: TZ,
    });
    expect(dNext.accepted).toBe(true);
    expect(dNext.acceptedDelta).toBe(60);
  });

  test('detects device reboot via boot generation bump and monotonic clock drop', () => {
    const checkpoint = {
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      lastCumulativeValue: 8200,
      lastSensorTimestampMs: 9_000_000,
      lastElapsedRealtimeMs: 9_000_000,
      lastWallClockMs: BASE_WALL,
      bootGeneration: 3,
      lastDayKey: '2026-12-25',
    };

    const afterBootGen = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 15,
      sensorTimestampMs: 30_000,
      elapsedRealtimeMs: 30_000,
      wallClockMs: BASE_WALL + 120_000,
      bootGeneration: 4,
    });
    const d1 = reconcileObservation({ observation: afterBootGen, checkpoint, timeZone: TZ });
    expect(d1.resetDetected).toBe(true);
    expect(d1.acceptedDelta).toBe(0);
    expect(d1.reason).toBe('reboot_detected_boot_generation');
    expect(d1.nextCheckpoint.bootGeneration).toBe(4);
    expect(d1.nextCheckpoint.lastCumulativeValue).toBe(15);

    const afterMonotonicDrop = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 20,
      sensorTimestampMs: 25_000,
      elapsedRealtimeMs: 25_000,
      wallClockMs: BASE_WALL + 120_000,
      bootGeneration: null, // tests fallback detection when bootGeneration is unavailable
    });
    const d2 = reconcileObservation({
      observation: afterMonotonicDrop,
      checkpoint,
      timeZone: TZ,
    });
    expect(d2.resetDetected).toBe(true);
    expect(d2.reason).toBe('reboot_detected_monotonic_reset');
  });

  test('does not blindly attribute multi-day unobserved cumulative gap to current day', () => {
    const checkpoint = {
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      lastCumulativeValue: 1000,
      lastSensorTimestampMs: 100_000,
      lastElapsedRealtimeMs: 100_000,
      lastWallClockMs: Date.UTC(2026, 11, 22, 18, 0, 0),
      bootGeneration: 1,
      lastDayKey: '2026-12-22',
    };

    const threeDaysLater = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 16000,
      sensorTimestampMs: 100_000 + 3 * 86400 * 1000,
      elapsedRealtimeMs: 100_000 + 3 * 86400 * 1000,
      wallClockMs: Date.UTC(2026, 11, 25, 18, 0, 0),
      bootGeneration: 1,
    });
    const d = reconcileObservation({ observation: threeDaysLater, checkpoint, timeZone: TZ });

    expect(d.accepted).toBe(false);
    expect(d.acceptedDelta).toBe(0);
    expect(d.reason).toBe('unattributed_day_boundary_gap');
    expect(d.nextCheckpoint.lastCumulativeValue).toBe(16000);
    expect(d.nextCheckpoint.lastDayKey).toBe('2026-12-25');
  });

  test('accepts small same-day delayed batch and flags approximate hourly attribution', () => {
    const checkpoint = {
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      lastCumulativeValue: 2000,
      lastSensorTimestampMs: 100_000,
      lastElapsedRealtimeMs: 100_000,
      lastWallClockMs: Date.UTC(2026, 11, 25, 8, 0, 0),
      bootGeneration: 1,
      lastDayKey: '2026-12-25',
    };
    const twoHoursMs = 2 * 60 * 60 * 1000;
    const delayed = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 3200,
      sensorTimestampMs: 100_000 + twoHoursMs,
      elapsedRealtimeMs: 100_000 + twoHoursMs,
      wallClockMs: Date.UTC(2026, 11, 25, 10, 0, 0),
      bootGeneration: 1,
    });
    const d = reconcileObservation({ observation: delayed, checkpoint, timeZone: TZ });

    expect(d.accepted).toBe(true);
    expect(d.acceptedDelta).toBe(1200);
    expect(d.attributedReliable).toBe(false);
  });

  test('uses monotonic time safely when manual device clock jumps backwards', () => {
    const checkpoint = {
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      lastCumulativeValue: 500,
      lastSensorTimestampMs: 100_000,
      lastElapsedRealtimeMs: 100_000,
      lastWallClockMs: BASE_WALL,
      bootGeneration: 1,
      lastDayKey: '2026-12-25',
    };

    const clockBackward = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 580,
      sensorTimestampMs: 160_000,
      elapsedRealtimeMs: 160_000,
      wallClockMs: BASE_WALL - 300_000, // wall clock moved back 5 min
      bootGeneration: 1,
    });
    const d = reconcileObservation({ observation: clockBackward, checkpoint, timeZone: TZ });

    expect(d.accepted).toBe(true);
    expect(d.acceptedDelta).toBe(80);
  });

  test('prevents double counting between iOS historical and live CMPedometer intervals', () => {
    const t0 = Date.UTC(2026, 11, 25, 8, 0, 0);
    const t1 = Date.UTC(2026, 11, 25, 9, 0, 0);
    const t2 = Date.UTC(2026, 11, 25, 9, 10, 0);

    // 1. Historical query [t0, t1] -> 600 steps
    const hist1 = createRawObservation({
      providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
      sourceClassification: SOURCE_CLASSIFICATIONS.OS_PEDOMETER_HISTORICAL,
      cumulativeValue: 600,
      stepDelta: 600,
      rangeStartWallMs: t0,
      rangeEndWallMs: t1,
      sensorTimestampMs: t1,
      wallClockMs: t1,
      sessionId: 'sess_1',
    });
    const dHist1 = reconcileObservation({ observation: hist1, checkpoint: null, timeZone: TZ });
    expect(dHist1.accepted).toBe(true);
    expect(dHist1.acceptedDelta).toBe(600);

    // 2. Repeated historical query over same window -> duplicate rejected
    const dHistDup = reconcileObservation({
      observation: hist1,
      checkpoint: dHist1.nextCheckpoint,
      timeZone: TZ,
    });
    expect(dHistDup.accepted).toBe(false);
    expect(dHistDup.status).toBe(EVENT_STATUSES.DUPLICATE);

    // 3. Overlapping live anchor starting before t1 -> rejected
    const overlapLive = createRawObservation({
      providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
      sourceClassification: SOURCE_CLASSIFICATIONS.OS_PEDOMETER_CUMULATIVE,
      cumulativeValue: 650,
      rangeStartWallMs: t0 + 10_000,
      rangeEndWallMs: t2,
      sensorTimestampMs: t2,
      wallClockMs: t2,
      sessionId: 'sess_2',
    });
    const dOverlap = reconcileObservation({
      observation: overlapLive,
      checkpoint: dHist1.nextCheckpoint,
      timeZone: TZ,
    });
    expect(dOverlap.accepted).toBe(false);
    expect(dOverlap.reason).toBe('overlapping_live_anchor');
    expect(dOverlap.suggestedQueryStartMs).toBe(t1);

    // 3b. Partially overlapping historical query provides suggestedQueryStartMs for clean recovery
    const partialHist = createRawObservation({
      providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
      sourceClassification: SOURCE_CLASSIFICATIONS.OS_PEDOMETER_HISTORICAL,
      cumulativeValue: 300,
      stepDelta: 300,
      rangeStartWallMs: t0 + 30 * 60 * 1000,
      rangeEndWallMs: t2,
      sensorTimestampMs: t2,
      wallClockMs: t2,
      sessionId: 'sess_2b',
    });
    const dPartialHist = reconcileObservation({
      observation: partialHist,
      checkpoint: dHist1.nextCheckpoint,
      timeZone: TZ,
    });
    expect(dPartialHist.accepted).toBe(false);
    expect(dPartialHist.reason).toBe('overlapping_historical_range');
    expect(dPartialHist.suggestedQueryStartMs).toBe(t1);

    // 4. Clean non-overlapping live stream starting at t1 -> accepted delta advancing smoothly
    const live1 = createRawObservation({
      providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
      sourceClassification: SOURCE_CLASSIFICATIONS.OS_PEDOMETER_CUMULATIVE,
      cumulativeValue: 50,
      rangeStartWallMs: t1,
      rangeEndWallMs: t2,
      sensorTimestampMs: t2,
      wallClockMs: t2,
      sessionId: 'sess_3',
    });
    const dLive1 = reconcileObservation({
      observation: live1,
      checkpoint: dHist1.nextCheckpoint,
      timeZone: TZ,
    });
    expect(dLive1.accepted).toBe(true);
    expect(dLive1.acceptedDelta).toBe(50);

    const live2 = createRawObservation({
      providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
      sourceClassification: SOURCE_CLASSIFICATIONS.OS_PEDOMETER_CUMULATIVE,
      cumulativeValue: 120,
      rangeStartWallMs: t1,
      rangeEndWallMs: t2 + 60_000,
      sensorTimestampMs: t2 + 60_000,
      wallClockMs: t2 + 60_000,
      sessionId: 'sess_3',
    });
    const dLive2 = reconcileObservation({
      observation: live2,
      checkpoint: dLive1.nextCheckpoint,
      timeZone: TZ,
    });
    expect(dLive2.accepted).toBe(true);
    expect(dLive2.acceptedDelta).toBe(70);
  });

  test('isolates provider checkpoints when switching providers', () => {
    const fallbackEvt = createRawObservation({
      providerId: PROVIDER_IDS.ACCELEROMETER_FALLBACK,
      sourceClassification: SOURCE_CLASSIFICATIONS.SOFTWARE_ACCELEROMETER,
      stepDelta: 1,
      sequence: 1,
      sensorTimestampMs: 1000,
      wallClockMs: BASE_WALL,
    });
    const dFb = reconcileObservation({ observation: fallbackEvt, checkpoint: null, timeZone: TZ });
    expect(dFb.accepted).toBe(true);
    expect(dFb.acceptedDelta).toBe(1);

    // Switching to hardware step counter passes null checkpoint for THAT provider -> re-baselines cleanly
    const hwEvt = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 3000,
      sensorTimestampMs: 50000,
      elapsedRealtimeMs: 50000,
      wallClockMs: BASE_WALL + 5000,
      bootGeneration: 1,
    });
    const dHw = reconcileObservation({ observation: hwEvt, checkpoint: null, timeZone: TZ });
    expect(dHw.accepted).toBe(false);
    expect(dHw.acceptedDelta).toBe(0);
    expect(dHw.reason).toBe('initial_baseline_established');
  });

  test('recovers cleanly on valid observation after rejecting an anomalous spike', () => {
    const checkpoint = {
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      lastCumulativeValue: 1000,
      lastSensorTimestampMs: 100_000,
      lastElapsedRealtimeMs: 100_000,
      lastWallClockMs: BASE_WALL,
      bootGeneration: 1,
      lastDayKey: '2026-12-25',
    };

    const anomaly = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 9999, // implausible rate in 15s
      sensorTimestampMs: 115_000,
      elapsedRealtimeMs: 115_000,
      wallClockMs: BASE_WALL + 15_000,
      bootGeneration: 1,
    });
    const dAnom = reconcileObservation({ observation: anomaly, checkpoint, timeZone: TZ });
    expect(dAnom.accepted).toBe(false);
    expect(dAnom.nextCheckpoint).toBe(checkpoint);

    const validNext = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 1045,
      sensorTimestampMs: 145_000,
      elapsedRealtimeMs: 145_000,
      wallClockMs: BASE_WALL + 45_000,
      bootGeneration: 1,
    });
    const dValid = reconcileObservation({
      observation: validNext,
      checkpoint: dAnom.nextCheckpoint,
      timeZone: TZ,
    });
    expect(dValid.accepted).toBe(true);
    expect(dValid.acceptedDelta).toBe(45);
  });
});
