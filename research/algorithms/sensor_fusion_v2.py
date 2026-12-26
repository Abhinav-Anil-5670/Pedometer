"""Algorithm D2 — Enhanced Sensor Fusion Detector (Phase 2.3).

Preserves Algorithm D untouched as a comparison baseline. Combines adaptive peak
detection with multi-domain feature extraction and soft confidence-based gating
from `InterpretableMotionClassifier` rather than rigid binary gyro vetoes.
"""

from __future__ import annotations

import math
import time
from collections import deque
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
    median,
    robust_mad,
)
from classification.motion_classifier import (
    MOTION_CONFIRMED_WALKING,
    MOTION_ISOLATED,
    MOTION_NON_WALKING_REPETITIVE,
    MOTION_PHONE_ROTATION,
    MOTION_POSSIBLE_WALKING,
    HeuristicClassifierConfig,
    InterpretableMotionClassifier,
)
from features.motion_features import FeatureConfig, extract_motion_features


@dataclass(frozen=True)
class EnhancedFusionConfig:
    sampling_rate_hz: float = 50.0
    gravity_alpha: float = 0.90
    smoothing_alpha: float = 0.35
    feature_window_seconds: float = 2.0
    classify_hop_samples: int = 10
    mad_multiplier: float = 1.55
    min_threshold_mps2: float = 0.62
    max_threshold_mps2: float = 3.10
    min_prominence_mps2: float = 0.55
    hysteresis_ratio: float = 0.45
    min_refractory_ms: float = 280.0
    max_refractory_ms: float = 520.0
    max_bout_interval_ms: float = 2200.0
    max_sample_gap_ms: float = 4000.0
    confirmation_steps_required: int = 2
    min_accept_confidence: float = 0.34
    max_accept_shake_suspicion: float = 0.52
    # Feature toggles for ablation experiments
    use_gyro: bool = True
    use_multiaxis: bool = True
    use_frequency: bool = True
    use_periodicity: bool = True
    use_jerk: bool = True
    use_confidence_gating: bool = True


