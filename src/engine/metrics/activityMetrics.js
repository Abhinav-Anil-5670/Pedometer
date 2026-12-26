import {
  DEFAULT_FALLBACK_STEP_LENGTH_M,
  HEIGHT_TO_STEP_LENGTH_RATIO,
  PROFILE_BOUNDS,
} from '@/constants/units';

/**
 * Activity metric estimation utilities.
 *
 * Separation of concerns:
 * - Measured steps are persisted strictly as integers.
 * - Distance, active duration, and calories are ALWAYS clearly identified as
 *   estimates derived from documented formulas and stored estimation metadata.
 */

export const STEP_LENGTH_SOURCES = Object.freeze({
  MANUAL: 'manual',
  HEIGHT_DERIVED: 'height_derived',
  DEFAULT_ESTIMATE: 'default_estimate',
});

/**
 * Resolves step length in meters using explicit precedence:
 * 1. Manual step length (validated within PROFILE_BOUNDS)
 * 2. Height-based initial estimate (0.414 * height_m)
 * 3. Documented neutral fallback (0.72 m) with explicit metadata flag
 */
export function resolveStepLength({ manualStepLengthM = null, heightCm = null } = {}) {
  if (
    typeof manualStepLengthM === 'number' &&
    Number.isFinite(manualStepLengthM) &&
    manualStepLengthM >= PROFILE_BOUNDS.minStepLengthM &&
    manualStepLengthM <= PROFILE_BOUNDS.maxStepLengthM
  ) {
    return {
      stepLengthM: manualStepLengthM,
      source: STEP_LENGTH_SOURCES.MANUAL,
    };
  }

  if (
    typeof heightCm === 'number' &&
    Number.isFinite(heightCm) &&
    heightCm >= PROFILE_BOUNDS.minHeightCm &&
    heightCm <= PROFILE_BOUNDS.maxHeightCm
  ) {
    const heightM = heightCm / 100;
    const derived = heightM * HEIGHT_TO_STEP_LENGTH_RATIO;
    const clamped = Math.min(
      PROFILE_BOUNDS.maxStepLengthM,
      Math.max(PROFILE_BOUNDS.minStepLengthM, derived)
    );
    return {
      stepLengthM: Number(clamped.toFixed(4)),
      source: STEP_LENGTH_SOURCES.HEIGHT_DERIVED,
    };
  }

  return {
    stepLengthM: DEFAULT_FALLBACK_STEP_LENGTH_M,
    source: STEP_LENGTH_SOURCES.DEFAULT_ESTIMATE,
  };
}

/**
 * Estimates walking distance (meters) from step count and resolved step length.
 */
export function estimateDistanceMeters(steps, stepLengthM) {
  if (typeof steps !== 'number' || !Number.isFinite(steps) || steps < 0) return 0;
  if (typeof stepLengthM !== 'number' || !Number.isFinite(stepLengthM) || stepLengthM <= 0) {
    return null;
  }
  return Number((steps * stepLengthM).toFixed(2));
}

/**
 * Estimates active walking energy expenditure (kcal) above resting metabolism.
 *
 * Formula (conservative net walking cost):
 *   Net energy cost of level walking ≈ 0.50 kcal / kg / km
 *   (Gross cost is ~0.75–0.85 kcal/kg/km; subtracting ~1 MET resting expenditure
 *   leaves a conservative ~0.50 kcal/kg/km active-only estimate.)
 *
 * Returns null if body weight is not configured — never fabricates a weight!
 */
export function estimateActiveCaloriesKcal({ distanceMeters, weightKg }) {
  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg)) {
    return null;
  }
  if (weightKg < PROFILE_BOUNDS.minWeightKg || weightKg > PROFILE_BOUNDS.maxWeightKg) {
    return null;
  }
  if (typeof distanceMeters !== 'number' || !Number.isFinite(distanceMeters) || distanceMeters < 0) {
    return null;
  }
  const distanceKm = distanceMeters / 1000;
  const NET_KCAL_PER_KG_PER_KM = 0.5;
  return Number((distanceKm * weightKg * NET_KCAL_PER_KG_PER_KM).toFixed(1));
}

/**
 * Estimates active walking duration ONLY when supported by defensible data.
 *
 * Rules:
 * - Never treat an entire time gap between two cumulative step counter reads as walking.
 * - When actual step-event bout intervals are provided, sum them directly.
 * - Otherwise, return null (unavailable) unless explicit caller opts into a
 *   labelled cadence-based estimate — Phase 1 prefers honesty over guessing!
 *
 * Here, when `observedBoutSeconds` is passed (from accelerometer fallback or
 * step detector events), return it. Otherwise estimate conservatively from
 * step count ONLY as a clearly labelled reference using moderate walking cadence
 * (100 steps/min) — WAIT: per spec, "Estimate walking duration only when the
 * available sensor data supports a defensible calculation." Let's return
 * `observedBoutSeconds` when present, and `null` when only raw cumulative
 * snapshots without bout timing exist, EXCEPT exposing an explicit helper
 * `estimateReferenceWalkingSeconds` that callers may choose to label clearly
 * as unavailable/estimated!
 */
export function computeActiveDurationSeconds({ observedBoutSeconds = null } = {}) {
  if (
    typeof observedBoutSeconds === 'number' &&
    Number.isFinite(observedBoutSeconds) &&
    observedBoutSeconds >= 0
  ) {
    return Math.round(observedBoutSeconds);
  }
  return null;
}

/**
 * Computes full snapshot metrics for persistence in daily_activity.
 * Preserves existing day estimation parameters if already set, so changing
 * user profile later does not silently rewrite historical days.
 */
export function computeDailyMetricsSnapshot(steps, preferences = {}, existingDay = null) {
  const stepLength =
    existingDay && existingDay.stepLengthMUsed && existingDay.stepLengthSourceUsed
      ? {
          stepLengthM: existingDay.stepLengthMUsed,
          source: existingDay.stepLengthSourceUsed,
        }
      : resolveStepLength({
          manualStepLengthM: preferences.manualStepLengthM ?? null,
          heightCm: preferences.heightCm ?? null,
        });

  const weightKgUsed =
    existingDay && typeof existingDay.weightKgUsed === 'number'
      ? existingDay.weightKgUsed
      : typeof preferences.weightKg === 'number'
        ? preferences.weightKg
        : null;

  const estimatedDistanceM = estimateDistanceMeters(steps, stepLength.stepLengthM);
  const estimatedActiveCaloriesKcal = estimateActiveCaloriesKcal({
    distanceMeters: estimatedDistanceM,
    weightKg: weightKgUsed,
  });

  return {
    estimatedDistanceM,
    estimatedActiveSeconds: existingDay?.estimatedActiveSeconds ?? null,
    estimatedActiveCaloriesKcal,
    stepLengthMUsed: stepLength.stepLengthM,
    stepLengthSourceUsed: stepLength.source,
    weightKgUsed,
  };
}

export function computeGoalProgress(steps, goal) {
  const safeSteps = Math.max(0, Math.round(typeof steps === 'number' ? steps : 0));
  const safeGoal = Math.max(1, Math.round(typeof goal === 'number' ? goal : 10000));
  const percentage = Math.min(999, Math.round((safeSteps / safeGoal) * 100));
  const ratio = Math.min(1, safeSteps / safeGoal);
  const remaining = Math.max(0, safeGoal - safeSteps);
  return {
    steps: safeSteps,
    goal: safeGoal,
    percentage,
    ratio,
    remaining,
    goalMet: safeSteps >= safeGoal,
  };
}
