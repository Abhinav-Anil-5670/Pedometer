"""Dataset import, schema validation, quality analysis, and stream sync."""

from __future__ import annotations

import io
import json
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

SUPPORTED_SCHEMA = "pedometer.research.v1"
EXPECTED_UNITS = {
    "accelerometer": "m/s^2",
    "gyroscope": "rad/s",
    "relativeTimestamp": "ms",
}
REQUIRED_ACCEL_COLS = [
    "relative_ms",
    "x_mps2",
    "y_mps2",
    "z_mps2",
    "magnitude_mps2",
]
REQUIRED_GYRO_COLS = [
    "relative_ms",
    "x_rads",
    "y_rads",
    "z_rads",
    "magnitude_rads",
]
REQUIRED_COUNTER_COLS = [
    "relative_ms",
    "cumulative_steps",
]


class DatasetValidationError(ValueError):
    """Raised when an imported research dataset violates schema or integrity rules."""


@dataclass
class StreamQuality:
    sample_count: int
    duplicate_timestamp_count: int
    non_monotonic_count: int
    missing_value_count: int
    gap_count: int
    max_gap_ms: float
    measured_sampling_hz: float
    duration_ms: float


@dataclass
class ResearchDataset:
    source_path: str
    metadata: dict[str, Any]
    ground_truth: dict[str, Any]
    summary: dict[str, Any] | None
    accelerometer: pd.DataFrame
    gyroscope: pd.DataFrame | None
    hardware_step_counter: pd.DataFrame
    hardware_step_detector: pd.DataFrame | None
    software_step_events: pd.DataFrame
    quality: dict[str, Any] = field(default_factory=dict)

    @property
    def recording_id(self) -> str:
        return str(self.metadata.get("recordingId", "unknown"))

    @property
    def synthetic(self) -> bool:
        return bool(self.metadata.get("synthetic", False))

    @property
    def requested_hz(self) -> float:
        return float(self.metadata.get("requestedSamplingHz", 50.0))


def _read_member_bytes(source: Path, zf: zipfile.ZipFile | None, name: str) -> bytes | None:
    if zf is not None:
        if name not in zf.namelist():
            return None
        return zf.read(name)
    file_path = source / name
    if not file_path.exists():
        return None
    return file_path.read_bytes()


def _parse_json(raw: bytes | None, label: str, required: bool = True) -> dict[str, Any] | None:
    if raw is None:
        if required:
            raise DatasetValidationError(f"Missing required JSON file: {label}")
        return None
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise DatasetValidationError(f"Invalid JSON in {label}: {exc}") from exc
    if not isinstance(data, dict):
        raise DatasetValidationError(f"{label} must contain a JSON object.")
    return data


def _parse_csv(
    raw: bytes | None,
    label: str,
    required_cols: list[str],
    required: bool = True,
) -> pd.DataFrame | None:
    if raw is None:
        if required:
            raise DatasetValidationError(f"Missing required CSV file: {label}")
        return None
    text = raw.decode("utf-8").strip()
    if not text:
        if required:
            raise DatasetValidationError(f"Empty required CSV file: {label}")
        return None
    try:
        df = pd.read_csv(io.StringIO(text))
    except Exception as exc:
        raise DatasetValidationError(f"Invalid CSV in {label}: {exc}") from exc
    missing = [c for c in required_cols if c not in df.columns]
    if missing:
        raise DatasetValidationError(f"{label} is missing required columns: {missing}")
    return df