class EnhancedFusionDetector(StepAlgorithm):
    """Streaming causal Algorithm D2 using soft confidence-based motion gating."""

    algorithm_id = "enhanced_fusion_d2"
    streaming_compatible = True

    def __init__(self, config: EnhancedFusionConfig | None = None) -> None:
        self.config = config or EnhancedFusionConfig()
        self._win_len = max(20, int(round(self.config.feature_window_seconds * self.config.sampling_rate_hz)))
        self._ax = deque(maxlen=self._win_len)
        self._ay = deque(maxlen=self._win_len)
        self._az = deque(maxlen=self._win_len)
        self._dyn = deque(maxlen=self._win_len)
        self._gx = deque(maxlen=self._win_len)
        self._gy = deque(maxlen=self._win_len)
        self._gz = deque(maxlen=self._win_len)
        self._interval_buf = FloatRingBuffer(8)
        self._classifier = InterpretableMotionClassifier(
            HeuristicClassifierConfig(
                use_gyro=self.config.use_gyro,
                use_multiaxis=self.config.use_multiaxis,
                use_frequency=self.config.use_frequency,
                use_periodicity=self.config.use_periodicity,
                use_jerk=self.config.use_jerk,
            )
        )
        self._feat_cfg = FeatureConfig(
            sampling_rate_hz=self.config.sampling_rate_hz,
            use_gyro=self.config.use_gyro,
            use_multiaxis=self.config.use_multiaxis,
            use_frequency=self.config.use_frequency,
            use_periodicity=self.config.use_periodicity,
            use_jerk=self.config.use_jerk,
        )
        self.reset()

    def reset(self) -> None:
        for b in (self._ax, self._ay, self._az, self._dyn, self._gx, self._gy, self._gz):
            b.clear()
        self._interval_buf.clear()
        self.gravity_estimate: float | None = None
        self.smoothed: float = 0.0
        self.prev_smoothed: float = 0.0
        self.prev_prev_smoothed: float = 0.0
        self.last_ts_ms: float | None = None
        self.last_peak_ts_ms: float | None = None
        self.last_emitted_ts_ms: float | None = None
        self.armed: bool = True
        self.pending_peaks: list[tuple[float, float]] = []
        self.bout_active: bool = False
        self.gyro_seen: bool = False
        self._hop: int = 0
        self.current_threshold: float = self.config.min_threshold_mps2
        self.current_refractory_ms: float = self.config.min_refractory_ms
        self.current_cadence_spm: float = 0.0
        self.last_label: str = "stationary"
        self.last_walk_conf: float = 0.0
        self.last_shake_susp: float = 0.0
        self.accepted_step_count: int = 0
        self.candidate_log: list[dict[str, Any]] = []
        self.latencies_ms: list[float] = []
        self.class_latencies_ms: list[float] = []

    @property
    def estimated_state_bytes(self) -> int:
        return self._win_len * 7 * 16 + self._interval_buf.estimated_bytes + 1024

    def _classify_now(self) -> None:
        if len(self._dyn) < 16:
            return
        ax = np.array(self._ax, dtype=float)
        ay = np.array(self._ay, dtype=float)
        az = np.array(self._az, dtype=float)
        dyn = np.array(self._dyn, dtype=float)
        if self.gyro_seen and len(self._gx) == len(self._dyn):
            gx = np.array(self._gx, dtype=float)
            gy = np.array(self._gy, dtype=float)
            gz = np.array(self._gz, dtype=float)
        else:
            gx = gy = gz = None
        fv = extract_motion_features(ax, ay, az, dyn, self._feat_cfg.sampling_rate_hz, gx, gy, gz, self._feat_cfg)
        cl = self._classifier.classify(fv)
        self.last_label = cl.label
        self.last_walk_conf = cl.walking_confidence
        self.last_shake_susp = cl.shake_suspicion

    def _emit(self, peak_ts: float, confirm_ts: float, reason: str, val: float) -> bool:
        if self.last_emitted_ts_ms is not None and peak_ts <= self.last_emitted_ts_ms:
            return False
        self.last_emitted_ts_ms = peak_ts
        self.accepted_step_count += 1
        self.latencies_ms.append(max(0.0, confirm_ts - peak_ts))
        self.candidate_log.append(
            {"t_ms": round(peak_ts, 2), "accepted": True, "reason": reason, "val": round(val, 3), "conf": self.last_walk_conf, "shake": self.last_shake_susp}
        )
        return True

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
                for b in (self._ax, self._ay, self._az, self._dyn, self._gx, self._gy, self._gz):
                    b.clear()
                self._interval_buf.clear()
                self.pending_peaks.clear()
                self.bout_active = False
                self.gravity_estimate = mag
                self.smoothed = self.prev_smoothed = self.prev_prev_smoothed = 0.0
                self.last_peak_ts_ms = None
                self.armed = True

        self.last_ts_ms = timestamp_ms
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

        self._ax.append(x)
        self._ay.append(y)
        self._az.append(z)
        self._dyn.append(self.smoothed)
        if gx is not None and gy is not None and gz is not None and math.isfinite(gx) and math.isfinite(gy) and math.isfinite(gz):
            self.gyro_seen = True
            self._gx.append(gx)
            self._gy.append(gy)
            self._gz.append(gz)
        elif self.gyro_seen:
            # Keep buffer alignment explicit on isolated missing gyro sample
            self._gx.append(float("nan"))
            self._gy.append(float("nan"))
            self._gz.append(float("nan"))

        if len(self._dyn) >= 12:
            med, smad = robust_mad(self._dyn)
            self.current_threshold = clamp(
                med + self.config.mad_multiplier * smad,
                self.config.min_threshold_mps2,
                self.config.max_threshold_mps2,
            )

        if not self.armed and self.prev_smoothed < self.current_threshold * self.config.hysteresis_ratio:
            self.armed = True

        self._hop += 1
        if self._hop >= self.config.classify_hop_samples:
            self._hop = 0
            self._classify_now()

        if self.last_peak_ts_ms is not None and (timestamp_ms - self.last_peak_ts_ms) > self.config.max_bout_interval_ms:
            self.pending_peaks.clear()
            self.bout_active = False
            self._interval_buf.clear()
            self.current_cadence_spm = 0.0
            self.current_refractory_ms = self.config.min_refractory_ms

        is_peak = (
            self.armed
            and self.prev_smoothed >= self.current_threshold
            and self.prev_smoothed > self.prev_prev_smoothed
            and self.prev_smoothed >= self.smoothed
        )
        accepted: list[float] = []
        if is_peak:
            peak_ts = timestamp_ms - dt_ms
            peak_val = self.prev_smoothed
            recent_min = min(list(self._dyn)[-15:]) if len(self._dyn) >= 5 else 0.0
            prom = peak_val - recent_min
            self._classify_now()

            if prom < self.config.min_prominence_mps2:
                self.candidate_log.append({"t_ms": round(peak_ts, 2), "accepted": False, "reason": "low_prominence"})
            elif self.last_peak_ts_ms is not None and (peak_ts - self.last_peak_ts_ms) < self.current_refractory_ms:
                self.candidate_log.append({"t_ms": round(peak_ts, 2), "accepted": False, "reason": "below_adaptive_refractory"})
            else:
                veto = False
                if self.config.use_confidence_gating:
                    if self.last_label in (MOTION_NON_WALKING_REPETITIVE, MOTION_PHONE_ROTATION):
                        veto = True
                    elif self.last_shake_susp >= self.config.max_accept_shake_suspicion:
                        veto = True

                if veto:
                    self.candidate_log.append(
                        {"t_ms": round(peak_ts, 2), "accepted": False, "reason": f"gated_{self.last_label}", "conf": self.last_walk_conf, "shake": self.last_shake_susp}
                    )
                    self.armed = False
                    self.pending_peaks.clear()
                    self.bout_active = False
                else:
                    if self.last_peak_ts_ms is not None:
                        iv = peak_ts - self.last_peak_ts_ms
                        if iv <= self.config.max_bout_interval_ms:
                            self._interval_buf.append(iv)
                            med_iv = median(self._interval_buf.values())
                            if med_iv > 0:
                                self.current_cadence_spm = 60000.0 / med_iv
                                self.current_refractory_ms = clamp(med_iv * 0.55, self.config.min_refractory_ms, self.config.max_refractory_ms)
                    self.last_peak_ts_ms = peak_ts
                    self.armed = False

                    if self.bout_active:
                        if self._emit(peak_ts, timestamp_ms, "accepted_confirmed", peak_val):
                            accepted.append(peak_ts)
                    else:
                        self.pending_peaks.append((peak_ts, peak_val))
                        need = self.config.confirmation_steps_required
                        conf_ok = (not self.config.use_confidence_gating) or (
                            self.last_walk_conf >= self.config.min_accept_confidence
                            or self.last_label in (MOTION_CONFIRMED_WALKING, MOTION_POSSIBLE_WALKING)
                        )
                        if len(self.pending_peaks) >= need and conf_ok and self.last_label != MOTION_ISOLATED:
                            self.bout_active = True
                            for p_ts, p_val in self.pending_peaks:
                                rsn = "accepted_retrospective" if p_ts < peak_ts else "accepted_confirmed"
                                if self._emit(p_ts, timestamp_ms, rsn, p_val):
                                    accepted.append(p_ts)
                            self.pending_peaks.clear()

        return {
            "magnitude": mag,
            "gravity": self.gravity_estimate,
            "filtered": self.smoothed,
            "threshold": self.current_threshold,
            "confidence": self.last_walk_conf,
            "cadence_spm": self.current_cadence_spm,
            "state": self.last_label,
            "accepted": accepted,
            "rejected": False,
        }

    def run(
        self,
        accelerometer: pd.DataFrame,
        gyroscope: pd.DataFrame | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> AlgorithmResult:
        req_hz = float((metadata or {}).get("requestedSamplingHz", self.config.sampling_rate_hz))
        if req_hz > 0 and abs(req_hz - self._feat_cfg.sampling_rate_hz) > 2.0:
            self._win_len = max(20, int(round(self.config.feature_window_seconds * req_hz)))
            self._ax = deque(maxlen=self._win_len)
            self._ay = deque(maxlen=self._win_len)
            self._az = deque(maxlen=self._win_len)
            self._dyn = deque(maxlen=self._win_len)
            self._gx = deque(maxlen=self._win_len)
            self._gy = deque(maxlen=self._win_len)
            self._gz = deque(maxlen=self._win_len)
            self._feat_cfg = FeatureConfig(
                sampling_rate_hz=req_hz,
                use_gyro=self.config.use_gyro,
                use_multiaxis=self.config.use_multiaxis,
                use_frequency=self.config.use_frequency,
                use_periodicity=self.config.use_periodicity,
                use_jerk=self.config.use_jerk,
            )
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
        trace_rows: list[dict[str, Any]] = []
        for row in merged.itertuples(index=False):
            ts = float(row.relative_ms)
            gx = None if pd.isna(row.x_rads) else float(row.x_rads)
            gy = None if pd.isna(row.y_rads) else float(row.y_rads)
            gz = None if pd.isna(row.z_rads) else float(row.z_rads)
            res = self.process_sample(float(row.x_mps2), float(row.y_mps2), float(row.z_mps2), ts, gx, gy, gz)
            if res.get("accepted"):
                events.extend(res["accepted"])
            if not res.get("rejected"):
                trace_rows.append(
                    {
                        "relative_ms": ts,
                        "filtered_mps2": res["filtered"],
                        "threshold_mps2": res["threshold"],
                        "confidence": res["confidence"],
                        "cadence_spm": res["cadence_spm"],
                        "state": res["state"],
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
                "gyro_used": self.gyro_seen,
                "final_label": self.last_label,
                "final_confidence": self.last_walk_conf,
                "rejected_candidate_count": sum(1 for c in self.candidate_log if not c["accepted"]),
            },
        )
