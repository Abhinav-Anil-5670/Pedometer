import {
  DATA_QUALITY,
  EVENT_STATUSES,
  MAX_PLAUSIBLE_SINGLE_DELTA,
  MAX_PLAUSIBLE_STEPS_PER_SEC,
  MAX_RELIABLE_HOUR_ATTRIBUTION_GAP_MS,
  SOURCE_CLASSIFICATIONS,
} from '@/constants/tracking';
import {
  diffDayKeys,
  getDeviceTimeZone,
  getLocalDayKey,
  getLocalHour,
  getUtcOffsetMinutes,
} from '@/utils/calendar';
import { isValidFiniteNumber } from '@/engine/events/activityEvent';

/**
 * Pure, deterministic, side-effect-free step reconciliation engine.
 *
 * Enforced data integrity invariants:
 * - Never counts the same observation twice (idempotent via eventId & monotonic checks).
 * - Never generates negative step increments.
 * - Never adds the entire cumulative sensor value as steps after restart or initial read.
 * - Never resets or destroys previously recorded totals when a sensor counter resets.
 * - Never adds overlapping historical and live CMPedometer intervals twice.
 * - Never assigns an entire multi-day cumulative gap blindly to the current day.
 * - Uses monotonic elapsedRealtimeMs (when available) for ordering & rate checks
 *   rather than assuming wall-clock time always moves forward.
 */
export function reconcileObservation({
  observation,
  checkpoint = null,
  seenEventIds = null,
  timeZone = getDeviceTimeZone(),
  nowWallMs = null,
}) {
  const effectiveWallMs = isValidFiniteNumber(observation.wallClockMs)
    ? observation.wallClockMs
    : isValidFiniteNumber(nowWallMs)
      ? nowWallMs
      : Date.now();

  const dayKey = getLocalDayKey(
    observation.rangeEndWallMs ?? effectiveWallMs,
    timeZone
  );
  const hour = getLocalHour(
    observation.rangeEndWallMs ?? effectiveWallMs,
    timeZone
  );
  const utcOffsetMinutes = getUtcOffsetMinutes(
    observation.rangeEndWallMs ?? effectiveWallMs,
    timeZone
  );

  const baseLedger = {
    eventId: observation.eventId,
    providerId: observation.providerId,
    sessionId: observation.sessionId || null,
    dayKey,
    hour,
    sourceClassification: observation.sourceClassification,
    cumulativeValue: observation.cumulativeValue,
    stepDelta: null,
    sensorTimestampMs: observation.sensorTimestampMs,
    wallClockMs: effectiveWallMs,
    elapsedRealtimeMs: observation.elapsedRealtimeMs ?? null,
    bootGeneration: observation.bootGeneration ?? null,
    qualityFlag: observation.dataQuality || DATA_QUALITY.HARDWARE_MEASURED,
  };

  // 1. Exact duplicate event ID check
  if (seenEventIds && seenEventIds.has(observation.eventId)) {
    return reject(baseLedger, EVENT_STATUSES.DUPLICATE, 'duplicate_event_id', checkpoint, dayKey, hour, timezoneInfo(timeZone, utcOffsetMinutes));
  }

  // 2. Branch by source classification
  switch (observation.sourceClassification) {
    case SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE:
      return reconcileHardwareCumulative({
        observation,
        checkpoint,
        baseLedger,
        dayKey,
        hour,
        timeZone,
        utcOffsetMinutes,
      });

    case SOURCE_CLASSIFICATIONS.OS_PEDOMETER_CUMULATIVE:
    case SOURCE_CLASSIFICATIONS.OS_PEDOMETER_HISTORICAL:
      return reconcileRangePedometer({
        observation,
        checkpoint,
        baseLedger,
        dayKey,
        hour,
        timeZone,
        utcOffsetMinutes,
      });

    case SOURCE_CLASSIFICATIONS.HARDWARE_EVENT:
    case SOURCE_CLASSIFICATIONS.SOFTWARE_ACCELEROMETER:
    case SOURCE_CLASSIFICATIONS.SYNTHETIC_TEST:
      return reconcileDiscreteStepEvent({
        observation,
        checkpoint,
        baseLedger,
        dayKey,
        hour,
        timeZone,
        utcOffsetMinutes,
      });

    default:
      return reject(
        baseLedger,
        EVENT_STATUSES.REJECTED,
        'unsupported_source_classification',
        checkpoint,
        dayKey,
        hour,
        timezoneInfo(timeZone, utcOffsetMinutes)
      );
  }
}

