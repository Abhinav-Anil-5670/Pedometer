"""Automated pytest suite for the Pedometer Python Research Laboratory."""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

import pandas as pd
import pytest

RESEARCH_ROOT = Path(__file__).resolve().parent.parent
PROJECT_ROOT = RESEARCH_ROOT.parent
if str(RESEARCH_ROOT) not in sys.path:
    sys.path.insert(0, str(RESEARCH_ROOT))

from algorithms.baseline_ema import BaselineEmaStepDetector
from evaluation.benchmark import aggregate_benchmarks, compute_count_metrics, match_step_events
from preprocessing.dataset import (
    DatasetValidationError,
    load_dataset,
    resample_accelerometer_uniform,
    synchronize_gyro_to_accel,
)
from scripts.generate_synthetic import generate_all
from visualization.plots import plot_recording_analysis


def _make_valid_bundle(tmp_path: Path, schema: str = "pedometer.research.v1", unit: str = "m/s^2") -> Path:
    zp = tmp_path / "sample.zip"
    meta = {
        "datasetSchema": schema,
        "recordingId": "test_rec",
        "status": "completed",
        "requestedSamplingHz": 50,
        "units": {
            "accelerometer": unit,
            "gyroscope": "rad/s",
            "relativeTimestamp": "ms",
        },
        "synthetic": True,
    }
    gt = {
        "schema": schema,
        "activity": "stationary",
        "placement": "hand",
        "manualStepCount": 0,
        "hasTimestampedAnnotations": False,
        "stepTimestampsRelativeMs": [],
    }
    accel_csv = (
        "relative_ms,sensor_timestamp_ns,elapsed_realtime_ms,wall_clock_ms,x_mps2,y_mps2,z_mps2,magnitude_mps2,accuracy\n"
        "0,0,0,1000,0,9.80665,0,9.80665,3\n"
        "20,20000000,20,1020,0,9.80665,0,9.80665,3\n"
        "120,120000000,120,1120,0,9.80665,0,9.80665,3\n"
    )
    gyro_csv = (
        "relative_ms,sensor_timestamp_ns,elapsed_realtime_ms,wall_clock_ms,x_rads,y_rads,z_rads,magnitude_rads,accuracy\n"
        "0,0,0,1000,0,0,0,0,3\n"
        "20,20000000,20,1020,0,0,0,0,3\n"
    )
    counter_csv = "relative_ms,cumulative_steps\n0,100\n120,100\n"
    sw_csv = "relative_ms,sensor_timestamp_ms,wall_clock_ms,step_index,algorithm_id\n"
    with zipfile.ZipFile(zp, "w") as zf:
        zf.writestr("metadata.json", json.dumps(meta))
        zf.writestr("ground_truth.json", json.dumps(gt))
        zf.writestr("accelerometer.csv", accel_csv)
        zf.writestr("gyroscope.csv", gyro_csv)
        zf.writestr("hardware_step_counter.csv", counter_csv)
        zf.writestr("software_step_events.csv", sw_csv)
    return zp


def test_load_dataset_validates_and_detects_gaps(tmp_path: Path) -> None:
    zp = _make_valid_bundle(tmp_path)
    ds = load_dataset(zp)
    assert ds.recording_id == "test_rec"
    assert ds.quality["accelerometer"]["sample_count"] == 3
    assert ds.quality["accelerometer"]["gap_count"] == 1
    assert ds.quality["accelerometer"]["max_gap_ms"] == 100.0
    assert ds.quality["hasGyroscope"] is True

    # Derived sync and resample do not mutate raw frames
    raw_len = len(ds.accelerometer)
    synced = synchronize_gyro_to_accel(ds)
    resampled = resample_accelerometer_uniform(ds.accelerometer, target_hz=50.0)
    assert "gyro_magnitude_rads" in synced.columns
    assert len(resampled) > raw_len
    assert len(ds.accelerometer) == raw_len


def test_rejects_invalid_schema_and_units(tmp_path: Path) -> None:
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    with pytest.raises(DatasetValidationError, match="Unsupported dataset schema"):
        load_dataset(_make_valid_bundle(tmp_path / "a", schema="wrong.v9"))
    with pytest.raises(DatasetValidationError, match="Invalid unit"):
        load_dataset(_make_valid_bundle(tmp_path / "b", unit="g"))