def analyze_stream_quality(
    df: pd.DataFrame,
    requested_hz: float,
    gap_multiplier: float = 2.5,
) -> StreamQuality:
    if df.empty or "relative_ms" not in df.columns:
        return StreamQuality(0, 0, 0, int(df.isna().sum().sum()), 0, 0.0, 0.0, 0.0)

    ts = pd.to_numeric(df["relative_ms"], errors="coerce").to_numpy(dtype=float)
    missing_values = int(df.isna().sum().sum())
    valid_ts = ts[np.isfinite(ts)]
    if valid_ts.size == 0:
        return StreamQuality(len(df), 0, 0, missing_values, 0, 0.0, 0.0, 0.0)

    diffs = np.diff(valid_ts)
    dup_count = int(np.sum(diffs == 0))
    non_mono_count = int(np.sum(diffs < 0))
    pos_diffs = diffs[diffs > 0]

    expected_period_ms = 1000.0 / requested_hz if requested_hz > 0 else 20.0
    gap_threshold_ms = expected_period_ms * gap_multiplier
    gap_count = int(np.sum(pos_diffs > gap_threshold_ms))
    max_gap_ms = float(np.max(pos_diffs)) if pos_diffs.size > 0 else 0.0

    duration_ms = float(valid_ts[-1] - valid_ts[0]) if valid_ts.size >= 2 else 0.0
    if valid_ts.size >= 2 and duration_ms > 0 and non_mono_count == 0:
        measured_hz = float((valid_ts.size - 1) / (duration_ms / 1000.0))
    elif pos_diffs.size > 0:
        measured_hz = float(1000.0 / np.median(pos_diffs))
    else:
        measured_hz = 0.0

    return StreamQuality(
        sample_count=len(df),
        duplicate_timestamp_count=dup_count,
        non_monotonic_count=non_mono_count,
        missing_value_count=missing_values,
        gap_count=gap_count,
        max_gap_ms=round(max_gap_ms, 3),
        measured_sampling_hz=round(measured_hz, 2),
        duration_ms=round(duration_ms, 3),
    )


def validate_metadata(metadata: dict[str, Any]) -> None:
    schema = metadata.get("datasetSchema")
    if schema != SUPPORTED_SCHEMA:
        raise DatasetValidationError(
            f"Unsupported dataset schema '{schema}'; expected '{SUPPORTED_SCHEMA}'."
        )
    units = metadata.get("units")
    if not isinstance(units, dict):
        raise DatasetValidationError("metadata.json is missing required 'units' object.")
    for key, expected in EXPECTED_UNITS.items():
        actual = units.get(key)
        if actual != expected:
            raise DatasetValidationError(
                f"Invalid unit for '{key}': got '{actual}', expected '{expected}'."
            )
    req_hz = metadata.get("requestedSamplingHz")
    if not isinstance(req_hz, (int, float)) or req_hz <= 0:
        raise DatasetValidationError("metadata.json must specify positive 'requestedSamplingHz'.")


