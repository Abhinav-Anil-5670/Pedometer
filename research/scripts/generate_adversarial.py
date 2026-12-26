"""Phase 2.3 adversarial synthetic dataset generator (separate dev & held-out val).

Preserves Phase 2.1 (`synthetic/`) and Phase 2.2 (`synthetic_dev/`, `synthetic_val/`)
unchanged. Generates 14 adversarial scenarios specifically designed to be HARD
(including low-rotation rhythmic shaking and translational shaking with minimal
gyro activity!).

IMPORTANT: SYNTHETIC ONLY — NOT real-world accuracy evidence.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np

RESEARCH_ROOT = Path(__file__).resolve().parent.parent
if str(RESEARCH_ROOT) not in sys.path:
    sys.path.insert(0, str(RESEARCH_ROOT))

from scripts.generate_synthetic import (
    GRAVITY,
    PROCESSED_ROOT,
    _build_walk_signal,
    _write_bundle,
)

ADV_DEV_DIR = PROCESSED_ROOT / "synthetic_adv_dev"
ADV_VAL_DIR = PROCESSED_ROOT / "synthetic_adv_val"


def generate_adversarial_split(
    target_dir: Path,
    seed: int,
    amp_scale: float = 1.0,
    rate_shift: float = 1.0,
    hz: float = 50.0,
) -> list[Path]:
    rng = np.random.default_rng(seed)
    outputs: list[Path] = []

    # 1. Low-rotation rhythmic shaking (GT=0, gyro deliberately modest like walking!)
    t, x, y, z, g = _build_walk_signal(
        10.0, hz, [], 0.0, 0.14, rng,
        extra_accel_fn=lambda ts, r: (
            2.6 * amp_scale * np.sin(2 * math.pi * 1.85 * ts),
            0.9 * np.sin(2 * math.pi * 1.85 * ts),
            0.3 * np.cos(2 * math.pi * 1.85 * ts),
        ),
        extra_gyro_fn=lambda ts, r: 0.55 + 0.25 * np.abs(np.sin(2 * math.pi * 1.85 * ts)),
    )
    outputs.append(_write_bundle(target_dir, "low_rotation_rhythmic_shaking", "phone_shaking", t, x, y, z, g, 0, []))

    # 2. Walking-freq shaking with varied amplitude (GT=0)
    t, x, y, z, g = _build_walk_signal(
        12.0, hz, [], 0.0, 0.15, rng,
        extra_accel_fn=lambda ts, r: (
            (1.8 + 2.2 * (0.5 + 0.5 * np.sin(2 * math.pi * 0.25 * ts))) * amp_scale * np.sin(2 * math.pi * 1.75 * ts),
            0.8 * np.sin(2 * math.pi * 1.75 * ts),
            0.4 * np.cos(2 * math.pi * 1.75 * ts),
        ),
        extra_gyro_fn=lambda ts, r: 2.2 + 1.8 * np.abs(np.sin(2 * math.pi * 1.75 * ts)),
    )
    outputs.append(_write_bundle(target_dir, "varied_amp_walking_freq_shake", "phone_shaking", t, x, y, z, g, 0, []))

    # 3. Translational shaking with minimal gyroscope activity (GT=0, genuinely hard!)
    t, x, y, z, g = _build_walk_signal(
        10.0, hz, [], 0.0, 0.12, rng,
        extra_accel_fn=lambda ts, r: (
            3.0 * amp_scale * np.sin(2 * math.pi * 1.9 * ts),
            0.4 * np.cos(2 * math.pi * 1.9 * ts),
            0.2 * np.sin(2 * math.pi * 1.9 * ts),
        ),
        extra_gyro_fn=lambda ts, r: 0.06 + np.abs(r.normal(0.0, 0.02, size=ts.shape)),
    )
    outputs.append(_write_bundle(target_dir, "translational_shake_min_gyro", "phone_shaking", t, x, y, z, g, 0, []))

    # 4. Rotational shaking (wrist twist — high gyro, moderate accel, GT=0)
    t, x, y, z, g = _build_walk_signal(
        10.0, hz, [], 0.0, 0.12, rng,
        extra_accel_fn=lambda ts, r: (
            1.4 * amp_scale * np.sin(2 * math.pi * 2.2 * ts),
            0.7 * np.sin(2 * math.pi * 2.2 * ts),
            0.8 * np.cos(2 * math.pi * 2.2 * ts),
        ),
        extra_gyro_fn=lambda ts, r: 4.8 + 1.4 * np.abs(np.sin(2 * math.pi * 2.2 * ts)),
    )
    outputs.append(_write_bundle(target_dir, "rotational_shaking", "phone_shaking", t, x, y, z, g, 0, []))

    # 5. Mixed translational and rotational shaking (GT=0)
    t, x, y, z, g = _build_walk_signal(
        10.0, hz, [], 0.0, 0.15, rng,
        extra_accel_fn=lambda ts, r: (
            3.4 * amp_scale * np.sin(2 * math.pi * 2.4 * ts),
            1.8 * np.cos(2 * math.pi * 2.4 * ts),
            1.2 * np.sin(2 * math.pi * 2.4 * ts + 0.5),
        ),
        extra_gyro_fn=lambda ts, r: 5.7 + 1.1 * np.abs(np.cos(2 * math.pi * 2.4 * ts)),
    )
    outputs.append(_write_bundle(target_dir, "mixed_trans_rot_shaking", "phone_shaking", t, x, y, z, g, 0, []))

    # 6. Repetitive hand gestures (slow waving ~0.75 Hz, GT=0)
    t, x, y, z, g = _build_walk_signal(
        12.0, hz, [], 0.0, 0.10, rng,
        extra_accel_fn=lambda ts, r: (
            1.6 * amp_scale * np.sin(2 * math.pi * 0.75 * ts),
            0.2 * np.sin(2 * math.pi * 0.75 * ts),
            0.5 * np.cos(2 * math.pi * 0.75 * ts),
        ),
        extra_gyro_fn=lambda ts, r: 2.3 + 0.8 * np.abs(np.sin(2 * math.pi * 0.75 * ts)),
    )
    outputs.append(_write_bundle(target_dir, "repetitive_hand_gestures", "sitting", t, x, y, z, g, 0, []))

    # 7. Phone pickup and placement (2 isolated bumps, GT=0)
    def pickup(ts, r):
        s = 3.2 * np.exp(-0.5 * ((ts - 2.2) / 0.12) ** 2) + 2.8 * np.exp(-0.5 * ((ts - 7.4) / 0.10) ** 2)
        return 0.6 * s, s, 0.3 * s

    t, x, y, z, g = _build_walk_signal(10.0, hz, [], 0.0, 0.08, rng, extra_accel_fn=pickup, extra_gyro_fn=lambda ts, r: 1.6 * np.exp(-0.5 * ((ts - 2.2) / 0.18) ** 2) + 1.4 * np.exp(-0.5 * ((ts - 7.4) / 0.18) ** 2))
    outputs.append(_write_bundle(target_dir, "phone_pickup_placement", "sitting", t, x, y, z, g, 0, []))

    # 8. Pocket handling (irregular shuffling, GT=0)
    def pocket(ts, r):
        s = np.zeros_like(ts)
        for c in [1.1, 1.8, 3.5, 4.9, 6.2, 8.0]:
            s += r.uniform(1.0, 2.4) * np.exp(-0.5 * ((ts - c) / 0.14) ** 2)
        return s * 0.7, s, r.normal(0.0, 0.18, size=ts.shape)

    t, x, y, z, g = _build_walk_signal(10.0, hz, [], 0.0, 0.12, rng, extra_accel_fn=pocket, extra_gyro_fn=lambda ts, r: np.abs(r.normal(0.8, 0.45, size=ts.shape)))
    outputs.append(_write_bundle(target_dir, "pocket_handling", "other", t, x, y, z, g, 0, []))

    # 9. Walking while interacting with the phone (18 real steps + mild screen taps/tilt)
    wi_steps = [1.0 + i * (0.55 * rate_shift) for i in range(18)]
    t, x, y, z, g = _build_walk_signal(
        13.0, hz, wi_steps, 3.1 * amp_scale, 0.18, rng, rotate_orientation=True,
        extra_gyro_fn=lambda ts, r: 0.45 * np.abs(np.sin(2 * math.pi * 0.4 * ts)),
    )
    outputs.append(_write_bundle(target_dir, "walking_while_interacting", "normal_walking", t, x, y, z, g, len(wi_steps), [s * 1000 for s in wi_steps]))

    # 10. Slow walking with substantial phone rotation (14 real steps)
    sr_steps = [1.0 + i * (0.88 * rate_shift) for i in range(14)]
    t, x, y, z, g = _build_walk_signal(
        15.0, hz, sr_steps, 2.4 * amp_scale, 0.12, rng, rotate_orientation=True,
        extra_gyro_fn=lambda ts, r: 0.9 + 0.4 * np.sin(2 * math.pi * 0.35 * ts),
    )
    outputs.append(_write_bundle(target_dir, "slow_walking_with_rotation", "slow_walking", t, x, y, z, g, len(sr_steps), [s * 1000 for s in sr_steps]))

    # 11. Short walking bouts separated by stationary intervals (3 x 4 steps = 12)
    sb_steps = [1.0 + i * 0.54 for i in range(4)] + [6.0 + i * 0.54 for i in range(4)] + [11.0 + i * 0.54 for i in range(4)]
    t, x, y, z, g = _build_walk_signal(15.0, hz, sb_steps, 3.4 * amp_scale, 0.10, rng)
    outputs.append(_write_bundle(target_dir, "short_bouts_with_pauses", "short_walking_bouts", t, x, y, z, g, len(sb_steps), [s * 1000 for s in sb_steps]))

    # 12. Mixed walking and non-walking shake segment (10 real steps at 1–6s, violent shake at 8–12s)
    mw_steps = [1.0 + i * 0.54 for i in range(10)]
    def shake_tail(ts, r):
        mask = (ts >= 8.0) & (ts <= 12.0)
        ex = np.where(mask, 5.2 * np.sin(2 * math.pi * 4.6 * ts), 0.0)
        ey = np.where(mask, 1.8 * np.sin(2 * math.pi * 4.6 * ts), 0.0)
        ez = np.zeros_like(ts)
        return ex, ey, ez

    t, x, y, z, g = _build_walk_signal(
        13.5, hz, mw_steps, 3.5 * amp_scale, 0.12, rng,
        extra_accel_fn=shake_tail,
        extra_gyro_fn=lambda ts, r: np.where((ts >= 8.0) & (ts <= 12.0), 5.8, 0.0),
    )
    outputs.append(_write_bundle(target_dir, "mixed_walk_and_shake", "other", t, x, y, z, g, len(mw_steps), [s * 1000 for s in mw_steps]))

    # 13. Higher sensor noise walking (16 real steps, high noise std)
    hn_steps = [1.0 + i * (0.55 * rate_shift) for i in range(16)]
    t, x, y, z, g = _build_walk_signal(11.5, hz, hn_steps, 3.5 * amp_scale, 0.42, rng)
    outputs.append(_write_bundle(target_dir, "high_noise_walking", "normal_walking", t, x, y, z, g, len(hn_steps), [s * 1000 for s in hn_steps]))

    # 14. Different sampling rate (25 Hz with jitter, 16 real steps)
    sr25_steps = [1.0 + i * (0.55 * rate_shift) for i in range(16)]
    t, x, y, z, g = _build_walk_signal(12.0, 25.0, sr25_steps, 3.5 * amp_scale, 0.12, rng, variable_jitter=0.35)
    outputs.append(_write_bundle(target_dir, "walking_25hz_jitter", "normal_walking", t, x, y, z, g, len(sr25_steps), [s * 1000 for s in sr25_steps], requested_hz=25.0))

    return outputs


def generate_adversarial_splits() -> tuple[list[Path], list[Path]]:
    dev = generate_adversarial_split(ADV_DEV_DIR, seed=20261301, amp_scale=1.0, rate_shift=1.0)
    val = generate_adversarial_split(ADV_VAL_DIR, seed=20261399, amp_scale=0.94, rate_shift=1.04)
    return dev, val


if __name__ == "__main__":
    dev, val = generate_adversarial_splits()
    print(f"Generated {len(dev)} adversarial dev bundles -> {ADV_DEV_DIR}")
    print(f"Generated {len(val)} adversarial val bundles -> {ADV_VAL_DIR}")
