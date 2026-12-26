"""Algorithm D — Lightweight Accelerometer + Gyroscope Fusion Detector.

Explores whether pairing linear acceleration with angular velocity helps
reject pure phone rotation, extreme shaking, and isolated handling spikes.
Gracefully degrades to accelerometer-only operation when no gyroscope is present.

Important honesty note:
Gyroscope magnitude alone cannot reliably distinguish walking from moderate
walking-frequency hand shaking. All heuristics here are experimental.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

from algorithms.base import AlgorithmResult, StepAlgorithm
from algorithms.common import (
    MAX_PLAUSIBLE_ACCEL_MPS2,
    FloatRingBuffer,
    clamp,
    effective_alpha,
    is_valid_vector,
    robust_mad,
)


@dataclass(frozen=True)
class FusionConfig:
    sampling_rate_hz: float = 50.0
    gravity_alpha: float = 0.90
    smoothing_alpha: float = 0.35
    stats_window_seconds: float = 1.5
    min_threshold_mps2: float = 0.72
    mad_multiplier: float = 1.55
    hysteresis_ratio: float = 0.45
    min_step_interval_ms: float = 280.0
    max_bout_interval_ms: float = 2200.0
    confirmation_steps_required: int = 2
    max_sample_gap_ms: float = 4000.0
    # Gyro-based discrimination thresholds (experimental defaults)
    pure_rotation_gyro_rms_rads: float = 1.2
    pure_rotation_max_accel_rms_mps2: float = 0.75
    extreme_shake_gyro_rms_rads: float = 5.5
    max_gyro_to_accel_ratio: float = 3.2
    # High-frequency accel shake rejection (peaks/sec above sprint ceiling)
    high_freq_crossing_rate_hz: float = 4.0


class AccelGyroFusionDetector(StepAlgorithm):
    """Streaming accel + optional gyro fusion step detector (Algorithm D)."""

    algorithm_id = "accel_gyro_fusion"
    streaming_compatible = True

    def __init__(self, config: FusionConfig | None = None) -> None:
        self.config = config or FusionConfig()
        self._win_len = max(15, int(round(self.config.stats_window_seconds * self.config.sampling_rate_hz)))
        self._accel_buf = FloatRingBuffer(self._win_len)
        self._gyro_buf = FloatRingBuffer(self._win_len)
        self.reset()

    def reset(self) -> None:
        self._accel_buf.clear()
        self._gyro_buf.clear()
        self.gravity_estimate: float | None = None
        self.smoothed: float = 0.0
        self.prev_smoothed: float = 0.0
        self.prev_prev_smoothed: float = 0.0
        self.last_gyro_mag: float = 0.0
        self.last_ts_ms: float | None = None
        self.last_peak_ts_ms: float | None = None
        self.armed: bool = True
        self.pending_peaks: list[float] = []
        self.bout_active: bool = False
        self.accepted_step_count: int = 0
        self.gyro_available: bool = False
        self.motion_label: str = "stationary"
        self.candidate_log: list[dict[str, Any]] = []
        self.latencies_ms: list[float] = []

    @property
    def estimated_state_bytes(self) -> int:
        return self._accel_buf.estimated_bytes + self._gyro_buf.estimated_bytes + 512

    def _classify_window(self) -> tuple[str, float]:
        if len(self._accel_buf) < 10:
            return "warming_up", 0.5
        a_arr = np.array(self._accel_buf.values(), dtype=float)
        a_rms = float(np.sqrt(np.mean(a_arr * a_arr)))
        if a_rms < 0.25:
            return "stationary", 0.0

        # Estimate zero-crossing half-rate as lightweight frequency proxy
        signs = np.sign(a_arr)
        crossings = int(np.sum(np.diff(signs) != 0))
        dur_s = len(a_arr) / self.config.sampling_rate_hz
        est_freq = (crossings / 2.0) / dur_s if dur_s > 0 else 0.0
        if est_freq > self.config.high_freq_crossing_rate_hz:
            return "high_freq_shake", 0.05

        if self.gyro_available and len(self._gyro_buf) >= 10:
            g_arr = np.array(self._gyro_buf.values(), dtype=float)
            g_rms = float(np.sqrt(np.mean(g_arr * g_arr)))
            ratio = g_rms / max(a_rms, 0.1)
            if g_rms >= self.config.pure_rotation_gyro_rms_rads and a_rms <= self.config.pure_rotation_max_accel_rms_mps2:
                return "pure_rotation", 0.05
            if g_rms >= self.config.extreme_shake_gyro_rms_rads:
                return "extreme_shake", 0.05
            if ratio > self.config.max_gyro_to_accel_ratio and g_rms > 1.8:
                return "rotation_dominant", 0.15
            return "walking_plausible", clamp(0.85 - 0.1 * max(0.0, ratio - 1.0), 0.35, 0.95)

        return "walking_plausible_accel_only", 0.70

    def process_sample(
        self,
        x: float,
        y: float,
        z: float,
        timestamp_ms: float,
        gx: float | None = None,
        gy: float | None = None,
        gz: float | None = None,
    ) -> dict[str, Any]:
        if not is_valid_vector(x, y, z, timestamp_ms):
            return {"accepted": [], "rejected": True}
        mag = math.sqrt(x * x + y * y + z * z)
        if not math.isfinite(mag) or mag > MAX_PLAUSIBLE_ACCEL_MPS2:
            return {"accepted": [], "rejected": True}
        if self.last_ts_ms is not None and timestamp_ms <= self.last_ts_ms:
            return {"accepted": [], "rejected": True}

        nom_dt = 1000.0 / self.config.sampling_rate_hz
        dt_ms = nom_dt
        if self.last_ts_ms is not None:
            dt_ms = timestamp_ms - self.last_ts_ms
            if dt_ms > self.config.max_sample_gap_ms:
                self._accel_buf.clear()
                self._gyro_buf.clear()
                self.gravity_estimate = mag
                self.smoothed = 0.0
                self.prev_smoothed = 0.0
                self.prev_prev_smoothed = 0.0
                self.pending_peaks.clear()
                self.bout_active = False
                self.last_peak_ts_ms = None
                self.armed = True

        self.last_ts_ms = timestamp_ms
        if gx is not None and gy is not None and gz is not None and math.isfinite(gx) and math.isfinite(gy) and math.isfinite(gz):
            self.gyro_available = True
            self.last_gyro_mag = math.sqrt(gx * gx + gy * gy + gz * gz)
            self._gyro_buf.append(self.last_gyro_mag)

        g_alpha = effective_alpha(self.config.gravity_alpha, dt_ms, nom_dt)
        if self.gravity_estimate is None:
            self.gravity_estimate = mag
        else:
            self.gravity_estimate = g_alpha * self.gravity_estimate + (1.0 - g_alpha) * mag

        dyn = mag - self.gravity_estimate
        s_alpha = effective_alpha(self.config.smoothing_alpha, dt_ms, nom_dt)
        self.prev_prev_smoothed = self.prev_smoothed
        self.prev_smoothed = self.smoothed
        self.smoothed = s_alpha * dyn + (1.0 - s_alpha) * self.smoothed
        self._accel_buf.append(self.smoothed)

        med, smad = robust_mad(self._accel_buf.values()) if len(self._accel_buf) >= 10 else (0.0, 0.0)
        thr = max(self.config.min_threshold_mps2, med + self.config.mad_multiplier * smad)
        if not self.armed and self.prev_smoothed < thr * self.config.hysteresis_ratio:
            self.armed = True

        if self.last_peak_ts_ms is not None and timestamp_ms - self.last_peak_ts_ms > self.config.max_bout_interval_ms:
            if self.pending_peaks and not self.bout_active:
                for p in self.pending_peaks:
                    self.candidate_log.append({"t_ms": p, "accepted": False, "reason": "unconfirmed_bout_expired"})
            self.pending_peaks.clear()
            self.bout_active = False

        label, conf = self._classify_window()
        self.motion_label = label

        is_peak = (
            self.armed
            and self.prev_smoothed >= thr
            and self.prev_smoothed > self.prev_prev_smoothed
            and self.prev_smoothed >= self.smoothed
        )
        accepted: list[float] = []
        if is_peak:
            peak_ts = timestamp_ms - dt_ms
            if label in ("pure_rotation", "extreme_shake", "high_freq_shake", "rotation_dominant"):
                self.candidate_log.append({"t_ms": peak_ts, "accepted": False, "reason": label})
                self.armed = False
                self.pending_peaks.clear()
                self.bout_active = False
            elif self.last_peak_ts_ms is not None and peak_ts - self.last_peak_ts_ms < self.config.min_step_interval_ms:
                self.candidate_log.append({"t_ms": peak_ts, "accepted": False, "reason": "below_min_step_interval"})
            else:
                self.last_peak_ts_ms = peak_ts
                self.armed = False
                if self.bout_active:
                    self.accepted_step_count += 1
                    self.latencies_ms.append(timestamp_ms - peak_ts)
                    self.candidate_log.append({"t_ms": peak_ts, "accepted": True, "reason": label})
                    accepted.append(peak_ts)
                else:
                    self.pending_peaks.append(peak_ts)
                    if len(self.pending_peaks) >= self.config.confirmation_steps_required:
                        self.bout_active = True
                        for p in self.pending_peaks:
                            self.accepted_step_count += 1
                            self.latencies_ms.append(timestamp_ms - p)
                            self.candidate_log.append({"t_ms": p, "accepted": True, "reason": "accepted_retrospective"})
                            accepted.append(p)
                        self.pending_peaks.clear()

        return {
            "magnitude": mag,
            "gravity": self.gravity_estimate,
            "filtered": self.smoothed,
            "threshold": thr,
            "gyro_magnitude": self.last_gyro_mag if self.gyro_available else 0.0,
            "confidence": conf,
            "motion_label": label,
            "accepted": accepted,
            "rejected": False,
        }

    def run(
        self,
        accelerometer: pd.DataFrame,
        gyroscope: pd.DataFrame | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> AlgorithmResult:
        self.reset()
        t0 = time.perf_counter()

        has_gyro = gyroscope is not None and not gyroscope.empty
        if has_gyro:
            acc_s = accelerometer.copy()
            acc_s["relative_ms"] = pd.to_numeric(acc_s["relative_ms"], errors="coerce").astype("float64")
            acc_s = acc_s.sort_values("relative_ms").reset_index(drop=True)
            gyr_s = gyroscope[["relative_ms", "x_rads", "y_rads", "z_rads"]].copy()
            gyr_s["relative_ms"] = pd.to_numeric(gyr_s["relative_ms"], errors="coerce").astype("float64")
            gyr_s = gyr_s.sort_values("relative_ms").reset_index(drop=True)
            merged = pd.merge_asof(acc_s, gyr_s, on="relative_ms", direction="nearest", tolerance=25.0)
        else:
            merged = accelerometer.copy()
            merged["x_rads"] = np.nan
            merged["y_rads"] = np.nan
            merged["z_rads"] = np.nan

        events: list[float] = []
        trace_rows: list[dict[str, float]] = []
        for row in merged.itertuples(index=False):
            ts = float(row.relative_ms)
            gx = None if pd.isna(row.x_rads) else float(row.x_rads)
            gy = None if pd.isna(row.y_rads) else float(row.y_rads)
            gz = None if pd.isna(row.z_rads) else float(row.z_rads)
            res = self.process_sample(
                float(row.x_mps2), float(row.y_mps2), float(row.z_mps2), ts, gx=gx, gy=gy, gz=gz
            )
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
                        "gyro_magnitude_rads": res["gyro_magnitude"],
                        "confidence": res["confidence"],
                    }
                )

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        mean_lat = sum(self.latencies_ms) / len(self.latencies_ms) if self.latencies_ms else None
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
                "gyro_used": self.gyro_available,
                "candidate_count": len(self.candidate_log),
                "rejected_candidate_count": sum(1 for c in self.candidate_log if not c["accepted"]),
                "final_motion_label": self.motion_label,
            },
        )