def test_rejects_non_monotonic_in_strict_mode(tmp_path: Path) -> None:
    zp = tmp_path / "nonmono.zip"
    base = _make_valid_bundle(tmp_path)
    with zipfile.ZipFile(base, "r") as src, zipfile.ZipFile(zp, "w") as dst:
        for name in src.namelist():
            data = src.read(name)
            if name == "accelerometer.csv":
                data = (
                    b"relative_ms,sensor_timestamp_ns,elapsed_realtime_ms,wall_clock_ms,x_mps2,y_mps2,z_mps2,magnitude_mps2,accuracy\n"
                    b"0,0,0,1000,0,9.8,0,9.8,3\n"
                    b"40,40000000,40,1040,0,9.8,0,9.8,3\n"
                    b"20,20000000,20,1020,0,9.8,0,9.8,3\n"
                )
            dst.writestr(name, data)
    ds = load_dataset(zp, strict_timestamps=False)
    assert ds.quality["accelerometer"]["non_monotonic_count"] == 1
    with pytest.raises(DatasetValidationError, match="Non-monotonic"):
        load_dataset(zp, strict_timestamps=True)


def test_count_and_event_benchmarks() -> None:
    m = compute_count_metrics(detected_steps=102, ground_truth_steps=100, processing_time_ms=1.5)
    assert m["signed_error"] == 2
    assert m["absolute_error"] == 2
    assert m["absolute_percentage_error"] == 2.0

    z = compute_count_metrics(detected_steps=3, ground_truth_steps=0)
    assert z["absolute_percentage_error"] is None
    assert z["false_steps_on_zero_gt"] == 3

    agg = aggregate_benchmarks([m, z])
    assert agg["total_false_steps_on_zero_gt"] == 3
    assert agg["mean_absolute_percentage_error"] == 2.0

    ev = match_step_events([500.0, 1020.0, 1550.0, 4000.0], [510.0, 1000.0, 1540.0], tolerance_ms=100.0)
    assert ev["true_positives"] == 3
    assert ev["false_positives"] == 1
    assert ev["false_negatives"] == 0
    assert ev["precision"] == 0.75
    assert ev["recall"] == 1.0

    with pytest.raises(ValueError, match="timestamped ground truth"):
        match_step_events([500.0], [], tolerance_ms=250.0)


def test_js_python_baseline_parity() -> None:
    fixture_path = PROJECT_ROOT / "tests" / "fixtures" / "baseline_parity_fixture.json"
    assert fixture_path.exists(), "Run JS parity fixture generator first."
    fixture = json.loads(fixture_path.read_text())

    for case in fixture["cases"]:
        det = BaselineEmaStepDetector()
        py_events = []
        for idx, s in enumerate(case["samples"]):
            res = det.process_sample(s["x"], s["y"], s["z"], s["timestampMs"])
            assert res["filtered"] == pytest.approx(case["expectedFiltered"][idx], abs=1e-9), (
                f"Filtered mismatch in case '{case['name']}' at sample {idx}"
            )
            py_events.extend(res["event_timestamps_ms"])

        assert det.accepted_step_count == case["expectedStepCount"], f"Step count mismatch in {case['name']}"
        assert py_events == case["expectedEventTimestampsMs"], f"Event timestamp mismatch in {case['name']}"


def test_synthetic_datasets_and_plot_generation(tmp_path: Path) -> None:
    paths = generate_all()
    assert len(paths) == 11
    det = BaselineEmaStepDetector()
    for p in paths:
        ds = load_dataset(p)
        assert ds.synthetic is True
        res = det.run(ds.accelerometer, ds.gyroscope, ds.metadata)
        assert res.step_count >= 0

    reg_ds = load_dataset(RESEARCH_ROOT / "datasets" / "processed" / "synthetic" / "regular_walking.zip")
    reg_res = det.run(reg_ds.accelerometer, reg_ds.gyroscope, reg_ds.metadata)
    assert reg_res.step_count > 10
    out_png = plot_recording_analysis(reg_ds, reg_res, tmp_path / "regular_walking.png")
    assert out_png.exists() and out_png.stat().st_size > 10000
