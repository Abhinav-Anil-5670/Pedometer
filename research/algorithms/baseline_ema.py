"""Faithful Python reference implementation of the existing JS baseline detector.

Mirrors `src/engine/sensors/accelerometerFallback.js` (`AccelerometerStepDetector`)
and `src/constants/tracking.js` (`ACCELEROMETER_CONFIG`).
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Any

import pandas as pd

from algorithms.base import AlgorithmResult, StepAlgorithm


@dataclass(frozen=True)
class BaselineEmaConfig:
    update_interval_ms: float = 20.0
    gravity_alpha: float = 0.9
    smoothing_alpha: float = 0.35
    peak_threshold_mps2: float = 1.45
    hysteresis_ratio: float = 0.5
    min_step_interval_ms: float = 280.0
    max_bout_interval_ms: float = 2000.0
    confirmation_steps_required: int = 3
    max_plausible_accel_mps2: float = 80.0
    max_sample_gap_ms: float = 5000.0
    standard_gravity_mps2: float = 9.80665


class BaselineEmaStepDetector(StepAlgorithm):
    """Direct port of AccelerometerStepDetector for deterministic JS↔Python parity."""

    algorithm_id = "baseline_ema"

    def __init__(self, config: BaselineEmaConfig | None = None) -> None:
        self.config = config or BaselineEmaConfig()
        self.reset()

    def reset(self) -> None:
        self.gravity_estimate: float | None = None
        self.smoothed_dynamic: float = 0.0
        self.prev_smoothed: float = 0.0
        self.prev_prev_smoothed: float = 0.0
        self.last_timestamp_ms: float | None = None
        self.last_peak_timestamp_ms: float | None = None
        self.armed: bool = True
        self.pending_peaks: list[float] = []
        self.bout_active: bool = False
        self.step_sequence: int = 0
        self.sample_count: int = 0
        self.rejected_sample_count: int = 0
        self.detected_peak_count: int = 0
        self.accepted_step_count: int = 0
        self.rejected_peak_count: int = 0
        self.rejected_candidates: list[dict[str, Any]] = []

    def process_sample(
        self, x: float, y: float, z: float, timestamp_ms: float
    ) -> dict[str, Any]:
        if not (
            isinstance(x, (int, float))
            and isinstance(y, (int, float))
            and isinstance(z, (int, float))
            and isinstance(timestamp_ms, (int, float))
            and math.isfinite(x)
            and math.isfinite(y)
            and math.isfinite(z)
            and math.isfinite(timestamp_ms)
        ):
            self.rejected_sample_count += 1
            return {
                "accepted_steps": 0,
                "event_timestamps_ms": [],
                "rejected": True,
                "reason": "invalid_sample_values",
                "magnitude": None,
                "gravity": self.gravity_estimate,
                "filtered": self.smoothed_dynamic,
            }

        magnitude = math.sqrt(x * x + y * y + z * z)
        if not math.isfinite(magnitude) or magnitude > self.config.max_plausible_accel_mps2:
            self.rejected_sample_count += 1
            return {
                "accepted_steps": 0,
                "event_timestamps_ms": [],
                "rejected": True,
                "reason": "implausible_magnitude",
                "magnitude": magnitude,
                "gravity": self.gravity_estimate,
                "filtered": self.smoothed_dynamic,
            }

        if self.last_timestamp_ms is not None and timestamp_ms <= self.last_timestamp_ms:
            self.rejected_sample_count += 1
            return {
                "accepted_steps": 0,
                "event_timestamps_ms": [],
                "rejected": True,
                "reason": "non_monotonic_timestamp",
                "magnitude": magnitude,
                "gravity": self.gravity_estimate,
                "filtered": self.smoothed_dynamic,
            }

        dt_ms = self.config.update_interval_ms
        if self.last_timestamp_ms is not None:
            dt_ms = timestamp_ms - self.last_timestamp_ms
            if dt_ms > self.config.max_sample_gap_ms:
                self.gravity_estimate = magnitude
                self.smoothed_dynamic = 0.0
                self.prev_smoothed = 0.0
                self.prev_prev_smoothed = 0.0
                self.pending_peaks = []
                self.bout_active = False
                self.armed = True

        self.last_timestamp_ms = timestamp_ms
        self.sample_count += 1

        nominal_dt = self.config.update_interval_ms
        if dt_ms > 0:
            exponent = max(0.25, min(4.0, dt_ms / nominal_dt))
            gravity_alpha = math.pow(self.config.gravity_alpha, exponent)
        else:
            gravity_alpha = self.config.gravity_alpha

        if self.gravity_estimate is None:
            self.gravity_estimate = magnitude
        else:
            self.gravity_estimate = (
                gravity_alpha * self.gravity_estimate + (1.0 - gravity_alpha) * magnitude
            )

        dynamic_linear = magnitude - self.gravity_estimate
        s_alpha = self.config.smoothing_alpha
        self.prev_prev_smoothed = self.prev_smoothed
        self.prev_smoothed = self.smoothed_dynamic
        self.smoothed_dynamic = (
            s_alpha * dynamic_linear + (1.0 - s_alpha) * self.smoothed_dynamic
        )

        threshold = self.config.peak_threshold_mps2
        hysteresis_low = threshold * self.config.hysteresis_ratio

        if not self.armed and self.prev_smoothed < hysteresis_low:
            self.armed = True

        if (
            self.last_peak_timestamp_ms is not None
            and timestamp_ms - self.last_peak_timestamp_ms > self.config.max_bout_interval_ms
        ):
            if self.pending_peaks and not self.bout_active:
                self.rejected_peak_count += len(self.pending_peaks)
                for pending_ts in self.pending_peaks:
                    self.rejected_candidates.append(
                        {"t": pending_ts, "reason": "unconfirmed_short_bout_expired"}
                    )
            self.pending_peaks = []
            self.bout_active = False

        is_local_peak = (
            self.armed
            and self.prev_smoothed >= threshold
            and self.prev_smoothed > self.prev_prev_smoothed
            and self.prev_smoothed >= self.smoothed_dynamic
        )

        base_out = {
            "magnitude": magnitude,
            "gravity": self.gravity_estimate,
            "filtered": self.smoothed_dynamic,
        }

        if not is_local_peak:
            return {
                "accepted_steps": 0,
                "event_timestamps_ms": [],
                "rejected": False,
                "reason": None,
                **base_out,
            }

        peak_timestamp_ms = timestamp_ms - dt_ms
        self.detected_peak_count += 1

        if (
            self.last_peak_timestamp_ms is not None
            and peak_timestamp_ms - self.last_peak_timestamp_ms < self.config.min_step_interval_ms
        ):
            self.rejected_peak_count += 1
            self.rejected_candidates.append(
                {
                    "t": peak_timestamp_ms,
                    "reason": "below_min_step_interval",
                    "magnitude": self.prev_smoothed,
                }
            )
            return {
                "accepted_steps": 0,
                "event_timestamps_ms": [],
                "rejected": True,
                "reason": "below_min_step_interval",
                **base_out,
            }

        self.last_peak_timestamp_ms = peak_timestamp_ms
        self.armed = False

        if self.bout_active:
            self.step_sequence += 1
            self.accepted_step_count += 1
            return {
                "accepted_steps": 1,
                "event_timestamps_ms": [peak_timestamp_ms],
                "rejected": False,
                "reason": None,
                **base_out,
            }

        self.pending_peaks.append(peak_timestamp_ms)
        if len(self.pending_peaks) >= self.config.confirmation_steps_required:
            self.bout_active = True
            flushed = self.pending_peaks
            self.pending_peaks = []
            for _ in flushed:
                self.step_sequence += 1
                self.accepted_step_count += 1
            return {
                "accepted_steps": len(flushed),
                "event_timestamps_ms": flushed,
                "rejected": False,
                "reason": None,
                **base_out,
            }

        return {
            "accepted_steps": 0,
            "event_timestamps_ms": [],
            "rejected": False,
            "reason": "awaiting_bout_confirmation",
            **base_out,
        }

    def run(
        self,
        accelerometer: pd.DataFrame,
        gyroscope: pd.DataFrame | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> AlgorithmResult:
        self.reset()
        t0 = time.perf_counter()
        events: list[float] = []
        trace_rows: list[dict[str, float]] = []

        for row in accelerometer.itertuples(index=False):
            ts = float(row.relative_ms)
            x = float(row.x_mps2)
            y = float(row.y_mps2)
            z = float(row.z_mps2)
            res = self.process_sample(x, y, z, ts)
            if res["event_timestamps_ms"]:
                events.extend(res["event_timestamps_ms"])
            if not res["rejected"] or res["reason"] == "below_min_step_interval":
                trace_rows.append(
                    {
                        "relative_ms": ts,
                        "magnitude_mps2": float(res["magnitude"] or 0.0),
                        "gravity_mps2": float(res["gravity"] or 0.0),
                        "filtered_mps2": float(res["filtered"] or 0.0),
                    }
                )

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        trace = pd.DataFrame(trace_rows)
        return AlgorithmResult(
            algorithm_id=self.algorithm_id,
            step_count=self.accepted_step_count,
            step_timestamps_ms=events,
            processing_time_ms=round(elapsed_ms, 3),
            trace=trace,
            diagnostics={
                "sample_count": self.sample_count,
                "rejected_sample_count": self.rejected_sample_count,
                "detected_peak_count": self.detected_peak_count,
                "rejected_peak_count": self.rejected_peak_count,
                "threshold_mps2": self.config.peak_threshold_mps2,
                "hysteresis_mps2": self.config.peak_threshold_mps2 * self.config.hysteresis_ratio,
            },
        )
