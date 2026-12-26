/**
 * Centralized constants for tracking providers, event classifications,
 * defaults, and baseline accelerometer algorithm parameters.
 */

export const PROVIDER_IDS = Object.freeze({
  ANDROID_STEP_COUNTER: 'android_step_counter',
  ANDROID_STEP_DETECTOR: 'android_step_detector',
  IOS_CM_PEDOMETER: 'ios_cm_pedometer',
  ACCELEROMETER_FALLBACK: 'accelerometer_fallback',
  MOCK_TEST: 'mock_test_provider',
  NONE: 'none',
});

export const PROVIDER_LABELS = Object.freeze({
  [PROVIDER_IDS.ANDROID_STEP_COUNTER]: 'Android Hardware Step Counter',
  [PROVIDER_IDS.ANDROID_STEP_DETECTOR]: 'Android Hardware Step Detector',
  [PROVIDER_IDS.IOS_CM_PEDOMETER]: 'Apple Core Motion (CMPedometer)',
  [PROVIDER_IDS.ACCELEROMETER_FALLBACK]: 'Accelerometer Fallback (Baseline)',
  [PROVIDER_IDS.MOCK_TEST]: 'Test Mock Provider',
  [PROVIDER_IDS.NONE]: 'No active provider',
});

export const SOURCE_CLASSIFICATIONS = Object.freeze({
  HARDWARE_CUMULATIVE: 'hardware_cumulative',
  HARDWARE_EVENT: 'hardware_event',
  OS_PEDOMETER_CUMULATIVE: 'os_pedometer_cumulative',
  OS_PEDOMETER_HISTORICAL: 'os_pedometer_historical',
  SOFTWARE_ACCELEROMETER: 'software_accelerometer',
  SYNTHETIC_TEST: 'synthetic_test',
});

export const EVENT_STATUSES = Object.freeze({
  RAW: 'raw',
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  DUPLICATE: 'duplicate',
  RECONCILED: 'reconciled',
  RESET_MARKER: 'reset_marker',
});

export const DATA_QUALITY = Object.freeze({
  HARDWARE_MEASURED: 'hardware_measured',
  OS_HISTORICAL: 'os_historical',
  ESTIMATED_FALLBACK: 'estimated_fallback',
  PARTIAL_ATTRIBUTION: 'partial_attribution',
  UNOBSERVED_GAP: 'unobserved_gap',
});

export const TRACKING_STATUS = Object.freeze({
  IDLE: 'idle',
  INITIALIZING: 'initializing',
  TRACKING: 'tracking',
  FALLBACK_TRACKING: 'fallback_tracking',
  PERMISSION_DENIED: 'permission_denied',
  SENSOR_UNAVAILABLE: 'sensor_unavailable',
  PAUSED: 'paused',
  ERROR: 'error',
});

export const DEFAULT_DAILY_STEP_GOAL = 10000;
export const MIN_DAILY_STEP_GOAL = 500;
export const MAX_DAILY_STEP_GOAL = 100000;

/**
 * Maximum plausible step count in a single unobserved cumulative delta sanity guard.
 * Above ~250,000 steps without an intermediate reading (would require >24h non-stop running),
 * flag the observation as anomalous instead of blindly adding it.
 */
export const MAX_PLAUSIBLE_SINGLE_DELTA = 250000;

/**
 * Maximum plausible sustained step rate (steps per second) for delta plausibility
 * when monotonic elapsed time is known (e.g., world-class sprint cadence is ~5 steps/s).
 * Only applied when elapsed time >= 10 seconds to avoid rejecting valid sensor batches.
 */
export const MAX_PLAUSIBLE_STEPS_PER_SEC = 5.5;

/**
 * Maximum gap (ms) between consecutive cumulative readings for attributing the
 * delta to the current hour bucket reliably. Beyond 1 hour, we preserve the
 * daily total when within the same local day, or record partial attribution if
 * crossing day boundaries without historical intervals.
 */
export const MAX_RELIABLE_HOUR_ATTRIBUTION_GAP_MS = 60 * 60 * 1000;

/**
 * Baseline accelerometer fallback algorithm parameters.
 * Rationale documented in docs/SENSOR_ENGINE.md.
 */
export const ACCELEROMETER_CONFIG = Object.freeze({
  // 50 Hz (20 ms interval): balances peak resolution (~1.5–2.5 Hz walking) and battery cost.
  updateIntervalMs: 20,
  // Low-pass filter smoothing factor for gravity estimation (EMA alpha).
  // At 50 Hz, alpha = 0.9 gives a cutoff ~0.8 Hz, tracking gravity while letting walking peaks pass.
  gravityAlpha: 0.9,
  // Short smoothing window over linear acceleration magnitude to suppress high-frequency jitter.
  smoothingAlpha: 0.35,
  // Minimum peak amplitude (m/s^2) after gravity removal to count as a step candidate.
  // Conservative default; walking typically produces 1.5–4.5 m/s^2 vertical/total peaks.
  peakThresholdMps2: 1.45,
  // Hysteresis release ratio: signal must fall below threshold * ratio before arming next peak.
  hysteresisRatio: 0.5,
  // Refractory period (ms): minimum plausible interval between consecutive steps.
  // 280 ms caps detection at ~3.57 steps/sec (~214 spm), filtering double peaks and jitter.
  minStepIntervalMs: 280,
  // Maximum plausible interval (ms) within a continuous walking bout for rhythm gating.
  maxBoutIntervalMs: 2000,
  // Movement gating: require N consecutive valid rhythmic peaks before committing steps.
  // Prevents isolated bumps, pocket adjustments, or picking up the phone from counting.
  confirmationStepsRequired: 3,
  // Reject non-finite or physically implausible raw magnitudes (> ~8g).
  maxPlausibleAccelMps2: 80.0,
  // Reject timestamps jumping backwards or huge gaps (> 5s resets filter state).
  maxSampleGapMs: 5000,
  // Android/iOS expo-sensors returns acceleration in units of g (~1.0 at rest).
  standardGravityMps2: 9.80665,
});

export const DIAGNOSTICS_LIMITS = Object.freeze({
  maxInMemoryEvents: 200,
  maxPersistedEvents: 500,
  // ~40 seconds at 50 Hz; collected in memory ONLY when recording is explicitly enabled.
  maxRecordedAccelSamples: 2000,
  maxRejectedCandidateEvents: 50,
  maxLifecycleTransitions: 50,
});