function timezoneInfo(timeZone, utcOffsetMinutes) {
  return { timezoneId: timeZone, utcOffsetMinutes };
}

function reject(baseLedger, status, reason, checkpoint, dayKey, hour, tz, extra = {}) {
  return {
    accepted: false,
    acceptedDelta: 0,
    status,
    reason,
    resetDetected: false,
    attributedReliable: false,
    attributionNotes: null,
    dayKey,
    hour,
    timezoneId: tz.timezoneId,
    utcOffsetMinutes: tz.utcOffsetMinutes,
    nextCheckpoint: checkpoint,
    ledgerEvent: {
      ...baseLedger,
      status,
      stepDelta: 0,
      reason,
    },
    ...extra,
  };
}

function reconcileHardwareCumulative({
  observation,
  checkpoint,
  baseLedger,
  dayKey,
  hour,
  timeZone,
  utcOffsetMinutes,
}) {
  const tz = timezoneInfo(timeZone, utcOffsetMinutes);
  const cumulative = observation.cumulativeValue;

  if (!isValidFiniteNumber(cumulative) || cumulative < 0) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'invalid_cumulative_value', checkpoint, dayKey, hour, tz);
  }

  const roundedCumulative = Math.floor(cumulative);
  const nextBaseCheckpoint = {
    providerId: observation.providerId,
    sessionId: observation.sessionId || null,
    lastCumulativeValue: roundedCumulative,
    lastSensorTimestampMs: observation.sensorTimestampMs,
    lastWallClockMs: observation.wallClockMs,
    lastElapsedRealtimeMs: observation.elapsedRealtimeMs ?? null,
    bootGeneration: observation.bootGeneration ?? null,
    lastRangeEndWallMs: null,
    lastDayKey: dayKey,
  };

  // No previous checkpoint for this provider -> establish initial baseline WITHOUT adding cumulative value.
  if (!checkpoint || !isValidFiniteNumber(checkpoint.lastCumulativeValue)) {
    return {
      accepted: false,
      acceptedDelta: 0,
      status: EVENT_STATUSES.RESET_MARKER,
      reason: 'initial_baseline_established',
      resetDetected: false,
      attributedReliable: true,
      attributionNotes: null,
      dayKey,
      hour,
      ...tz,
      nextCheckpoint: nextBaseCheckpoint,
      ledgerEvent: {
        ...baseLedger,
        cumulativeValue: roundedCumulative,
        status: EVENT_STATUSES.RESET_MARKER,
        stepDelta: 0,
        reason: 'initial_baseline_established',
      },
    };
  }

  // Detect device reboot / sensor counter reset using boot generation or monotonic clock drop
  const hasBothBootGenerations =
    isValidFiniteNumber(observation.bootGeneration) &&
    isValidFiniteNumber(checkpoint.bootGeneration);

  const bootGenerationChanged =
    hasBothBootGenerations && observation.bootGeneration > checkpoint.bootGeneration;

  // Only infer reboot from monotonic clock regression when bootGeneration is unavailable.
  // When both share the same bootGeneration, a backward timestamp is an out-of-order event.
  const monotonicClockReset =
    !hasBothBootGenerations &&
    isValidFiniteNumber(observation.elapsedRealtimeMs) &&
    isValidFiniteNumber(checkpoint.lastElapsedRealtimeMs) &&
    observation.elapsedRealtimeMs + 5000 < checkpoint.lastElapsedRealtimeMs;

  const cumulativeDropped = roundedCumulative < checkpoint.lastCumulativeValue;

  if (bootGenerationChanged || monotonicClockReset) {
    // Device rebooted: cumulative counter restarted from 0. Preserve existing DB totals.
    // Re-baseline safely to the new cumulative value if the gap across reboot is unknown;
    // do not fabricate or blindly add historical unknown values.
    const reason = bootGenerationChanged
      ? 'reboot_detected_boot_generation'
      : 'reboot_detected_monotonic_reset';
    return {
      accepted: false,
      acceptedDelta: 0,
      status: EVENT_STATUSES.RESET_MARKER,
      reason,
      resetDetected: true,
      attributedReliable: false,
      attributionNotes: 'Sensor baseline reset after device reboot; prior totals preserved.',
      dayKey,
      hour,
      ...tz,
      nextCheckpoint: nextBaseCheckpoint,
      ledgerEvent: {
        ...baseLedger,
        cumulativeValue: roundedCumulative,
        status: EVENT_STATUSES.RESET_MARKER,
        stepDelta: 0,
        reason,
        qualityFlag: DATA_QUALITY.UNOBSERVED_GAP,
      },
    };
  }

  // Check out-of-order monotonic timestamp within the same boot session
  if (
    isValidFiniteNumber(observation.sensorTimestampMs) &&
    isValidFiniteNumber(checkpoint.lastSensorTimestampMs) &&
    observation.sensorTimestampMs < checkpoint.lastSensorTimestampMs
  ) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'out_of_order_sensor_timestamp', checkpoint, dayKey, hour, tz);
  }

  if (
    isValidFiniteNumber(observation.elapsedRealtimeMs) &&
    isValidFiniteNumber(checkpoint.lastElapsedRealtimeMs) &&
    observation.elapsedRealtimeMs < checkpoint.lastElapsedRealtimeMs
  ) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'out_of_order_elapsed_realtime', checkpoint, dayKey, hour, tz);
  }

  // Cumulative dropped without explicit reboot flag -> treat as sensor reset, re-baseline safely
  if (cumulativeDropped) {
    return {
      accepted: false,
      acceptedDelta: 0,
      status: EVENT_STATUSES.RESET_MARKER,
      reason: 'sensor_counter_reset',
      resetDetected: true,
      attributedReliable: false,
      attributionNotes: 'Hardware step counter reset detected; prior totals preserved.',
      dayKey,
      hour,
      ...tz,
      nextCheckpoint: nextBaseCheckpoint,
      ledgerEvent: {
        ...baseLedger,
        cumulativeValue: roundedCumulative,
        status: EVENT_STATUSES.RESET_MARKER,
        stepDelta: 0,
        reason: 'sensor_counter_reset',
        qualityFlag: DATA_QUALITY.UNOBSERVED_GAP,
      },
    };
  }

  const delta = roundedCumulative - checkpoint.lastCumulativeValue;

  // Repeated / unchanged sensor reading
  if (delta === 0) {
    // Advance timestamps only if sensor timestamp moved forward
    const shouldAdvance =
      isValidFiniteNumber(observation.sensorTimestampMs) &&
      isValidFiniteNumber(checkpoint.lastSensorTimestampMs) &&
      observation.sensorTimestampMs > checkpoint.lastSensorTimestampMs;
    return {
      accepted: false,
      acceptedDelta: 0,
      status: EVENT_STATUSES.DUPLICATE,
      reason: 'unchanged_cumulative_value',
      resetDetected: false,
      attributedReliable: true,
      attributionNotes: null,
      dayKey,
      hour,
      ...tz,
      nextCheckpoint: shouldAdvance ? nextBaseCheckpoint : checkpoint,
      ledgerEvent: {
        ...baseLedger,
        cumulativeValue: roundedCumulative,
        status: EVENT_STATUSES.DUPLICATE,
        stepDelta: 0,
        reason: 'unchanged_cumulative_value',
      },
    };
  }

  // Sanity guard against corrupted single-jump readings
  if (delta > MAX_PLAUSIBLE_SINGLE_DELTA) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'implausible_single_delta', checkpoint, dayKey, hour, tz);
  }

  // Compute monotonic elapsed time when available (preferred over wall-clock)
  let elapsedMs = null;
  if (
    isValidFiniteNumber(observation.elapsedRealtimeMs) &&
    isValidFiniteNumber(checkpoint.lastElapsedRealtimeMs) &&
    observation.elapsedRealtimeMs >= checkpoint.lastElapsedRealtimeMs
  ) {
    elapsedMs = observation.elapsedRealtimeMs - checkpoint.lastElapsedRealtimeMs;
  } else if (
    isValidFiniteNumber(observation.sensorTimestampMs) &&
    isValidFiniteNumber(checkpoint.lastSensorTimestampMs) &&
    observation.sensorTimestampMs >= checkpoint.lastSensorTimestampMs
  ) {
    elapsedMs = observation.sensorTimestampMs - checkpoint.lastSensorTimestampMs;
  } else if (
    isValidFiniteNumber(observation.wallClockMs) &&
    isValidFiniteNumber(checkpoint.lastWallClockMs) &&
    observation.wallClockMs >= checkpoint.lastWallClockMs
  ) {
    elapsedMs = observation.wallClockMs - checkpoint.lastWallClockMs;
  }

  if (elapsedMs !== null && elapsedMs >= 10000) {
    const rate = delta / (elapsedMs / 1000);
    if (rate > MAX_PLAUSIBLE_STEPS_PER_SEC) {
      return reject(baseLedger, EVENT_STATUSES.REJECTED, 'implausible_step_rate', checkpoint, dayKey, hour, tz);
    }
  }

  // Day boundary protection:
  // If crossing one or more local calendar days with an unobserved cumulative delta,
  // do NOT dump multi-day cumulative steps into today without historical intervals!
  if (checkpoint.lastDayKey && dayKey && checkpoint.lastDayKey !== dayKey) {
    const dayGap = diffDayKeys(checkpoint.lastDayKey, dayKey);
    const largeCrossMidnightGap =
      dayGap === null ||
      dayGap > 1 ||
      (elapsedMs !== null && elapsedMs > MAX_RELIABLE_HOUR_ATTRIBUTION_GAP_MS);

    if (largeCrossMidnightGap) {
      return {
        accepted: false,
        acceptedDelta: 0,
        status: EVENT_STATUSES.RESET_MARKER,
        reason: 'unattributed_day_boundary_gap',
        resetDetected: false,
        attributedReliable: false,
        attributionNotes: `Re-baselined across ${dayGap ?? 'unknown'}-day gap without per-day history (${delta} steps unattributed).`,
        dayKey,
        hour,
        ...tz,
        nextCheckpoint: nextBaseCheckpoint,
        ledgerEvent: {
          ...baseLedger,
          cumulativeValue: roundedCumulative,
          status: EVENT_STATUSES.RESET_MARKER,
          stepDelta: 0,
          reason: `unattributed_day_boundary_gap:${delta}`,
          qualityFlag: DATA_QUALITY.UNOBSERVED_GAP,
        },
      };
    }

    // Small single-midnight rollover (<= 1 hour gap):
    // Attribute to the observation's dayKey with explicit partial_attribution quality flag.
    return {
      accepted: true,
      acceptedDelta: delta,
      status: EVENT_STATUSES.ACCEPTED,
      reason: 'midnight_rollover_accepted_partial',
      resetDetected: false,
      attributedReliable: false,
      attributionNotes: 'Small observation batch spanned local midnight.',
      dayKey,
      hour,
      ...tz,
      nextCheckpoint: nextBaseCheckpoint,
      ledgerEvent: {
        ...baseLedger,
        cumulativeValue: roundedCumulative,
        status: EVENT_STATUSES.ACCEPTED,
        stepDelta: delta,
        reason: 'midnight_rollover_accepted_partial',
        qualityFlag: DATA_QUALITY.PARTIAL_ATTRIBUTION,
      },
    };
  }

  // Same calendar day: check hour bucket reliability
  const attributedReliable =
    elapsedMs === null || elapsedMs <= MAX_RELIABLE_HOUR_ATTRIBUTION_GAP_MS;

  return {
    accepted: true,
    acceptedDelta: delta,
    status: EVENT_STATUSES.ACCEPTED,
    reason: attributedReliable ? 'cumulative_delta_accepted' : 'large_same_day_batch_accepted',
    resetDetected: false,
    attributedReliable,
    attributionNotes: attributedReliable
      ? null
      : 'Hourly attribution approximate due to delayed cumulative sensor batch.',
    dayKey,
    hour,
    ...tz,
    nextCheckpoint: nextBaseCheckpoint,
    ledgerEvent: {
      ...baseLedger,
      cumulativeValue: roundedCumulative,
      status: EVENT_STATUSES.ACCEPTED,
      stepDelta: delta,
      reason: attributedReliable ? 'cumulative_delta_accepted' : 'large_same_day_batch_accepted',
      qualityFlag: attributedReliable
        ? DATA_QUALITY.HARDWARE_MEASURED
        : DATA_QUALITY.PARTIAL_ATTRIBUTION,
    },
  };
}

