"""Wrapper for evaluating Android hardware step counter/detector outputs.

IMPORTANT: Hardware step counts are evaluated as a benchmarked source — they
must NEVER be treated as ground truth.
"""

from __future__ import annotations

import pandas as pd


def evaluate_hardware_counter(counter_df: pd.DataFrame) -> dict[str, int | None]:
    if counter_df is None or counter_df.empty or "cumulative_steps" not in counter_df.columns:
        return {"event_count": 0, "step_delta": None}
    vals = pd.to_numeric(counter_df["cumulative_steps"], errors="coerce").dropna().to_numpy()
    if vals.size == 0:
        return {"event_count": 0, "step_delta": None}
    delta = int(vals[-1] - vals[0]) if vals[-1] >= vals[0] else None
    return {"event_count": int(vals.size), "step_delta": delta}


def extract_hardware_detector_timestamps(detector_df: pd.DataFrame | None) -> list[float]:
    if detector_df is None or detector_df.empty or "relative_ms" not in detector_df.columns:
        return []
    vals = pd.to_numeric(detector_df["relative_ms"], errors="coerce").dropna().to_numpy(dtype=float)
    return [float(v) for v in sorted(vals)]