def load_dataset(path: str | Path, strict_timestamps: bool = False) -> ResearchDataset:
    """Loads and validates a research dataset from a ZIP bundle or directory."""
    source = Path(path)
    if not source.exists():
        raise DatasetValidationError(f"Dataset path does not exist: {source}")

    zf: zipfile.ZipFile | None = None
    try:
        if source.is_file() and source.suffix.lower() == ".zip":
            try:
                zf = zipfile.ZipFile(source, "r")
            except zipfile.BadZipFile as exc:
                raise DatasetValidationError(f"Corrupt ZIP bundle: {exc}") from exc
        elif not source.is_dir():
            raise DatasetValidationError(f"Dataset must be a .zip file or directory: {source}")

        metadata = _parse_json(_read_member_bytes(source, zf, "metadata.json"), "metadata.json")
        assert metadata is not None
        validate_metadata(metadata)

        ground_truth = _parse_json(
            _read_member_bytes(source, zf, "ground_truth.json"), "ground_truth.json"
        )
        assert ground_truth is not None

        summary = _parse_json(
            _read_member_bytes(source, zf, "recording_summary.json"),
            "recording_summary.json",
            required=False,
        )

        accel = _parse_csv(
            _read_member_bytes(source, zf, "accelerometer.csv"),
            "accelerometer.csv",
            REQUIRED_ACCEL_COLS,
            required=True,
        )
        assert accel is not None

        gyro = _parse_csv(
            _read_member_bytes(source, zf, "gyroscope.csv"),
            "gyroscope.csv",
            REQUIRED_GYRO_COLS,
            required=False,
        )

        counter = _parse_csv(
            _read_member_bytes(source, zf, "hardware_step_counter.csv"),
            "hardware_step_counter.csv",
            REQUIRED_COUNTER_COLS,
            required=True,
        )
        assert counter is not None

        detector = _parse_csv(
            _read_member_bytes(source, zf, "hardware_step_detector.csv"),
            "hardware_step_detector.csv",
            ["relative_ms"],
            required=False,
        )

        sw_events = _parse_csv(
            _read_member_bytes(source, zf, "software_step_events.csv"),
            "software_step_events.csv",
            ["relative_ms"],
            required=True,
        )
        assert sw_events is not None
    finally:
        if zf is not None:
            zf.close()

    req_hz = float(metadata["requestedSamplingHz"])
    accel_q = analyze_stream_quality(accel, req_hz)
    gyro_q = analyze_stream_quality(gyro, req_hz) if gyro is not None else None

    if strict_timestamps and (accel_q.non_monotonic_count > 0 or accel_q.duplicate_timestamp_count > 0):
        raise DatasetValidationError(
            f"Non-monotonic ({accel_q.non_monotonic_count}) or duplicate "
            f"({accel_q.duplicate_timestamp_count}) accelerometer timestamps detected."
        )

    quality = {
        "accelerometer": accel_q.__dict__,
        "gyroscope": gyro_q.__dict__ if gyro_q is not None else None,
        "hasGyroscope": gyro is not None and len(gyro) > 0,
        "hasStepCounter": len(counter) > 0,
        "hasStepDetector": detector is not None and len(detector) > 0,
        "isValid": accel_q.sample_count > 0 and accel_q.non_monotonic_count == 0,
    }

    return ResearchDataset(
        source_path=str(source),
        metadata=metadata,
        ground_truth=ground_truth,
        summary=summary,
        accelerometer=accel,
        gyroscope=gyro,
        hardware_step_counter=counter,
        hardware_step_detector=detector,
        software_step_events=sw_events,
        quality=quality,
    )


def synchronize_gyro_to_accel(dataset: ResearchDataset) -> pd.DataFrame:
    """Produces a separate derived DataFrame aligning gyroscope samples to accelerometer timestamps.

    Raw dataset frames are never mutated.
    """
    accel = dataset.accelerometer.sort_values("relative_ms").reset_index(drop=True).copy()
    accel["relative_ms"] = pd.to_numeric(accel["relative_ms"], errors="coerce").astype("float64")
    if dataset.gyroscope is None or dataset.gyroscope.empty:
        accel["gyro_magnitude_rads"] = np.nan
        return accel

    gyro = dataset.gyroscope.sort_values("relative_ms").reset_index(drop=True).copy()
    gyro["relative_ms"] = pd.to_numeric(gyro["relative_ms"], errors="coerce").astype("float64")
    merged = pd.merge_asof(
        accel,
        gyro[["relative_ms", "x_rads", "y_rads", "z_rads", "magnitude_rads"]].rename(
            columns={
                "x_rads": "gyro_x_rads",
                "y_rads": "gyro_y_rads",
                "z_rads": "gyro_z_rads",
                "magnitude_rads": "gyro_magnitude_rads",
            }
        ),
        on="relative_ms",
        direction="nearest",
        tolerance=25.0,
    )
    return merged


def resample_accelerometer_uniform(
    accel_df: pd.DataFrame, target_hz: float = 50.0
) -> pd.DataFrame:
    """Creates a separate uniformly resampled accelerometer DataFrame via linear interpolation."""
    if accel_df.empty or len(accel_df) < 2:
        return accel_df.copy()
    clean = accel_df.drop_duplicates(subset=["relative_ms"]).sort_values("relative_ms")
    t = clean["relative_ms"].to_numpy(dtype=float)
    step_ms = 1000.0 / target_hz
    t_new = np.arange(t[0], t[-1] + step_ms * 0.5, step_ms)
    out = pd.DataFrame({"relative_ms": t_new})
    for col in ("x_mps2", "y_mps2", "z_mps2"):
        out[col] = np.interp(t_new, t, clean[col].to_numpy(dtype=float))
    out["magnitude_mps2"] = np.sqrt(out["x_mps2"] ** 2 + out["y_mps2"] ** 2 + out["z_mps2"] ** 2)
    return out