/**
 * Reconciles Apple Core Motion CMPedometer live and historical range observations.
 * Both live (`startUpdates(from:)`) and historical (`queryPedometerData(from:to:)`)
 * carry explicit [rangeStartWallMs, rangeEndWallMs] intervals.
 *
 * Strategy to prevent double-counting:
 * - Track checkpoint.lastRangeEndWallMs (high-water mark already accounted for).
 * - If rangeEndWallMs <= lastRangeEndWallMs -> duplicate/already covered -> reject!
 * - If rangeStartWallMs < lastRangeEndWallMs < rangeEndWallMs:
 *     * If same cumulative anchor (live stream advancing), use cumulativeValue - lastCumulativeValue.
 *     * Otherwise (e.g. historical query overlapping prior live session), reject overlapping
 *       portion cleanly and require callers to query strictly from lastRangeEndWallMs!
 */
function reconcileRangePedometer({
  observation,
  checkpoint,
  baseLedger,
  dayKey,
  hour,
  timeZone,
  utcOffsetMinutes,
}) {
  const tz = timezoneInfo(timeZone, utcOffsetMinutes);
  const { rangeStartWallMs, rangeEndWallMs, cumulativeValue, stepDelta } = observation;

  if (!isValidFiniteNumber(rangeStartWallMs) || !isValidFiniteNumber(rangeEndWallMs)) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'missing_pedometer_range', checkpoint, dayKey, hour, tz);
  }
  if (rangeEndWallMs <= rangeStartWallMs) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'invalid_pedometer_range', checkpoint, dayKey, hour, tz);
  }

  const totalValue = isValidFiniteNumber(cumulativeValue)
    ? Math.floor(cumulativeValue)
    : isValidFiniteNumber(stepDelta)
      ? Math.floor(stepDelta)
      : null;

  if (totalValue === null || totalValue < 0) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'invalid_pedometer_steps', checkpoint, dayKey, hour, tz);
  }

  const isHistorical =
    observation.sourceClassification === SOURCE_CLASSIFICATIONS.OS_PEDOMETER_HISTORICAL;

  // Reject already-covered interval (prevents double counting historical + live!)
  if (
    checkpoint &&
    isValidFiniteNumber(checkpoint.lastRangeEndWallMs) &&
    rangeEndWallMs <= checkpoint.lastRangeEndWallMs
  ) {
    return reject(baseLedger, EVENT_STATUSES.DUPLICATE, 'range_already_reconciled', checkpoint, dayKey, hour, tz);
  }

  // Case A: Non-overlapping historical range starting at or after previous high-water mark
  if (isHistorical) {
    if (
      checkpoint &&
      isValidFiniteNumber(checkpoint.lastRangeEndWallMs) &&
      rangeStartWallMs < checkpoint.lastRangeEndWallMs - 1000
    ) {
      return reject(
        baseLedger,
        EVENT_STATUSES.REJECTED,
        'overlapping_historical_range',
        checkpoint,
        dayKey,
        hour,
        tz,
        { suggestedQueryStartMs: checkpoint.lastRangeEndWallMs }
      );
    }

    const nextCheckpoint = {
      providerId: observation.providerId,
      sessionId: observation.sessionId || null,
      lastCumulativeValue: null,
      lastSensorTimestampMs: rangeEndWallMs,
      lastWallClockMs: observation.wallClockMs,
      lastElapsedRealtimeMs: observation.elapsedRealtimeMs ?? null,
      bootGeneration: observation.bootGeneration ?? null,
      lastRangeEndWallMs: rangeEndWallMs,
      lastDayKey: dayKey,
    };

    if (totalValue === 0) {
      return {
        accepted: false,
        acceptedDelta: 0,
        status: EVENT_STATUSES.DUPLICATE,
        reason: 'historical_zero_steps',
        resetDetected: false,
        attributedReliable: true,
        attributionNotes: null,
        dayKey,
        hour,
        ...tz,
        nextCheckpoint,
        ledgerEvent: {
          ...baseLedger,
          cumulativeValue: 0,
          stepDelta: 0,
          status: EVENT_STATUSES.DUPLICATE,
          reason: 'historical_zero_steps',
        },
      };
    }

    const durationMs = rangeEndWallMs - rangeStartWallMs;
    const attributedReliable = durationMs <= MAX_RELIABLE_HOUR_ATTRIBUTION_GAP_MS;

    return {
      accepted: true,
      acceptedDelta: totalValue,
      status: EVENT_STATUSES.RECONCILED,
      reason: 'historical_range_accepted',
      resetDetected: false,
      attributedReliable,
      attributionNotes: attributedReliable
        ? null
        : 'Historical interval exceeds 1 hour; hourly bar reflects query end hour.',
      dayKey,
      hour,
      ...tz,
      nextCheckpoint,
      ledgerEvent: {
        ...baseLedger,
        cumulativeValue: totalValue,
        stepDelta: totalValue,
        status: EVENT_STATUSES.RECONCILED,
        reason: 'historical_range_accepted',
        qualityFlag: DATA_QUALITY.OS_HISTORICAL,
      },
    };
  }

  // Case B: Live cumulative CMPedometer stream from anchor `rangeStartWallMs`
  const sameAnchor =
    checkpoint &&
    checkpoint.sessionId === observation.sessionId &&
    isValidFiniteNumber(checkpoint.lastCumulativeValue);

  if (sameAnchor) {
    if (totalValue < checkpoint.lastCumulativeValue) {
      return reject(baseLedger, EVENT_STATUSES.REJECTED, 'pedometer_live_regression', checkpoint, dayKey, hour, tz);
    }
    const delta = totalValue - checkpoint.lastCumulativeValue;
    const nextCheckpoint = {
      providerId: observation.providerId,
      sessionId: observation.sessionId || null,
      lastCumulativeValue: totalValue,
      lastSensorTimestampMs: rangeEndWallMs,
      lastWallClockMs: observation.wallClockMs,
      lastElapsedRealtimeMs: observation.elapsedRealtimeMs ?? null,
      bootGeneration: observation.bootGeneration ?? null,
      lastRangeEndWallMs: rangeEndWallMs,
      lastDayKey: dayKey,
    };

    if (delta === 0) {
      return {
        accepted: false,
        acceptedDelta: 0,
        status: EVENT_STATUSES.DUPLICATE,
        reason: 'unchanged_live_pedometer',
        resetDetected: false,
        attributedReliable: true,
        attributionNotes: null,
        dayKey,
        hour,
        ...tz,
        nextCheckpoint,
        ledgerEvent: {
          ...baseLedger,
          cumulativeValue: totalValue,
          stepDelta: 0,
          status: EVENT_STATUSES.DUPLICATE,
          reason: 'unchanged_live_pedometer',
        },
      };
    }

    return {
      accepted: true,
      acceptedDelta: delta,
      status: EVENT_STATUSES.ACCEPTED,
      reason: 'live_pedometer_delta_accepted',
      resetDetected: false,
      attributedReliable: true,
      attributionNotes: null,
      dayKey,
      hour,
      ...tz,
      nextCheckpoint,
      ledgerEvent: {
        ...baseLedger,
        cumulativeValue: totalValue,
        stepDelta: delta,
        status: EVENT_STATUSES.ACCEPTED,
        reason: 'live_pedometer_delta_accepted',
      },
    };
  }

  // New live stream anchor: ensure it doesn't overlap an already-reconciled historical range
  if (
    checkpoint &&
    isValidFiniteNumber(checkpoint.lastRangeEndWallMs) &&
    rangeStartWallMs < checkpoint.lastRangeEndWallMs - 1000
  ) {
    return reject(
      baseLedger,
      EVENT_STATUSES.REJECTED,
      'overlapping_live_anchor',
      checkpoint,
      dayKey,
      hour,
      tz,
      { suggestedQueryStartMs: checkpoint.lastRangeEndWallMs }
    );
  }

  const nextCheckpoint = {
    providerId: observation.providerId,
    sessionId: observation.sessionId || null,
    lastCumulativeValue: totalValue,
    lastSensorTimestampMs: rangeEndWallMs,
    lastWallClockMs: observation.wallClockMs,
    lastElapsedRealtimeMs: observation.elapsedRealtimeMs ?? null,
    bootGeneration: observation.bootGeneration ?? null,
    lastRangeEndWallMs: rangeEndWallMs,
    lastDayKey: dayKey,
  };

  if (totalValue === 0) {
    return {
      accepted: false,
      acceptedDelta: 0,
      status: EVENT_STATUSES.RESET_MARKER,
      reason: 'live_pedometer_anchor_initialized',
      resetDetected: false,
      attributedReliable: true,
      attributionNotes: null,
      dayKey,
      hour,
      ...tz,
      nextCheckpoint,
      ledgerEvent: {
        ...baseLedger,
        cumulativeValue: 0,
        stepDelta: 0,
        status: EVENT_STATUSES.RESET_MARKER,
        reason: 'live_pedometer_anchor_initialized',
      },
    };
  }

  return {
    accepted: true,
    acceptedDelta: totalValue,
    status: EVENT_STATUSES.ACCEPTED,
    reason: 'live_pedometer_initial_interval_accepted',
    resetDetected: false,
    attributedReliable: true,
    attributionNotes: null,
    dayKey,
    hour,
    ...tz,
    nextCheckpoint,
    ledgerEvent: {
      ...baseLedger,
      cumulativeValue: totalValue,
      stepDelta: totalValue,
      status: EVENT_STATUSES.ACCEPTED,
      reason: 'live_pedometer_initial_interval_accepted',
    },
  };
}

