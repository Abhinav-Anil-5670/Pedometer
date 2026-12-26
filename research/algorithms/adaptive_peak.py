"""Algorithm A — Streaming Adaptive Peak Detection.

Uses orientation-independent acceleration magnitude, dynamic gravity EMA,
rolling robust statistics (median + scaled MAD), peak-to-valley amplitude,
local prominence, hysteresis release, adaptive refractory period, and dynamic
cadence estimation.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Any

import pandas as pd

from algorithms.base import AlgorithmResult, StepAlgorithm
from algorithms.common import (
    MAX_PLAUSIBLE_ACCEL_MPS2,
    FloatRingBuffer,
    clamp,
    effective_alpha,
    is_valid_vector,
    median,
    robust_mad,
)


@dataclass(frozen=True)
class AdaptivePeakConfig:
    sampling_rate_hz: float = 50.0
    gravity_alpha: float = 0.90
    smoothing_alpha: float = 0.35
    stats_window_seconds: float = 2.0
    mad_multiplier: float = 1.65
    min_threshold_mps2: float = 0.72
    max_threshold_mps2: float = 3.20
    min_prominence_mps2: float = 0.65
    min_peak_to_valley_mps2: float = 0.95
    hysteresis_ratio: float = 0.45
    min_refractory_ms: float = 280.0
    max_refractory_ms: float = 520.0
    refractory_cadence_fraction: float = 0.55
    max_bout_interval_ms: float = 2200.0
    max_sample_gap_ms: float = 5000.0
    confirmation_steps_required: int = 2
    max_plausible_accel_mps2: float = MAX_PLAUSIBLE_ACCEL_MPS2

    def validate(self) -> None:
        if self.sampling_rate_hz <= 0:
            raise ValueError("sampling_rate_hz must be > 0")
        if not (0.0 < self.gravity_alpha < 1.0):
            raise ValueError("gravity_alpha must be in (0, 1)")
        if not (0.0 < self.smoothing_alpha <= 1.0):
            raise ValueError("smoothing_alpha must be in (0, 1]")
        if self.min_threshold_mps2 <= 0 or self.max_threshold_mps2 < self.min_threshold_mps2:
            raise ValueError("invalid threshold bounds")
        if self.min_refractory_ms <= 0 or self.max_refractory_ms < self.min_refractory_ms:
            raise ValueError("invalid refractory bounds")
        if self.confirmation_steps_required < 1:
            raise ValueError("confirmation_steps_required must be >= 1")


class AdaptivePeakDetector(StepAlgorithm):
    """Streaming causal adaptive peak detector (Algorithm A)."""

    algorithm_id = "adaptive_peak"
    streaming_compatible = True

    def __init__(self, config: AdaptivePeakConfig | None = None) -> None:
        self.config = config or AdaptivePeakConfig()
        self.config.validate()
        self._window_len = max(15, int(round(self.config.stats_window_seconds * self.config.sampling_rate_hz)))
        self._signal_buf = FloatRingBuffer(self._window_len)
        self._interval_buf = FloatRingBuffer(8)
        self.reset()

    def reset(self) -> None:
        self._signal_buf.clear()
        self._interval_buf.clear()
        self.gravity_estimate: float | None = None
        self.smoothed_dynamic: float = 0.0
        self.prev_smoothed: float = 0.0
        self.prev_prev_smoothed: float = 0.0
        self.last_timestamp_ms: float | None = None
        self.last_peak_ts_ms: float | None = None
        self.valley_since_peak: float = 0.0
        self.last_valley: float = 0.0
        self.armed: bool = True
        self.pending_peaks: list[tuple[float, float]] = []  # (peak_ts, confirm_ts)
        self.bout_active: bool = False
        self.accepted_step_count: int = 0
        self.rejected_sample_count: int = 0
        self.candidate_log: list[dict[str, Any]] = []
        self.latencies_ms: list[float] = []
        self.current_threshold: float = self.config.min_threshold_mps2
        self.current_cadence_spm: float = 0.0
        self.current_refractory_ms: float = self.config.min_refractory_ms

    @property
    def estimated_state_bytes(self) -> int:
        return self._signal_buf.estimated_bytes + self._interval_buf.estimated_bytes + 512

    def _compute_adaptive_threshold(self) -> float:
        if len(self._signal_buf) < 10:
            return self.config.min_threshold_mps2
        med, scaled_mad = robust_mad(self._signal_buf.values())
        raw = med + self.config.mad_multiplier * scaled_mad
        return clamp(raw, self.config.min_threshold_mps2, self.config.max_threshold_mps2)

    def _update_cadence_and_refractory(self) -> None:
        if len(self._interval_buf) == 0:
            self.current_cadence_spm = 0.0
            self.current_refractory_ms = self.config.min_refractory_ms
            return
        med_dt = median(self._interval_buf.values())
        if med_dt > 0:
            self.current_cadence_spm = 60000.0 / med_dt
            self.current_refractory_ms = clamp(
                med_dt * self.config.refractory_cadence_fraction,
                self.config.min_refractory_ms,
                self.config.max_refractory_ms,
            )

    def process_sample(self, x: float, y: float, z: float, timestamp_ms: float) -> dict[str, Any]:
        if not is_valid_vector(x, y, z, timestamp_ms):
            self.rejected_sample_count += 1
            return {"accepted": [], "rejected": True, "reason": "invalid_sample"}

        mag = math.sqrt(x * x + y * y + z * z)
        if not math.isfinite(mag) or mag > self.config.max_plausible_accel_mps2:
            self.rejected_sample_count += 1
            return {"accepted": [], "rejected": True, "reason": "implausible_magnitude"}

        if self.last_timestamp_ms is not None and timestamp_ms <= self.last_timestamp_ms:
            self.rejected_sample_count += 1
            return {"accepted": [], "rejected": True, "reason": "non_monotonic_timestamp"}

        nominal_dt = 1000.0 / self.config.sampling_rate_hz
        dt_ms = nominal_dt
        if self.last_timestamp_ms is not None:
            dt_ms = timestamp_ms - self.last_timestamp_ms
            if dt_ms > self.config.max_sample_gap_ms:
                self.gravity_estimate = mag
                self.smoothed_dynamic = 0.0
                self.prev_smoothed = 0.0
                self.prev_prev_smoothed = 0.0
                self._signal_buf.clear()
                self._interval_buf.clear()
                self.pending_peaks.clear()
                self.bout_active = False
                self.armed = True
                self.valley_since_peak = 0.0
                self.last_valley = 0.0
                self.last_peak_ts_ms = None

        self.last_timestamp_ms = timestamp_ms
        g_alpha = effective_alpha(self.config.gravity_alpha, dt_ms, nominal_dt)
        if self.gravity_estimate is None:
            self.gravity_estimate = mag
        else:
            self.gravity_estimate = g_alpha * self.gravity_estimate + (1.0 - g_alpha) * mag

        dyn = mag - self.gravity_estimate
        s_alpha = effective_alpha(self.config.smoothing_alpha, dt_ms, nominal_dt)
        self.prev_prev_smoothed = self.prev_smoothed
        self.prev_smoothed = self.smoothed_dynamic
        self.smoothed_dynamic = s_alpha * dyn + (1.0 - s_alpha) * self.smoothed_dynamic

        self._signal_buf.append(self.smoothed_dynamic)
        self.current_threshold = self._compute_adaptive_threshold()

        if self.smoothed_dynamic < self.valley_since_peak:
            self.valley_since_peak = self.smoothed_dynamic

        hysteresis_low = self.current_threshold * self.config.hysteresis_ratio
        if not self.armed and self.prev_smoothed < hysteresis_low:
            self.armed = True
            self.last_valley = self.valley_since_peak

        # Expire inactive bout
        if (
            self.last_peak_ts_ms is not None
            and timestamp_ms - self.last_peak_ts_ms > self.config.max_bout_interval_ms
        ):
            if self.pending_peaks and not self.bout_active:
                for p_ts, _ in self.pending_peaks:
                    self.candidate_log.append(
                        {"t_ms": p_ts, "accepted": False, "reason": "unconfirmed_bout_expired"}
                    )
            self.pending_peaks.clear()
            self.bout_active = False
            self._interval_buf.clear()
            self.current_cadence_spm = 0.0

        is_peak = (
            self.armed
            and self.prev_smoothed >= self.current_threshold
            and self.prev_smoothed > self.prev_prev_smoothed
            and self.prev_smoothed >= self.smoothed_dynamic
        )

        out = {
            "magnitude": mag,
            "gravity": self.gravity_estimate,
            "filtered": self.smoothed_dynamic,
            "threshold": self.current_threshold,
            "cadence_spm": self.current_cadence_spm,
            "accepted": [],
            "rejected": False,
            "reason": None,
        }

        if not is_peak:
            return out

        peak_ts = timestamp_ms - dt_ms
        peak_val = self.prev_smoothed
        recent_min = min(self._signal_buf.values()[-15:]) if len(self._signal_buf) >= 5 else self.last_valley
        prominence = peak_val - recent_min
        peak_to_valley = peak_val - self.valley_since_peak

        if prominence < self.config.min_prominence_mps2:
            self.candidate_log.append({"t_ms": peak_ts, "accepted": False, "reason": "low_prominence", "val": round(peak_val, 3)})
            out["reason"] = "low_prominence"
            return out

        if peak_to_valley < self.config.min_peak_to_valley_mps2:
            self.candidate_log.append({"t_ms": peak_ts, "accepted": False, "reason": "low_peak_to_valley", "val": round(peak_val, 3)})
            out["reason"] = "low_peak_to_valley"
            return out

        if self.last_peak_ts_ms is not None and (peak_ts - self.last_peak_ts_ms) < self.current_refractory_ms:
            self.candidate_log.append({"t_ms": peak_ts, "accepted": False, "reason": "below_adaptive_refractory", "val": round(peak_val, 3)})
            out["reason"] = "below_adaptive_refractory"
            return out

        if self.last_peak_ts_ms is not None:
            interval = peak_ts - self.last_peak_ts_ms
            if interval <= self.config.max_bout_interval_ms:
                self._interval_buf.append(interval)
                self._update_cadence_and_refractory()

        self.last_peak_ts_ms = peak_ts
        self.armed = False
        self.valley_since_peak = self.smoothed_dynamic

        if self.bout_active:
            self.accepted_step_count += 1
            self.latencies_ms.append(timestamp_ms - peak_ts)
            self.candidate_log.append({"t_ms": peak_ts, "accepted": True, "reason": "accepted_confirmed", "val": round(peak_val, 3)})
            out["accepted"] = [peak_ts]
            return out

        self.pending_peaks.append((peak_ts, timestamp_ms))
        if len(self.pending_peaks) >= self.config.confirmation_steps_required:
            self.bout_active = True
            flushed = []
            for p_ts, _ in self.pending_peaks:
                self.accepted_step_count += 1
                self.latencies_ms.append(timestamp_ms - p_ts)
                self.candidate_log.append({"t_ms": p_ts, "accepted": True, "reason": "accepted_retrospective", "val": round(peak_val, 3)})
                flushed.append(p_ts)
            self.pending_peaks.clear()
            out["accepted"] = flushed
        else:
            out["reason"] = "provisional_pending"
        return out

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
            res = self.process_sample(float(row.x_mps2), float(row.y_mps2), float(row.z_mps2), ts)
            if res.get("accepted"):
                events.extend(res["accepted"])
            if not res.get("rejected"):
                trace_rows.append(
                    {
                        "relative_ms": ts,
                        "magnitude_mps2": res["magnitude"],
                        "gravity_mps2": res["gravity"],
                        "filtered_mps2": res["filtered"],
                        "threshold_mps2": res["threshold"],
                        "cadence_spm": res["cadence_spm"],
                    }
                )

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        mean_lat = sum(self.latencies_ms) / len(self.latencies_ms) if self.latencies_ms else None
        # Cap stored candidate log memory in result summary to bounded view
        return AlgorithmResult(
            algorithm_id=self.algorithm_id,
            step_count=self.accepted_step_count,
            step_timestamps_ms=events,
            processing_time_ms=round(elapsed_ms, 3),
            trace=pd.DataFrame(trace_rows),
            candidates=list(self.candidate_log[-200:]),
            streaming_compatible=True,
            estimated_state_bytes=self.estimated_state_bytes,
            mean_detection_latency_ms=round(mean_lat, 2) if mean_lat is not None else None,
            diagnostics={
                "rejected_sample_count": self.rejected_sample_count,
                "candidate_count": len(self.candidate_log),
                "rejected_candidate_count": sum(1 for c in self.candidate_log if not c["accepted"]),
                "final_threshold_mps2": round(self.current_threshold, 3),
                "final_cadence_spm": round(self.current_cadence_spm, 1),
            },
        )
