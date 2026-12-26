/**
 * Standard metric/imperial unit conversion constants and validation bounds.
 * Internal calculations always use metric units (meters, kilograms, kcal).
 */

export const UNIT_SYSTEMS = Object.freeze({
  METRIC: 'metric',
  IMPERIAL: 'imperial',
});

export const CONVERSIONS = Object.freeze({
  METERS_PER_KM: 1000,
  METERS_PER_MILE: 1609.344,
  CM_PER_INCH: 2.54,
  CM_PER_FOOT: 30.48,
  KG_PER_LB: 0.45359237,
  METERS_PER_FOOT: 0.3048,
  CM_PER_METER: 100,
});

export const PROFILE_BOUNDS = Object.freeze({
  minHeightCm: 100,
  maxHeightCm: 250,
  minWeightKg: 25,
  maxWeightKg: 300,
  minStepLengthM: 0.35,
  maxStepLengthM: 1.35,
});

/**
 * Conservative height-to-step-length coefficient.
 * Note: Population averages range roughly from 0.413 (female) to 0.415 (male)
 * of standing height for walking step length. We use 0.414 as a sex-neutral
 * initial estimate when manual step length is not configured, and always label
 * step-derived distance as estimated.
 */
export const HEIGHT_TO_STEP_LENGTH_RATIO = 0.414;

/**
 * Fallback default step length (meters) ONLY used internally when neither height
 * nor manual step length is provided, or callers may display unavailable if desired.
 * Here we expose an explicit neutral estimate metadata flag so the UI can distinguish
 * height-based, manual, and default estimates.
 */
export const DEFAULT_FALLBACK_STEP_LENGTH_M = 0.72;
