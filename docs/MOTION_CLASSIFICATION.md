# Phase 2.3 — Motion Features, Classification & False-Step Rejection

> **Status:** Experimental Python research modules only (`research/features/`, `research/classification/`, `research/validation/`, `research/algorithms/*_v2.py`).
> Production tracking on Android (`TYPE_STEP_COUNTER`) and iOS (`CMPedometer`) is **unchanged**.
> **Synthetic benchmarks are NOT evidence of real-world accuracy.**

## 1. Motion Feature Extraction (`research/features/motion_features.py`)

Computes streaming-compatible, bounded-window features across 5 groups:

| Group | Features | Units | Notes |
|---|---|---|---|
| **Time domain** | mean, variance, RMS, peak-to-peak, Gaussian-scaled MAD, skewness, excess kurtosis, ZCR, ZCR Hz, SMA | `m/s²` (ZCR unitless/Hz) | Zero-cost linear pass over ring buffer |
| **Jerk** | jerk RMS, excess kurtosis, peak-to-peak, ratio to accel RMS | `m/s³` | Highlights sharp desk taps / wrist snaps |
| **Frequency & periodicity** | dominant Hz, spectral entropy, walking-band energy ratio (`0.60–3.15 Hz`), HF energy ratio, spectral concentration, harmonic ratio, normalized autocorr peak & Hz | Hz / ratio `[0,1]` | Hanning FFT + FFT-accelerated autocorrelation |
| **Multi-axis** | sorted axis variance ratios, covariance eigenvalue ratios, pairwise correlations, gravity-aligned horizontal/vertical energy ratio | unitless ratio | 3×3 covariance eigendecomposition (microseconds) |
| **Sensor fusion** | gyro RMS/std/max, gyro-to-accel energy ratio, accel-gyro Pearson correlation, max lagged cross-correlation (±200 ms) | `rad/s` / ratio | Explicitly returns `None` when gyro is missing |

## 2. Interpretable Motion Classifier (`research/classification/motion_classifier.py`)

Soft confidence-scored state classifier returning `ClassificationResult(label, walking_confidence, shake_suspicion, rotation_confidence, scores, reasons, gyro_available)`:

- `stationary`
- `possible_walking`
- `confirmed_walking`
- `non_walking_repetitive`
- `phone_rotation`
- `isolated_motion`
- `ambiguous_motion`

Includes abstract `MotionClassifier` ABC for plugging in classical ML classifiers **only after sufficient real-world labelled recordings exist**.

## 3. Algorithms D2 & E2

- **D2 — `EnhancedFusionDetector` (`sensor_fusion_v2.py`):** Preserves D intact; combines adaptive MAD peak detection with `InterpretableMotionClassifier` confidence gating. Adapts feature sampling rate to `metadata["requestedSamplingHz"]`. Gracefully operates without a gyroscope (explicitly marks `gyro_unavailable_accel_only`).
- **E2 — `ImprovedHybridDspEngine` (`hybrid_dsp_v2.py`):** Preserves E intact; expands periodicity buffer to `3.2 s` (adaptive slice `2.0 s` when cadence ≥ 95 spm), uses fast-start provisional confirmation (2 peaks when confident, 3 when ambiguous), hysteresis between walking/non-walking states, and strict duplicate-safe step emission.

## 4. Hardware Step Counter Validation Contract (`research/validation/hardware_validator.py`)

Read-only diagnostic interface evaluating batched hardware counter deltas against independent software estimates, motion labels, and shake suspicion flags (`consistent`, `consistent_stationary`, `hardware_shake_suspected`, `possible_delayed_batch`, `divergent_hw_higher`, `divergent_sw_higher`, `insufficient_sensor_evidence`, `invalid_negative_delta`). Never subtracts hardware steps and never adds hardware + software counts.
