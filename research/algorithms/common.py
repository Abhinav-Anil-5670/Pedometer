"""Lightweight bounded-memory streaming primitives shared by DSP algorithms.

Zero dependency on plotting or dataset loading.
"""

from __future__ import annotations

import math
from collections import deque
from typing import Iterable

MAX_PLAUSIBLE_ACCEL_MPS2 = 80.0
MAD_SCALE_NORMAL = 1.4826


def is_valid_vector(x: float, y: float, z: float, timestamp_ms: float) -> bool:
    return (
        isinstance(x, (int, float))
        and isinstance(y, (int, float))
        and isinstance(z, (int, float))
        and isinstance(timestamp_ms, (int, float))
        and math.isfinite(x)
        and math.isfinite(y)
        and math.isfinite(z)
        and math.isfinite(timestamp_ms)
    )


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def effective_alpha(base_alpha: float, dt_ms: float, nominal_dt_ms: float) -> float:
    """Timestamp-aware EMA decay factor for irregular sampling intervals."""
    if dt_ms <= 0 or nominal_dt_ms <= 0:
        return base_alpha
    ratio = clamp(dt_ms / nominal_dt_ms, 0.25, 4.0)
    return math.pow(base_alpha, ratio)


def median(values: Iterable[float]) -> float:
    s = sorted(values)
    n = len(s)
    if n == 0:
        return 0.0
    mid = n // 2
    if n % 2 == 1:
        return float(s[mid])
    return 0.5 * (float(s[mid - 1]) + float(s[mid]))


def robust_mad(values: Iterable[float]) -> tuple[float, float]:
    """Returns (median, scaled_mad) where scaled_mad ≈ std for Gaussian noise."""
    s = list(values)
    if not s:
        return 0.0, 0.0
    med = median(s)
    devs = [abs(v - med) for v in s]
    return med, MAD_SCALE_NORMAL * median(devs)


def estimate_sampling_hz(df, default_hz: float = 50.0) -> float:
    """Estimates median sampling rate from a DataFrame with 'relative_ms'."""
    if df is None or len(df) < 2 or "relative_ms" not in df.columns:
        return default_hz
    ts = [float(v) for v in df["relative_ms"].to_numpy()]
    diffs = [ts[i] - ts[i - 1] for i in range(1, len(ts)) if ts[i] > ts[i - 1]]
    if not diffs:
        return default_hz
    med_dt = median(diffs)
    if med_dt <= 0:
        return default_hz
    return clamp(1000.0 / med_dt, 5.0, 400.0)


class FloatRingBuffer:
    """Fixed-capacity ring buffer providing bounded O(capacity) memory."""

    def __init__(self, capacity: int) -> None:
        if capacity < 1:
            raise ValueError("capacity must be >= 1")
        self.capacity = int(capacity)
        self._buf: deque[float] = deque(maxlen=self.capacity)

    def append(self, value: float) -> None:
        self._buf.append(float(value))

    def clear(self) -> None:
        self._buf.clear()

    def values(self) -> list[float]:
        return list(self._buf)

    def __len__(self) -> int:
        return len(self._buf)

    def __getitem__(self, idx: int) -> float:
        return self._buf[idx]

    @property
    def estimated_bytes(self) -> int:
        # Approximate Python float + deque pointer overhead (~32 bytes/entry)
        return self.capacity * 32
