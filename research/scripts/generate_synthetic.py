"""Generates deterministic synthetic research dataset ZIP bundles.

Preserves all 11 Phase 2.1 baseline fixtures in `datasets/processed/synthetic/`
and adds expanded Phase 2.2 `dev` and `val` splits (distinct seeds and parameters)
covering 16 challenging scenarios for unbiased benchmarking & parameter evaluation.

IMPORTANT:
All generated datasets are strictly SYNTHETIC (`synthetic: true`) and intended
exclusively for engineering verification. They MUST NOT be presented as real-world
accuracy evidence.
"""

from __future__ import annotations

import json
import math
import zipfile
from pathlib import Path
from typing import Any

import numpy as np

SCHEMA_VERSION = "pedometer.research.v1"
GRAVITY = 9.80665
PROCESSED_ROOT = Path(__file__).resolve().parent.parent / "datasets" / "processed"
OUT_DIR = PROCESSED_ROOT / "synthetic"
DEV_DIR = PROCESSED_ROOT / "synthetic_dev"
VAL_DIR = PROCESSED_ROOT / "synthetic_val"


def _build_walk_signal(
    duration_s: float,
    hz: float,
    step_times_s: list[float],
    peak_mps2: float | list[float],
    noise_std: float,
    rng: np.random.Generator,
    variable_jitter: float = 0.0,
    drop_ranges_s: list[tuple[float, float]] | None = None,
    jump_at_s: float | None = None,
    jump_delta_ms: float = 0.0,
    rotate_orientation: bool = False,
    add_harmonic: bool = False,
    gyro_scale: float = 0.25,
    extra_accel_fn=None,
    extra_gyro_fn=None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    dt_s = 1.0 / hz
    ts = np.arange(0.0, duration_s, dt_s)
    if variable_jitter > 0:
        jitter = rng.uniform(-variable_jitter * dt_s, variable_jitter * dt_s, size=ts.shape)
        ts = np.maximum(0.0, ts + jitter)
        ts.sort()
        for i in range(1, len(ts)):
            if ts[i] <= ts[i - 1]:
                ts[i] = ts[i - 1] + 0.002

    if drop_ranges_s:
        keep = np.ones(len(ts), dtype=bool)
        for start, end in drop_ranges_s:
            keep &= ~((ts >= start) & (ts <= end))
        ts = ts[keep]

    t_ms = ts * 1000.0
    if jump_at_s is not None:
        t_ms = np.where(ts >= jump_at_s, t_ms + jump_delta_ms, t_ms)

    dyn = np.zeros_like(ts)
    for idx, st in enumerate(step_times_s):
        amp = peak_mps2[idx] if isinstance(peak_mps2, list) else peak_mps2
        dyn += amp * np.exp(-0.5 * ((ts - st) / 0.055) ** 2)
        if add_harmonic:
            # Realistic subtle heel-strike double-bump harmonic
            dyn += (0.28 * amp) * np.exp(-0.5 * ((ts - (st + 0.14)) / 0.032) ** 2)

    if rotate_orientation:
        # Smooth orientation change across axes while preserving gravity norm
        theta = 0.9 * np.sin(2.0 * math.pi * ts / max(duration_s, 1.0))
        phi = 0.6 * np.cos(2.0 * math.pi * ts / max(duration_s * 1.3, 1.0))
        gx_u = np.sin(theta) * np.cos(phi)
        gy_u = np.cos(theta) * np.cos(phi)
        gz_u = np.sin(phi)
    else:
        gx_u = np.zeros_like(ts)
        gy_u = np.ones_like(ts)
        gz_u = np.zeros_like(ts)

    total_acc = GRAVITY + dyn
    x = gx_u * total_acc + rng.normal(0.0, noise_std * 0.6, size=ts.shape)
    y = gy_u * total_acc + rng.normal(0.0, noise_std, size=ts.shape)
    z = gz_u * total_acc + rng.normal(0.0, noise_std * 0.6, size=ts.shape)
    gyro_mag = np.abs(dyn) * gyro_scale + np.abs(rng.normal(0.0, 0.03, size=ts.shape))

    if extra_accel_fn is not None:
        ex, ey, ez = extra_accel_fn(ts, rng)
        x = x + ex
        y = y + ey
        z = z + ez
    if extra_gyro_fn is not None:
        gyro_mag = gyro_mag + extra_gyro_fn(ts, rng)

    return t_ms, x, y, z, gyro_mag


def _write_bundle(
    target_dir: Path,
    name: str,
    activity: str,
    t_ms: np.ndarray,
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
    gyro_mag: np.ndarray,
    gt_steps: int,
    gt_timestamps_ms: list[float],
    requested_hz: float = 50.0,
    notes: str = "",
) -> Path:
    target_dir.mkdir(parents=True, exist_ok=True)
    zip_path = target_dir / f"{name}.zip"
    mag = np.sqrt(x * x + y * y + z * z)
    start_wall = 1766640000000

    accel_lines = [
        "relative_ms,sensor_timestamp_ns,elapsed_realtime_ms,wall_clock_ms,x_mps2,y_mps2,z_mps2,magnitude_mps2,accuracy"
    ]
    gyro_lines = [
        "relative_ms,sensor_timestamp_ns,elapsed_realtime_ms,wall_clock_ms,x_rads,y_rads,z_rads,magnitude_rads,accuracy"
    ]
    for i in range(len(t_ms)):
        rm = float(t_ms[i])
        ns = int(round(rm * 1e6))
        em = int(round(rm))
        wm = int(start_wall + round(rm))
        accel_lines.append(
            f"{rm:.3f},{ns},{em},{wm},{x[i]:.5f},{y[i]:.5f},{z[i]:.5f},{mag[i]:.5f},3"
        )
        gx = gyro_mag[i] * 0.6
        gy = gyro_mag[i] * 0.5
        gz = gyro_mag[i] * 0.6245
        gm = math.sqrt(gx * gx + gy * gy + gz * gz)
        gyro_lines.append(
            f"{rm:.3f},{ns},{em},{wm},{gx:.5f},{gy:.5f},{gz:.5f},{gm:.5f},3"
        )

    counter_lines = [
        "relative_ms,sensor_timestamp_ns,elapsed_realtime_ms,wall_clock_ms,cumulative_steps,session_delta_steps,accuracy"
    ]
    detector_lines = [
        "relative_ms,sensor_timestamp_ns,elapsed_realtime_ms,wall_clock_ms,step_value,accuracy"
    ]
    base_counter = 10000
    if len(t_ms) > 0:
        counter_lines.append(f"0.000,0,0,{start_wall},{base_counter},0,3")
    for idx, gt_t in enumerate(gt_timestamps_ms, start=1):
        ns = int(round(gt_t * 1e6))
        em = int(round(gt_t))
        wm = int(start_wall + round(gt_t))
        counter_lines.append(f"{gt_t:.3f},{ns},{em},{wm},{base_counter + idx},{idx},3")
        detector_lines.append(f"{gt_t:.3f},{ns},{em},{wm},1.0,3")

    sw_lines = ["relative_ms,sensor_timestamp_ms,wall_clock_ms,step_index,algorithm_id"]
    duration_ms = float(t_ms[-1] - t_ms[0]) if len(t_ms) >= 2 else 0.0

    metadata: dict[str, Any] = {
        "datasetSchema": SCHEMA_VERSION,
        "recordingId": f"synthetic_{name}",
        "status": "completed",
        "recorderMode": "synthetic_generator",
        "requestedSamplingHz": requested_hz,
        "requestedPeriodUs": int(round(1_000_000 / requested_hz)),
        "startWallMs": start_wall,
        "durationMs": round(duration_ms, 2),
        "accelSampleCount": int(len(t_ms)),
        "gyroSampleCount": int(len(t_ms)),
        "droppedSampleCount": 0,
        "gapCount": 0,
        "hardwareStepDelta": None,  # Do NOT fabricate hardware counter measurements for new splits
        "clockOrigin": "synthetic_monotonic_ms",
        "units": {
            "accelerometer": "m/s^2",
            "gyroscope": "rad/s",
            "relativeTimestamp": "ms",
            "sensorTimestamp": "ns",
            "elapsedRealtime": "ms",
            "wallClock": "unix_ms",
        },
        "synthetic": True,
        "disclaimer": "SYNTHETIC FIXTURE FOR ENGINEERING VERIFICATION ONLY — NOT REAL-WORLD ACCURACY EVIDENCE.",
    }
    ground_truth = {
        "schema": SCHEMA_VERSION,
        "activity": activity,
        "placement": "synthetic",
        "manualStepCount": int(gt_steps),
        "hasTimestampedAnnotations": len(gt_timestamps_ms) > 0,
        "stepTimestampsRelativeMs": [round(float(t), 3) for t in gt_timestamps_ms],
        "notes": notes or f"Synthetic scenario: {name}",
    }

    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("metadata.json", json.dumps(metadata, indent=2))
        zf.writestr("ground_truth.json", json.dumps(ground_truth, indent=2))
        zf.writestr("accelerometer.csv", "\n".join(accel_lines))
        zf.writestr("gyroscope.csv", "\n".join(gyro_lines))
        zf.writestr("hardware_step_counter.csv", "\n".join(counter_lines))
        zf.writestr("hardware_step_detector.csv", "\n".join(detector_lines))
        zf.writestr("software_step_events.csv", "\n".join(sw_lines))
    return zip_path


def generate_all() -> list[Path]:
    """Original 11 Phase 2.1 synthetic bundles (preserved for backwards compatibility)."""
    rng = np.random.default_rng(20261225)
    outputs: list[Path] = []

    t, x, y, z, g = _build_walk_signal(15.0, 50.0, [], 0.0, 0.08, rng)
    outputs.append(_write_bundle(OUT_DIR, "stationary_noise", "stationary", t, x, y, z, g, 0, []))

    reg_steps = [1.0 + i * 0.54 for i in range(20)]
    t, x, y, z, g = _build_walk_signal(14.0, 50.0, reg_steps, 3.6, 0.12, rng)
    outputs.append(_write_bundle(OUT_DIR, "regular_walking", "normal_walking", t, x, y, z, g, len(reg_steps), [s * 1000 for s in reg_steps]))

    slow_steps = [1.0 + i * 0.80 for i in range(12)]
    t, x, y, z, g = _build_walk_signal(12.0, 50.0, slow_steps, 2.7, 0.10, rng)
    outputs.append(_write_bundle(OUT_DIR, "slow_walking", "slow_walking", t, x, y, z, g, len(slow_steps), [s * 1000 for s in slow_steps]))

    brisk_steps = [0.8 + i * 0.42 for i in range(24)]
    t, x, y, z, g = _build_walk_signal(12.0, 50.0, brisk_steps, 4.6, 0.15, rng)
    outputs.append(_write_bundle(OUT_DIR, "brisk_walking", "brisk_walking", t, x, y, z, g, len(brisk_steps), [s * 1000 for s in brisk_steps]))

    irreg_steps = [1.0, 1.55, 2.15, 2.65, 3.35, 3.90, 4.80, 5.30, 5.95, 6.45, 7.20, 7.75]
    t, x, y, z, g = _build_walk_signal(10.0, 50.0, irreg_steps, 3.4, 0.12, rng)
    outputs.append(_write_bundle(OUT_DIR, "irregular_cadence", "other", t, x, y, z, g, len(irreg_steps), [s * 1000 for s in irreg_steps]))

    short_steps = [1.0, 1.55, 5.0, 5.55, 9.0, 9.52, 10.04, 10.56, 11.08, 11.60]
    t, x, y, z, g = _build_walk_signal(14.0, 50.0, short_steps, 3.5, 0.10, rng)
    outputs.append(_write_bundle(OUT_DIR, "short_walking_bouts", "short_walking_bouts", t, x, y, z, g, len(short_steps), [s * 1000 for s in short_steps]))

    ts = np.arange(0.0, 10.0, 0.02)
    t = ts * 1000.0
    shake = 4.2 * np.sin(2.0 * math.pi * 4.5 * ts)
    x = shake + rng.normal(0.0, 0.2, size=ts.shape)
    y = GRAVITY + 0.5 * shake + rng.normal(0.0, 0.2, size=ts.shape)
    z = rng.normal(0.0, 0.3, size=ts.shape)
    g = np.abs(shake) * 0.8 + 0.2
    outputs.append(_write_bundle(OUT_DIR, "phone_shaking", "phone_shaking", t, x, y, z, g, 0, []))

    spike_steps = [2.0, 7.0]
    t, x, y, z, g = _build_walk_signal(10.0, 50.0, spike_steps, 6.5, 0.08, rng)
    outputs.append(_write_bundle(OUT_DIR, "sudden_motion_spikes", "other", t, x, y, z, g, 0, []))

    miss_steps = [1.0 + i * 0.55 for i in range(18)]
    t, x, y, z, g = _build_walk_signal(12.0, 50.0, miss_steps, 3.6, 0.12, rng, drop_ranges_s=[(4.0, 5.2)])
    outputs.append(_write_bundle(OUT_DIR, "missing_samples", "normal_walking", t, x, y, z, g, len(miss_steps), [s * 1000 for s in miss_steps]))

    var_steps = [1.0 + i * 0.54 for i in range(18)]
    t, x, y, z, g = _build_walk_signal(12.0, 50.0, var_steps, 3.6, 0.12, rng, variable_jitter=0.45)
    outputs.append(_write_bundle(OUT_DIR, "variable_sampling_rate", "normal_walking", t, x, y, z, g, len(var_steps), [s * 1000 for s in var_steps]))

    disc_steps = [1.0 + i * 0.55 for i in range(14)]
    t, x, y, z, g = _build_walk_signal(10.0, 50.0, disc_steps, 3.6, 0.12, rng, jump_at_s=5.0, jump_delta_ms=8000.0)
    adj_gt = [s * 1000 + (8000.0 if s >= 5.0 else 0.0) for s in disc_steps]
    outputs.append(_write_bundle(OUT_DIR, "timestamp_discontinuities", "normal_walking", t, x, y, z, g, len(disc_steps), adj_gt))

    return outputs


def generate_split(target_dir: Path, seed: int, amp_scale: float = 1.0, rate_shift: float = 1.0) -> list[Path]:
    """Generates all 16 expanded Phase 2.2 synthetic scenarios for dev or val split."""
    rng = np.random.default_rng(seed)
    outputs: list[Path] = []
    hz = 50.0

    # 1. Very slow walking (~58 spm)
    vs_steps = [1.0 + i * (1.03 * rate_shift) for i in range(14)]
    t, x, y, z, g = _build_walk_signal(18.0, hz, vs_steps, 2.1 * amp_scale, 0.10, rng, add_harmonic=True)
    outputs.append(_write_bundle(target_dir, "very_slow_walking", "slow_walking", t, x, y, z, g, len(vs_steps), [s * 1000 for s in vs_steps]))

    # 2. Low-amplitude walking (soft shoes / carpet)
    la_steps = [1.0 + i * (0.58 * rate_shift) for i in range(18)]
    t, x, y, z, g = _build_walk_signal(14.0, hz, la_steps, 1.55 * amp_scale, 0.09, rng)
    outputs.append(_write_bundle(target_dir, "low_amplitude_walking", "slow_walking", t, x, y, z, g, len(la_steps), [s * 1000 for s in la_steps]))

    # 3. Changing cadence (slow -> normal -> brisk)
    cc_steps = []
    cur = 0.9
    for period in [0.85, 0.82, 0.78, 0.72, 0.64, 0.58, 0.54, 0.50, 0.46, 0.43, 0.41, 0.40, 0.42, 0.45, 0.50, 0.56]:
        cc_steps.append(cur)
        cur += period * rate_shift
    t, x, y, z, g = _build_walk_signal(cur + 1.5, hz, cc_steps, 3.3 * amp_scale, 0.13, rng, add_harmonic=True)
    outputs.append(_write_bundle(target_dir, "changing_cadence", "other", t, x, y, z, g, len(cc_steps), [s * 1000 for s in cc_steps]))

    # 4. Stop-start walking (two 8-step bouts with 3.5 s pause)
    ss_steps = [1.0 + i * 0.55 for i in range(8)] + [8.5 + i * 0.55 for i in range(8)]
    t, x, y, z, g = _build_walk_signal(15.0, hz, ss_steps, 3.5 * amp_scale, 0.12, rng)
    outputs.append(_write_bundle(target_dir, "stop_start_walking", "short_walking_bouts", t, x, y, z, g, len(ss_steps), [s * 1000 for s in ss_steps]))

    # 5. One-step and two-step walking bouts
    ot_steps = [1.5, 5.5, 6.08, 10.0, 10.58, 11.16, 11.74]
    t, x, y, z, g = _build_walk_signal(14.0, hz, ot_steps, 3.4 * amp_scale, 0.10, rng)
    outputs.append(_write_bundle(target_dir, "one_and_two_step_bouts", "short_walking_bouts", t, x, y, z, g, len(ot_steps), [s * 1000 for s in ot_steps]))

    # 6. Irregular walking
    ir_steps = [1.0, 1.56, 2.30, 2.75, 3.45, 4.00, 4.88, 5.38, 6.02, 6.50, 7.26, 7.80, 8.65, 9.20]
    t, x, y, z, g = _build_walk_signal(11.5, hz, ir_steps, 3.2 * amp_scale, 0.14, rng, add_harmonic=True)
    outputs.append(_write_bundle(target_dir, "irregular_walking", "other", t, x, y, z, g, len(ir_steps), [s * 1000 for s in ir_steps]))

    # 7. Orientation changes during walking
    oc_steps = [1.0 + i * 0.54 for i in range(20)]
    t, x, y, z, g = _build_walk_signal(13.5, hz, oc_steps, 3.4 * amp_scale, 0.12, rng, rotate_orientation=True)
    outputs.append(_write_bundle(target_dir, "orientation_changes", "normal_walking", t, x, y, z, g, len(oc_steps), [s * 1000 for s in oc_steps]))

    # 8. Walking with changing signal amplitude
    ca_steps = [1.0 + i * 0.54 for i in range(18)]
    amps = [(1.6 + 2.8 * (0.5 + 0.5 * math.sin(i * 0.7))) * amp_scale for i in range(len(ca_steps))]
    t, x, y, z, g = _build_walk_signal(12.5, hz, ca_steps, amps, 0.11, rng)
    outputs.append(_write_bundle(target_dir, "changing_amplitude_walking", "normal_walking", t, x, y, z, g, len(ca_steps), [s * 1000 for s in ca_steps]))

    # 9. High-frequency phone shaking (0 real steps, ~4.8 Hz)
    t, x, y, z, g = _build_walk_signal(
        10.0, hz, [], 0.0, 0.15, rng,
        extra_accel_fn=lambda ts, r: (
            5.0 * amp_scale * np.sin(2 * math.pi * 4.8 * ts),
            1.5 * np.sin(2 * math.pi * 4.8 * ts + 0.4),
            0.8 * np.cos(2 * math.pi * 4.8 * ts),
        ),
        extra_gyro_fn=lambda ts, r: 5.8 + 1.5 * np.abs(np.sin(2 * math.pi * 4.8 * ts)),
    )
    outputs.append(_write_bundle(target_dir, "high_freq_shaking", "phone_shaking", t, x, y, z, g, 0, []))

    # 10. Walking-frequency rhythmic shaking (0 real steps — intentionally HARD adversarial case!)
    t, x, y, z, g = _build_walk_signal(
        10.0, hz, [], 0.0, 0.15, rng,
        extra_accel_fn=lambda ts, r: (
            3.2 * amp_scale * np.sin(2 * math.pi * 1.85 * ts),
            1.0 * np.sin(2 * math.pi * 1.85 * ts),
            0.5 * np.cos(2 * math.pi * 1.85 * ts),
        ),
        extra_gyro_fn=lambda ts, r: 5.9 + 0.8 * np.abs(np.sin(2 * math.pi * 1.85 * ts)),
    )
    outputs.append(_write_bundle(target_dir, "walking_freq_shaking", "phone_shaking", t, x, y, z, g, 0, [], notes="Adversarial walking-frequency rhythmic shake"))

    # 11. Random phone movements (0 real steps, non-periodic bumps)
    def rand_motion(ts, r):
        s = np.zeros_like(ts)
        for center in [1.2, 2.9, 4.1, 6.7, 8.3]:
            s += r.uniform(1.2, 2.8) * np.exp(-0.5 * ((ts - center) / 0.18) ** 2)
        return s, 0.5 * s, r.normal(0, 0.25, size=ts.shape)

    t, x, y, z, g = _build_walk_signal(10.0, hz, [], 0.0, 0.15, rng, extra_accel_fn=rand_motion, extra_gyro_fn=lambda ts, r: np.abs(r.normal(0.9, 0.4, size=ts.shape)))
    outputs.append(_write_bundle(target_dir, "random_phone_movements", "other", t, x, y, z, g, 0, []))

    # 12. Pure phone rotation (high gyro, low linear accel — 0 real steps)
    t, x, y, z, g = _build_walk_signal(
        10.0, hz, [], 0.0, 0.08, rng, rotate_orientation=True,
        extra_gyro_fn=lambda ts, r: 2.2 + 0.6 * np.sin(2 * math.pi * 0.5 * ts),
    )
    outputs.append(_write_bundle(target_dir, "phone_rotation", "sitting", t, x, y, z, g, 0, []))

    # 13. Walking mixed with unrelated mid-walk spike noise
    wm_steps = [1.0 + i * 0.54 for i in range(18)]
    t, x, y, z, g = _build_walk_signal(
        13.0, hz, wm_steps, 3.4 * amp_scale, 0.20, rng,
        extra_accel_fn=lambda ts, r: (
            2.5 * np.exp(-0.5 * ((ts - 4.7) / 0.04) ** 2) + 2.0 * np.exp(-0.5 * ((ts - 8.2) / 0.04) ** 2),
            np.zeros_like(ts),
            np.zeros_like(ts),
        ),
    )
    outputs.append(_write_bundle(target_dir, "walking_mixed_motion", "normal_walking", t, x, y, z, g, len(wm_steps), [s * 1000 for s in wm_steps]))

    # 14. Sensor dropouts
    sd_steps = [1.0 + i * 0.55 for i in range(18)]
    t, x, y, z, g = _build_walk_signal(13.0, hz, sd_steps, 3.5 * amp_scale, 0.12, rng, drop_ranges_s=[(3.8, 4.9), (8.2, 9.0)])
    outputs.append(_write_bundle(target_dir, "sensor_dropouts", "normal_walking", t, x, y, z, g, len(sd_steps), [s * 1000 for s in sd_steps]))

    # 15. Heavy sampling jitter
    sj_steps = [1.0 + i * 0.54 for i in range(18)]
    t, x, y, z, g = _build_walk_signal(12.5, hz, sj_steps, 3.5 * amp_scale, 0.12, rng, variable_jitter=0.45)
    outputs.append(_write_bundle(target_dir, "sampling_jitter", "normal_walking", t, x, y, z, g, len(sj_steps), [s * 1000 for s in sj_steps]))

    # 16. Timestamp discontinuities (+6500 ms jump)
    td_steps = [1.0 + i * 0.55 for i in range(16)]
    t, x, y, z, g = _build_walk_signal(11.5, hz, td_steps, 3.5 * amp_scale, 0.12, rng, jump_at_s=5.5, jump_delta_ms=6500.0)
    adj = [s * 1000 + (6500.0 if s >= 5.5 else 0.0) for s in td_steps]
    outputs.append(_write_bundle(target_dir, "timestamp_discontinuities_v2", "normal_walking", t, x, y, z, g, len(td_steps), adj))

    return outputs


def generate_phase22_splits() -> tuple[list[Path], list[Path]]:
    dev = generate_split(DEV_DIR, seed=20261226, amp_scale=1.0, rate_shift=1.0)
    val = generate_split(VAL_DIR, seed=20261299, amp_scale=0.92, rate_shift=1.06)
    return dev, val


if __name__ == "__main__":
    p21 = generate_all()
    dev, val = generate_phase22_splits()
    print(f"Generated {len(p21)} Phase 2.1 synthetic bundles -> {OUT_DIR}")
    print(f"Generated {len(dev)} Phase 2.2 dev bundles -> {DEV_DIR}")
    print(f"Generated {len(val)} Phase 2.2 held-out val bundles -> {VAL_DIR}")
