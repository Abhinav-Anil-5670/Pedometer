# Phase 2.2 — Advanced DSP Step Detection Algorithms

> **Status:** Experimental Python research implementations only (`research/algorithms/`).
> Production tracking on Android (`TYPE_STEP_COUNTER`) and iOS (`CMPedometer`) is **unchanged**.
> **Synthetic benchmarks are for engineering verification only — they do NOT establish real-world accuracy.**

## Beginner-Friendly Overview

Think of an accelerometer as a tiny spring inside your phone measuring acceleration in 3 directions (`X`, `Y`, `Z`). Even sitting still on a table, gravity pulls downward at `~9.81 m/s²`. Every step you take creates a small wave on top of gravity.

- **Simple baseline (Phase 1):** Watches the wave magnitude and counts a bump if it passes a fixed line (`1.45 m/s²`). Simple and fast, but misses gentle slow steps and can be fooled by bumps or shaking.
- **Phase 2.2 explores 5 smarter DSP ideas:**
  - **A — Adaptive Peak:** Moves the threshold up and down automatically based on how noisy the signal currently is.
  - **B — Band-Pass DSP:** Uses a frequency filter to keep only walking-speed waves (`0.60–3.10 Hz`, ~36–186 steps/min) and ignore slow drift and fast jitter.
  - **C — Periodicity:** Checks whether the motion repeats at a steady rhythm (like walking) rather than random bumps.
  - **D — Accel + Gyro Fusion:** Pairs straight-line acceleration with rotational speed to reject pure phone spinning and violent shaking.
  - **E — Hybrid Engine:** Combines the best parts of A–D into a clear state machine (`stationary → possible_walking → confirmed_walking` or `ambiguous_motion`) with provisional short-bout confirmation and duplicate-free step emission.

---

## Technical Reference

### Shared Streaming Primitives (`research/algorithms/common.py`)
- Orientation-independent magnitude: $m(t) = \sqrt{x(t)^2 + y(t)^2 + z(t)^2}$
- Timestamp-aware gravity EMA: $\alpha_{\text{eff}} = \alpha^{\text{clamp}(\Delta t / \Delta t_{\text{nom}}, 0.25, 4.0)}$
- Robust noise scale (Gaussian-consistent MAD): $\hat{\sigma}_{\text{MAD}} = 1.4826 \cdot \text{median}(|x_i - \text{median}(x)|)$
- Bounded-memory `FloatRingBuffer(capacity)` — `O(capacity)` space, zero unbounded growth.

### Algorithm A — `AdaptivePeakDetector` (`adaptive_peak.py`)
- **Pipeline:** magnitude → gravity EMA → smoothing EMA → rolling MAD threshold $\text{clamp}(\text{med} + k \cdot \hat{\sigma}_{\text{MAD}}, \text{min}, \text{max})$ → prominence & peak-to-valley checks → hysteresis re-arm → adaptive refractory $\text{clamp}(0.55 \cdot \text{med}(\Delta t_{\text{step}}), 280, 520)\text{ ms}$ → provisional bout confirmation.
- **Streaming:** Yes (causal, O(W) memory, ~3.8 KB state at 50 Hz / 2 s window).
- **Strengths:** Adapts to soft/low-amplitude walking and changing amplitude without a hard fixed threshold.
- **Weaknesses:** Cannot distinguish rhythmic walking-frequency hand shaking from walking.

### Algorithm B — `BandpassDspDetector` (`bandpass_dsp.py`)
- **Modes:**
  - `mode="causal"` (streaming): 2nd-order Butterworth band-pass (`0.60–3.10 Hz`), second-order-sections (`sosfilt`) with bounded `zi` state, re-initialized after timestamp gaps `> 4 s`.
  - `mode="zero_phase"` (offline research ONLY, `streaming_compatible=False`): resamples uniformly per contiguous segment and runs `sosfiltfilt` to remove phase delay for research comparison.
- **Streaming:** Causal mode yes (~3.8 KB); zero-phase mode no (uses future samples).
- **Strengths:** Attenuates slow drift and high-frequency shaking cleanly before peak detection.
- **Weaknesses:** Causal IIR adds slight phase delay; ringing occurs near sudden large spikes.

### Algorithm C — `PeriodicityWalkingDetector` (`periodicity.py`)
- **Math:** Normalized autocorrelation $R(\tau)/R(0)$ across walking lags (`0.65–3.20 Hz`) + Hanning-windowed FFT in-band energy ratio + frequency stability across hops + RMS energy → composite rhythm confidence in `[0, 1]`.
- **Streaming:** Yes (windowed, ~5.2 KB state), but higher detection latency (~1.25–2.5 s window warm-up).
- **Strengths:** Rejects isolated spikes and non-periodic handling noise effectively.
- **Weaknesses:** High periodicity alone cannot reject rhythmic walking-frequency shaking; slower response on short bouts.

### Algorithm D — `AccelGyroFusionDetector` (`sensor_fusion.py`)
- **Features:** Linear accel RMS, zero-crossing frequency proxy, and (when gyroscope exists) gyro RMS, gyro-to-accel energy ratio. Flags `pure_rotation`, `high_freq_shake`, `extreme_shake`, and `rotation_dominant`.
- **Graceful fallback:** Runs cleanly in accelerometer-only mode when `gyroscope` is `None`.
- **Streaming:** Yes (~5.3 KB state).
- **Weaknesses:** Walking-frequency hand shaking with moderate angular rate overlaps real walking; requires real-world device data to calibrate fusion thresholds.

### Algorithm E — `HybridAdaptiveDspEngine` (`hybrid_dsp.py`)
- **10-stage pipeline:** Validation → dynamic gravity EMA → orientation-independent features + optional gyro → causal Butterworth SOS band-pass → rolling MAD threshold → candidate peak/prominence/adaptive refractory → dynamic cadence → walking confidence score → veto/accept/provisional buffer → duplicate-safe emission (`peak_ts <= last_emitted_ts_ms` blocked).
- **States:** `stationary`, `possible_walking`, `confirmed_walking`, `ambiguous_motion`.
- **Streaming:** Yes (causal, ~15 KB bounded state at 50 Hz).
- **Diagnostic transparency:** Records per-candidate reason codes (`accepted_confirmed`, `accepted_retrospective`, `below_adaptive_refractory`, `low_prominence`, `high_freq_shake`, `pure_rotation`, `extreme_shake`, `rotation_dominant`, `bout_expired`, `gap_reset`, `duplicate_blocked`).

---

## Reproducible Commands

```sh
# Generate Phase 2.1 + Phase 2.2 synthetic dev/val splits
research/.venv/bin/python research/scripts/generate_synthetic.py

# Run full multi-algorithm benchmark, optimizer demo, and generate plots
research/.venv/bin/python research/scripts/benchmark_algorithms.py

# Run all Python tests
research/.venv/bin/pytest research/tests -v
```

## Real-World Recordings Required Before Production Integration

1. Stationary on table / desk (30–60 s, `GT = 0`)
2. High-frequency phone shaking & walking-frequency rhythmic shaking (`GT = 0`)
3. Pure phone rotation / sitting phone interaction / picking up phone (`GT = 0`)
4. Slow, normal, and brisk walking (100 steps each) in **hand**, **front pocket**, **back pocket**, **jacket pocket**, and **bag**
5. Short bouts (1–2 steps vs 5–10 steps) and stair ascent/descent
6. Exported at 50 Hz from **Settings → Algorithm Lab** on the Realme RMX3312 (and additional OEMs/iOS when available)

Only after benchmarking against **real held-out device recordings** should any algorithm be ported to Kotlin/Swift or considered for production fallback replacement.
