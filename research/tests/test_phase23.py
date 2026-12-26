"""Comprehensive pytest suite for Phase 2.3 features, classifier, D2, E2 & validator."""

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

from algorithms.hybrid_dsp_v2 import ImprovedHybridDspEngine
from algorithms.sensor_fusion_v2 import EnhancedFusionDetector
from classification.motion_classifier import (
    MOTION_NON_WALKING_REPETITIVE,
    MOTION_PHONE_ROTATION,
    MOTION_STATIONARY,
    InterpretableMotionClassifier,
)
from features.motion_features import extract_motion_features
from validation.hardware_validator import assess_hardware_delta_window


def _make_walk(
    duration_s: float = 13.0,
    hz: float = 50.0,
    step_times: list[float] | None = None,
    peak_mps2: float = 3.3,
    with_gyro: bool = True,
) -> tuple[pd.DataFrame, pd.DataFrame | None]:
    rng = np.random.default_rng(7)
    ts = np.arange(0.0, duration_s, 1.0 / hz)
    t_ms = ts * 1000.0
    dyn = np.zeros_like(ts)
    for st in step_times or []:
        dyn += peak_mps2 * np.exp(-0.5 * ((ts - st) / 0.055) ** 2)
    x = rng.normal(0.0, 0.05, size=ts.shape)
    y = 9.80665 + dyn + rng.normal(0.0, 0.08, size=ts.shape)
    z = rng.normal(0.0, 0.05, size=ts.shape)
    acc = pd.DataFrame({"relative_ms": t_ms, "x_mps2": x, "y_mps2": y, "z_mps2": z, "magnitude_mps2": np.sqrt(x**2 + y**2 + z**2)})
    if not with_gyro:
        return acc, None
    gm = np.abs(dyn) * 0.22 + 0.04
    gyro = pd.DataFrame({"relative_ms": t_ms, "x_rads": gm * 0.6, "y_rads": gm * 0.5, "z_rads": gm * 0.6245, "magnitude_rads": gm})
    return acc, gyro


def test_feature_extraction_with_and_without_gyro() -> None:
    ts = np.arange(0.0, 2.0, 0.02)
    dyn = 2.5 * np.sin(2 * math.pi * 1.8 * ts)
    ax = np.zeros_like(ts)
    ay = 9.80665 + dyn
    az = np.zeros_like(ts)
    fv_no_gyro = extract_motion_features(ax, ay, az, dyn, 50.0)
    assert fv_no_gyro.gyro_available is False
    assert fv_no_gyro.fusion["gyro_rms"] is None
    assert fv_no_gyro.time["rms"] > 1.0
    assert 1.4 <= fv_no_gyro.frequency["dominant_hz"] <= 2.2
    assert fv_no_gyro.jerk["rms"] > 0.0
    assert "eig_ratio_1" in fv_no_gyro.multiaxis

    gx = np.full_like(ts, 0.5)
    fv_gyro = extract_motion_features(ax, ay, az, dyn, 50.0, gx, gx, gx)
    assert fv_gyro.gyro_available is True
    assert fv_gyro.fusion["gyro_rms"] is not None


def test_classifier_stationary_rotation_and_hf_shake() -> None:
    clf = InterpretableMotionClassifier()
    ts = np.arange(0.0, 2.0, 0.02)
    zeros = np.zeros_like(ts)
    ay_stat = np.full_like(ts, 9.80665)

    cl_stat = clf.classify(extract_motion_features(zeros, ay_stat, zeros, zeros, 50.0))
    assert cl_stat.label == MOTION_STATIONARY

    # Pure rotation
    g_rot = np.full_like(ts, 1.8)
    cl_rot = clf.classify(extract_motion_features(zeros, ay_stat, zeros, np.full_like(ts, 0.1), 50.0, g_rot, g_rot, g_rot))
    assert cl_rot.label == MOTION_PHONE_ROTATION

    # High-freq shake
    shk = 4.5 * np.sin(2 * math.pi * 4.8 * ts)
    g_shk = np.full_like(ts, 4.0)
    cl_shk = clf.classify(extract_motion_features(shk, 9.80665 + 0.3 * shk, zeros, shk, 50.0, g_shk, g_shk, g_shk))
    assert cl_shk.label == MOTION_NON_WALKING_REPETITIVE


@pytest.mark.parametrize("cls", [EnhancedFusionDetector, ImprovedHybridDspEngine])
def test_d2_and_e2_slow_walking_and_short_bouts(cls) -> None:
    slow_steps = [1.0 + i * 0.90 for i in range(14)]
    acc, gyro = _make_walk(duration_s=15.0, step_times=slow_steps, peak_mps2=2.2)
    res_slow = cls().run(acc, gyro)
    assert res_slow.step_count >= 10
    assert res_slow.estimated_state_bytes < 64 * 1024

    # Strict duplicate-free monotonic timestamps
    for i in range(1, len(res_slow.step_timestamps_ms)):
        assert res_slow.step_timestamps_ms[i] > res_slow.step_timestamps_ms[i - 1]

    # Missing gyroscope still tracks walking cleanly
    res_no_gyro = cls().run(acc, None)
    assert res_no_gyro.diagnostics["gyro_used"] is False
    assert res_no_gyro.step_count >= 10

    # Short 3x4-step bouts with pauses
    bout_steps = [1.0 + i * 0.54 for i in range(4)] + [6.0 + i * 0.54 for i in range(4)] + [11.0 + i * 0.54 for i in range(4)]
    acc_b, gyro_b = _make_walk(duration_s=15.0, step_times=bout_steps, peak_mps2=3.3)
    res_b = cls().run(acc_b, gyro_b)
    assert res_b.step_count >= 9


def test_hardware_validator_contract() -> None:
    ok = assess_hardware_delta_window(0, 5000, 8, 8, "confirmed_walking", 0.85, 0.05)
    assert ok.flag == "consistent"

    shake = assess_hardware_delta_window(0, 5000, 12, 1, "non_walking_repetitive", 0.1, 0.82)
    assert shake.flag == "hardware_shake_suspected"

    delayed = assess_hardware_delta_window(0, 8000, 15, 0, "stationary", 0.0, 0.0)
    assert delayed.flag == "possible_delayed_batch"
    assert delayed.hardware_batched_delay_suspected is True

    missing = assess_hardware_delta_window(0, 5000, 10, 0, "unknown", 0.0, 0.0, sensor_data_available=False)
    assert missing.flag == "insufficient_sensor_evidence"

    neg = assess_hardware_delta_window(0, 5000, -5, 0, "stationary", 0.0, 0.0)
    assert neg.flag == "invalid_negative_delta"
