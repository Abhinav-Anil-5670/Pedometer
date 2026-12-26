"""Comprehensive pytest suite for Phase 2.2 DSP step detection algorithms."""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

RESEARCH_ROOT = Path(__file__).resolve().parent.parent
if str(RESEARCH_ROOT) not in sys.path:
    sys.path.insert(0, str(RESEARCH_ROOT))

from algorithms.adaptive_peak import AdaptivePeakConfig, AdaptivePeakDetector
from algorithms.bandpass_dsp import BandpassDspConfig, BandpassDspDetector
from algorithms.hybrid_dsp import HybridAdaptiveDspEngine, HybridDspConfig
from algorithms.periodicity import PeriodicityWalkingDetector
from algorithms.sensor_fusion import AccelGyroFusionDetector
from evaluation.optimizer import search_parameters
from preprocessing.dataset import load_dataset
from scripts.generate_synthetic import DEV_DIR, VAL_DIR, generate_phase22_splits


def _make_df(
    duration_s: float = 12.0,
    hz: float = 50.0,
    step_times_s: list[float] | None = None,
    peak_mps2: float = 3.2,
    noise_std: float = 0.08,
    gap_at_s: float | None = None,
    gap_ms: float = 0.0,
    jitter: bool = False,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    rng = np.random.default_rng(42)
    step_times_s = step_times_s or []
    dt_s = 1.0 / hz
    ts = np.arange(0.0, duration_s, dt_s)
    if jitter:
        ts = ts + rng.uniform(-0.006, 0.006, size=ts.shape)
        ts.sort()
        for i in range(1, len(ts)):
            if ts[i] <= ts[i - 1]:
                ts[i] = ts[i - 1] + 0.002
    t_ms = ts * 1000.0
    if gap_at_s is not None:
        t_ms = np.where(ts >= gap_at_s, t_ms + gap_ms, t_ms)

    dyn = np.zeros_like(ts)
    for st in step_times_s:
        dyn += peak_mps2 * np.exp(-0.5 * ((ts - st) / 0.055) ** 2)

    x = rng.normal(0.0, noise_std * 0.5, size=ts.shape)
    y = 9.80665 + dyn + rng.normal(0.0, noise_std, size=ts.shape)
    z = rng.normal(0.0, noise_std * 0.5, size=ts.shape)
    mag = np.sqrt(x * x + y * y + z * z)
    acc = pd.DataFrame(
        {"relative_ms": t_ms, "x_mps2": x, "y_mps2": y, "z_mps2": z, "magnitude_mps2": mag}
    )
    gm = np.abs(dyn) * 0.22 + 0.03
    gyro = pd.DataFrame(
        {
            "relative_ms": t_ms,
            "x_rads": gm * 0.6,
            "y_rads": gm * 0.5,
            "z_rads": gm * 0.6245,
            "magnitude_rads": gm,
        }
    )
    return acc, gyro


def _all_algos():
    return [
        AdaptivePeakDetector(),
        BandpassDspDetector(BandpassDspConfig(mode="causal")),
        BandpassDspDetector(BandpassDspConfig(mode="zero_phase")),
        PeriodicityWalkingDetector(),
        AccelGyroFusionDetector(),
        HybridAdaptiveDspEngine(),
    ]


@pytest.mark.parametrize("algo", _all_algos(), ids=lambda a: a.algorithm_id)
def test_stationary_noise_zero_false_steps(algo) -> None:
    acc, gyro = _make_df(duration_s=12.0, step_times_s=[], noise_std=0.08)
    res = algo.run(acc, gyro)
    assert res.step_count == 0
    assert res.estimated_state_bytes < 64 * 1024  # Bounded lightweight memory


@pytest.mark.parametrize("algo", _all_algos(), ids=lambda a: a.algorithm_id)
def test_regular_walking_detection(algo) -> None:
    steps = [1.0 + i * 0.54 for i in range(18)]
    acc, gyro = _make_df(duration_s=12.5, step_times_s=steps, peak_mps2=3.5)
    res = algo.run(acc, gyro)
    assert res.step_count >= 14
    assert res.step_count <= 20
    # Strict monotonic duplicate-free timestamps
    for i in range(1, len(res.step_timestamps_ms)):
        assert res.step_timestamps_ms[i] > res.step_timestamps_ms[i - 1]


@pytest.mark.parametrize("algo", _all_algos(), ids=lambda a: a.algorithm_id)
def test_deterministic_repeated_runs(algo) -> None:
    steps = [1.0 + i * 0.55 for i in range(12)]
    acc, gyro = _make_df(duration_s=9.5, step_times_s=steps, peak_mps2=3.3)
    r1 = algo.run(acc, gyro)
    r2 = algo.run(acc, gyro)
    assert r1.step_count == r2.step_count
    assert r1.step_timestamps_ms == r2.step_timestamps_ms


@pytest.mark.parametrize("algo", _all_algos(), ids=lambda a: a.algorithm_id)
def test_handles_discontinuity_and_jitter(algo) -> None:
    steps = [1.0 + i * 0.55 for i in range(14)]
    acc, gyro = _make_df(duration_s=10.5, step_times_s=steps, peak_mps2=3.5, gap_at_s=4.5, gap_ms=6500.0, jitter=True)
    res = algo.run(acc, gyro)
    assert res.step_count >= 8
    assert res.step_count <= 16


def test_slow_walking_sensitivity() -> None:
    steps = [1.0 + i * 0.90 for i in range(12)]
    acc, gyro = _make_df(duration_s=13.5, step_times_s=steps, peak_mps2=2.0)
    adaptive = AdaptivePeakDetector().run(acc, gyro)
    hybrid = HybridAdaptiveDspEngine().run(acc, gyro)
    bp = BandpassDspDetector(BandpassDspConfig(mode="causal")).run(acc, gyro)
    assert adaptive.step_count >= 8
    assert hybrid.step_count >= 8
    assert bp.step_count >= 8


def test_fusion_works_without_gyroscope() -> None:
    steps = [1.0 + i * 0.54 for i in range(14)]
    acc, _ = _make_df(duration_s=10.0, step_times_s=steps, peak_mps2=3.4)
    fusion = AccelGyroFusionDetector()
    res = fusion.run(acc, None)
    assert res.diagnostics["gyro_used"] is False
    assert res.step_count >= 11

    hybrid = HybridAdaptiveDspEngine()
    hres = hybrid.run(acc, None)
    assert hres.diagnostics["gyro_used"] is False
    assert hres.step_count >= 11


def test_false_step_rejection_pure_rotation_and_hf_shake() -> None:
    ts = np.arange(0.0, 10.0, 0.02)
    t_ms = ts * 1000.0
    # Pure rotation: low linear accel, high gyro
    acc_rot = pd.DataFrame(
        {
            "relative_ms": t_ms,
            "x_mps2": 0.2 * np.sin(ts),
            "y_mps2": 9.80665 + 0.1 * np.cos(ts),
            "z_mps2": 0.2 * np.cos(ts),
            "magnitude_mps2": np.full_like(ts, 9.81),
        }
    )
    gyro_rot = pd.DataFrame(
        {
            "relative_ms": t_ms,
            "x_rads": np.full_like(ts, 1.8),
            "y_rads": np.full_like(ts, 1.2),
            "z_rads": np.full_like(ts, 0.8),
            "magnitude_rads": np.full_like(ts, math.sqrt(1.8**2 + 1.2**2 + 0.8**2)),
        }
    )
    assert AccelGyroFusionDetector().run(acc_rot, gyro_rot).step_count == 0
    assert HybridAdaptiveDspEngine().run(acc_rot, gyro_rot).step_count == 0

    # High-frequency shaking (~5 Hz)
    shake = 5.0 * np.sin(2.0 * math.pi * 5.0 * ts)
    acc_shk = pd.DataFrame(
        {
            "relative_ms": t_ms,
            "x_mps2": shake,
            "y_mps2": 9.80665 + 0.3 * shake,
            "z_mps2": np.zeros_like(ts),
            "magnitude_mps2": np.sqrt(shake**2 + (9.80665 + 0.3 * shake) ** 2),
        }
    )
    gyro_shk = pd.DataFrame(
        {
            "relative_ms": t_ms,
            "x_rads": np.full_like(ts, 4.0),
            "y_rads": np.full_like(ts, 4.0),
            "z_rads": np.full_like(ts, 2.0),
            "magnitude_rads": np.full_like(ts, 6.0),
        }
    )
    assert AccelGyroFusionDetector().run(acc_shk, gyro_shk).step_count == 0
    assert HybridAdaptiveDspEngine().run(acc_shk, gyro_shk).step_count == 0


def test_streaming_flag_and_config_validation() -> None:
    assert BandpassDspDetector(BandpassDspConfig(mode="causal")).streaming_compatible is True
    assert BandpassDspDetector(BandpassDspConfig(mode="zero_phase")).streaming_compatible is False

    with pytest.raises(ValueError):
        AdaptivePeakConfig(min_threshold_mps2=3.0, max_threshold_mps2=1.0).validate()
    with pytest.raises(ValueError):
        BandpassDspConfig(lowcut_hz=4.0, highcut_hz=2.0).validate()
    with pytest.raises(ValueError):
        HybridDspConfig(lowcut_hz=0.01).validate()


def test_optimizer_dev_and_held_out_val() -> None:
    generate_phase22_splits()
    dev = [load_dataset(p) for p in sorted(DEV_DIR.glob("*.zip"))[:4]]
    val = [load_dataset(p) for p in sorted(VAL_DIR.glob("*.zip"))[:4]]
    out = search_parameters(
        factory=lambda p: AdaptivePeakDetector(AdaptivePeakConfig(**p)),
        param_grid={"mad_multiplier": [1.4, 1.8], "min_threshold_mps2": [0.6, 0.8]},
        dev_datasets=dev,
        val_datasets=val,
        strategy="grid",
    )
    assert out["trials_evaluated"] == 4
    assert out["held_out_val"] is not None
    assert "warning" in out
