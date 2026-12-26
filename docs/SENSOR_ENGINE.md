# Sensor Engine

## Android Native Provider (`modules/pedometer-native/android`)

- **Primary source:** `Sensor.TYPE_STEP_COUNTER` (hardware cumulative counter since last device boot).
  - Never treats the cumulative reading as today's step count.
  - Supports FIFO hardware batching (`maxReportLatencyUs`, default 5 s when active).
  - Exposes sensor vendor, version, `fifoMaxEventCount`, power (`mA`), and resolution for diagnostics.
- **Secondary source:** `Sensor.TYPE_STEP_DETECTOR` (per-step event trigger).
  - Used *only* when `TYPE_STEP_COUNTER` is unavailable or explicitly selected.
  - Never registered simultaneously with `TYPE_STEP_COUNTER` as a counting source.
- **Duplicate listener prevention:** `StepSensorManager` synchronizes listener state under a lock; calling `startTracking` for the active source updates session metadata without registering a duplicate listener.
- **Foreground service:** `StepTrackingForegroundService` declares `android:foregroundServiceType="health"`, checks `ACTIVITY_RECOGNITION` before calling `startForeground()`, posts a silent low-priority notification, and acquires **zero wake locks**.
- **Boot marker:** `BootCompletedReceiver` increments a local `boot_generation` counter and records estimated boot wall time in `SharedPreferences` so the reconciler detects reboots reliably. It does **not** claim to silently restart tracking after force-stop.

## iOS Native Provider (`modules/pedometer-native/ios`)

- Uses `CMPedometer` from Apple Core Motion.
- Checks `isStepCountingAvailable()`, `isDistanceAvailable()`, `isCadenceAvailable()`, `isPaceAvailable()`, and `isFloorCountingAvailable()`.
- Uses `queryPedometerData(from:to:)` for foreground-return historical backfill (respecting Core Motion's ~7-day window and reporting `clamped: true` if older).
- Uses `startUpdates(from:)` for live updates with explicit `[rangeStartWallMs, rangeEndWallMs]` intervals.
- Checks `CMPedometer.authorizationStatus()` and triggers the system prompt via a minimal query only when undetermined.

## Baseline Accelerometer Fallback (`src/engine/sensors/accelerometerFallback.js`)

Active **only** when no hardware step counter or step detector is available.

| Parameter | Default | Engineering Rationale |
|---|---|---|
| `updateIntervalMs` | `20 ms` (50 Hz) | Resolves 1.5–2.5 Hz walking peaks cleanly without excessive battery drain of 100–200 Hz sampling. |
| `gravityAlpha` | `0.9` (dt-adjusted) | Low-pass EMA tracking gravity (~0.8 Hz cutoff at 50 Hz) while passing dynamic walking impulses. |
| `smoothingAlpha` | `0.35` | Light jitter suppression before peak comparison. |
| `peakThresholdMps2` | `1.45 m/s²` | Conservative amplitude floor rejecting mild pocket drift while capturing slow-to-brisk walking peaks. |
| `hysteresisRatio` | `0.5` | Signal must drop below 50% of threshold before re-arming, suppressing double crests. |
| `minStepIntervalMs` | `280 ms` | Caps detection at ~3.57 steps/s (~214 spm), filtering high-frequency vibration and double peaks. |
| `maxBoutIntervalMs` | `2000 ms` | Bounds rhythmic walking bouts. |
| `confirmationStepsRequired` | `3` | Requires 3 rhythmic peaks before committing steps, suppressing isolated desk taps and pocket bumps. |
| `maxPlausibleAccelMps2` | `80.0 m/s²` | Rejects implausible sensor spikes (~8g). |
| `maxSampleGapMs` | `5000 ms` | Resets filter state after long sensor suspension. |

**Known limitations:** Phase 1 baseline detector has not yet been empirically tuned against real-world walking datasets across placements. Vehicle vibrations or vigorous shaking may still trigger false positives; Phase 2 addresses bandpass filtering and motion classification.