/**
 * Reconciles discrete step events (TYPE_STEP_DETECTOR, accelerometer fallback,
 * or isolated synthetic test events).
 */
function reconcileDiscreteStepEvent({
  observation,
  checkpoint,
  baseLedger,
  dayKey,
  hour,
  timeZone,
  utcOffsetMinutes,
}) {
  const tz = timezoneInfo(timeZone, utcOffsetMinutes);
  const delta = observation.stepDelta;

  if (!isValidFiniteNumber(delta) || delta <= 0) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'invalid_step_delta', checkpoint, dayKey, hour, tz);
  }

  const roundedDelta = Math.floor(delta);
  if (roundedDelta <= 0 || roundedDelta > MAX_PLAUSIBLE_SINGLE_DELTA) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'implausible_discrete_delta', checkpoint, dayKey, hour, tz);
  }

  // Reject out-of-order sensor timestamps when monotonic timestamp exists
  if (
    checkpoint &&
    isValidFiniteNumber(observation.sensorTimestampMs) &&
    isValidFiniteNumber(checkpoint.lastSensorTimestampMs) &&
    observation.sensorTimestampMs < checkpoint.lastSensorTimestampMs
  ) {
    return reject(baseLedger, EVENT_STATUSES.REJECTED, 'out_of_order_discrete_event', checkpoint, dayKey, hour, tz);
  }

  // Guard duplicate identical discrete timestamp from same provider
  if (
    checkpoint &&
    isValidFiniteNumber(observation.sensorTimestampMs) &&
    isValidFiniteNumber(checkpoint.lastSensorTimestampMs) &&
    observation.sensorTimestampMs === checkpoint.lastSensorTimestampMs &&
    observation.sequence === null
  ) {
    return reject(baseLedger, EVENT_STATUSES.DUPLICATE, 'duplicate_discrete_timestamp', checkpoint, dayKey, hour, tz);
  }

  const nextCheckpoint = {
    providerId: observation.providerId,
    sessionId: observation.sessionId || null,
    lastCumulativeValue: null,
    lastSensorTimestampMs: observation.sensorTimestampMs,
    lastWallClockMs: observation.wallClockMs,
    lastElapsedRealtimeMs: observation.elapsedRealtimeMs ?? null,
    bootGeneration: observation.bootGeneration ?? null,
    lastRangeEndWallMs: null,
    lastDayKey: dayKey,
  };

  return {
    accepted: true,
    acceptedDelta: roundedDelta,
    status: EVENT_STATUSES.ACCEPTED,
    reason: 'discrete_step_accepted',
    resetDetected: false,
    attributedReliable: true,
    attributionNotes: null,
    dayKey,
    hour,
    ...tz,
    nextCheckpoint,
    ledgerEvent: {
      ...baseLedger,
      cumulativeValue: null,
      stepDelta: roundedDelta,
      status: EVENT_STATUSES.ACCEPTED,
      reason: 'discrete_step_accepted',
    },
  };
}
