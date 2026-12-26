let localCounter = 0;

/**
 * Generates a collision-resistant local identifier for sessions and events.
 * Uses no external network or random UUID dependency required at runtime.
 */
export function generateId(prefix = 'id') {
  localCounter = (localCounter + 1) % 1000000;
  const ts = Date.now().toString(36);
  const rand = Math.floor(Math.random() * 0xfffffff).toString(36);
  const seq = localCounter.toString(36);
  return `${prefix}_${ts}_${seq}_${rand}`;
}

/**
 * Generates a deterministic idempotency event ID for cumulative or interval
 * observations so replayed identical observations are naturally deduplicated.
 */
export function buildDeterministicEventId({
  providerId,
  sourceClassification,
  sensorTimestampMs,
  cumulativeValue,
  stepDelta,
  sequence,
  rangeStartWallMs,
  rangeEndWallMs,
  bootGeneration,
}) {
  const parts = [
    providerId || 'unknown',
    sourceClassification || 'raw',
    bootGeneration ?? 'na',
    sensorTimestampMs !== null && sensorTimestampMs !== undefined
      ? Math.round(sensorTimestampMs)
      : 'na',
    cumulativeValue !== null && cumulativeValue !== undefined
      ? Math.round(cumulativeValue)
      : 'na',
    stepDelta !== null && stepDelta !== undefined ? Math.round(stepDelta) : 'na',
    sequence ?? 'na',
    rangeStartWallMs !== null && rangeStartWallMs !== undefined
      ? Math.round(rangeStartWallMs)
      : 'na',
    rangeEndWallMs !== null && rangeEndWallMs !== undefined
      ? Math.round(rangeEndWallMs)
      : 'na',
  ];
  return `evt:${parts.join(':')}`;
}
