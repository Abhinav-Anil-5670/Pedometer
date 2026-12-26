import {
  STEP_LENGTH_SOURCES,
  computeActiveDurationSeconds,
  computeDailyMetricsSnapshot,
  computeGoalProgress,
  estimateActiveCaloriesKcal,
  estimateDistanceMeters,
  resolveStepLength,
} from '@/engine/metrics/activityMetrics';

describe('Activity Metric Estimation', () => {
  test('resolves step length precedence: manual > height > default', () => {
    expect(resolveStepLength({ manualStepLengthM: 0.78, heightCm: 170 })).toEqual({
      stepLengthM: 0.78,
      source: STEP_LENGTH_SOURCES.MANUAL,
    });

    const fromHeight = resolveStepLength({ heightCm: 175 });
    expect(fromHeight.source).toBe(STEP_LENGTH_SOURCES.HEIGHT_DERIVED);
    expect(fromHeight.stepLengthM).toBeCloseTo(1.75 * 0.414, 3);

    const fallback = resolveStepLength({});
    expect(fallback.source).toBe(STEP_LENGTH_SOURCES.DEFAULT_ESTIMATE);
    expect(fallback.stepLengthM).toBe(0.72);
  });

  test('calculates distance and conservative active calories only when weight exists', () => {
    const distance = estimateDistanceMeters(10000, 0.75);
    expect(distance).toBe(7500);

    expect(estimateActiveCaloriesKcal({ distanceMeters: 7500, weightKg: null })).toBeNull();
    expect(estimateActiveCaloriesKcal({ distanceMeters: 7500, weightKg: 70 })).toBeCloseTo(
      7.5 * 70 * 0.5,
      1
    );
  });

  test('returns null active duration when no defensible bout timing exists', () => {
    expect(computeActiveDurationSeconds({})).toBeNull();
    expect(computeActiveDurationSeconds({ observedBoutSeconds: 124.6 })).toBe(125);
  });

  test('preserves historical day snapshot metadata when user profile changes later', () => {
    const daySnapshot = computeDailyMetricsSnapshot(
      5000,
      { heightCm: 170, weightKg: 65 },
      null
    );
    const updatedAfterProfileChange = computeDailyMetricsSnapshot(
      6000,
      { manualStepLengthM: 0.9, weightKg: 95 },
      daySnapshot
    );

    expect(updatedAfterProfileChange.stepLengthMUsed).toBe(daySnapshot.stepLengthMUsed);
    expect(updatedAfterProfileChange.stepLengthSourceUsed).toBe(daySnapshot.stepLengthSourceUsed);
    expect(updatedAfterProfileChange.weightKgUsed).toBe(65);
  });

  test('computes goal progress cleanly including goal completion and zero steps', () => {
    expect(computeGoalProgress(0, 10000)).toEqual({
      steps: 0,
      goal: 10000,
      percentage: 0,
      ratio: 0,
      remaining: 10000,
      goalMet: false,
    });
    expect(computeGoalProgress(12500, 10000)).toEqual({
      steps: 12500,
      goal: 10000,
      percentage: 125,
      ratio: 1,
      remaining: 0,
      goalMet: true,
    });
  });
});
