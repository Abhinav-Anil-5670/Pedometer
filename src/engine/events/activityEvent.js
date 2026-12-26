import {
  DATA_QUALITY,
  EVENT_STATUSES,
  SOURCE_CLASSIFICATIONS,
} from '@/constants/tracking';
import { buildDeterministicEventId } from '@/utils/id';

/**
 * Creates a normalized raw sensor observation separating incoming hardware/OS
 * readings from accepted daily activity increments.
 */
export function createRawObservation(input) {
  const wallClockMs =
    typeof input.wallClockMs === 'number' && Number.isFinite(input.wallClockMs)
      ? Math.round(input.wallClockMs)
      : Date.now();

  const sensorTimestampMs =
    typeof input.sensorTimestampMs === 'number' && Number.isFinite(input.sensorTimestampMs)
      ? Math.round(input.sensorTimestampMs)
      : wallClockMs;

  const elapsedRealtimeMs =
    typeof input.elapsedRealtimeMs === 'number' && Number.isFinite(input.elapsedRealtimeMs)
      ? Math.round(input.elapsedRealtimeMs)
      : null;

  const cumulativeValue =
    input.cumulativeValue === null || input.cumulativeValue === undefined
      ? null
      : Number(input.cumulativeValue);

  const stepDelta =
    input.stepDelta === null || input.stepDelta === undefined ? null : Number(input.stepDelta);

  const rangeStartWallMs =
    typeof input.rangeStartWallMs === 'number' && Number.isFinite(input.rangeStartWallMs)
      ? Math.round(input.rangeStartWallMs)
      : null;

  const rangeEndWallMs =
    typeof input.rangeEndWallMs === 'number' && Number.isFinite(input.rangeEndWallMs)
      ? Math.round(input.rangeEndWallMs)
      : null;

  const sourceClassification =
    input.sourceClassification || SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE;

  const eventId =
    input.eventId ||
    buildDeterministicEventId({
      providerId: input.providerId,
      sourceClassification,
      sensorTimestampMs,
      cumulativeValue,
      stepDelta,
      sequence: input.sequence,
      rangeStartWallMs,
      rangeEndWallMs,
      bootGeneration: input.bootGeneration,
    });

  return {
    eventId,
    providerId: input.providerId,
    sessionId: input.sessionId || null,
    sourceClassification,
    status: EVENT_STATUSES.RAW,
    cumulativeValue,
    stepDelta,
    sequence: input.sequence ?? null,
    sensorTimestampMs,
    wallClockMs,
    elapsedRealtimeMs,
    bootGeneration: input.bootGeneration ?? null,
    rangeStartWallMs,
    rangeEndWallMs,
    accuracy: input.accuracy ?? null,
    dataQuality:
      input.dataQuality || defaultQualityForClassification(sourceClassification),
  };
}

export function defaultQualityForClassification(sourceClassification) {
  switch (sourceClassification) {
    case SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE:
    case SOURCE_CLASSIFICATIONS.HARDWARE_EVENT:
    case SOURCE_CLASSIFICATIONS.OS_PEDOMETER_CUMULATIVE:
      return DATA_QUALITY.HARDWARE_MEASURED;
    case SOURCE_CLASSIFICATIONS.OS_PEDOMETER_HISTORICAL:
      return DATA_QUALITY.OS_HISTORICAL;
    case SOURCE_CLASSIFICATIONS.SOFTWARE_ACCELEROMETER:
      return DATA_QUALITY.ESTIMATED_FALLBACK;
    default:
      return DATA_QUALITY.PARTIAL_ATTRIBUTION;
  }
}

export function isValidFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
