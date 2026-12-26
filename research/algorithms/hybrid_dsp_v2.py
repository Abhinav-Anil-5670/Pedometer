"""Algorithm E2 — Improved Hybrid Adaptive DSP Engine (Phase 2.3).

Preserves Algorithm E untouched as a comparison baseline. Improvements over E:
1. Longer adaptive periodicity buffer (3.2 s capacity) so slow walking (~0.9 Hz)
   always contains >= 2 full gait cycles for autocorrelation.
2. Fast-start walking recognition: does not block genuine early steps waiting for
   a full periodicity window; uses provisional candidate buffering with bounded
   retrospective confirmation.
3. Soft confidence-based motion classification (reuses InterpretableMotionClassifier)
   with hysteresis between walking and non-walking states.
4. Cadence-dependent confirmation (requires 2 rhythmic peaks for normal/slow walking,
   3 peaks during ambiguous/low-confidence intervals).
5. Strict duplicate-safe step emission guarantee (`peak_ts > last_emitted_ts_ms`).
"""

from __future__ import annotations

import math
import time
from collections import deque
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd
from scipy.signal import butter, sosfilt

from algorithms.base import AlgorithmResult, StepAlgorithm
from algorithms.common import (
    MAX_PLAUSIBLE_ACCEL_MPS2,
    FloatRingBuffer,
    clamp,
    effective_alpha,
    estimate_sampling_hz,
    is_valid_vector,
    median,
    robust_mad,
)
from classification.motion_classifier import (
    MOTION_AMBIGUOUS,
    MOTION_CONFIRMED_WALKING,
    MOTION_NON_WALKING_REPETITIVE,
    MOTION_PHONE_ROTATION,
    MOTION_POSSIBLE_WALKING,
    MOTION_STATIONARY,
    HeuristicClassifierConfig,
    InterpretableMotionClassifier,
)
from features.motion_features import FeatureConfig, extract_motion_features


@dataclass(frozen=True)
class ImprovedHybridConfig:
    sampling_rate_hz: float = 50.0
    gravity_alpha: float = 0.92
    lowcut_hz: float = 0.55
    highcut_hz: float = 3.15
    filter_order: int = 2
    stats_window_seconds: float = 2.0
    periodicity_window_seconds: float = 3.2
    classify_hop_samples: int = 10
    mad_multiplier: float = 1.40
    min_threshold_mps2: float = 0.48
    max_threshold_mps2: float = 3.00
    min_prominence_mps2: float = 0.45
    hysteresis_ratio: float = 0.40
    min_refractory_ms: float = 280.0
    max_refractory_ms: float = 560.0
    max_bout_interval_ms: float = 2400.0
    max_sample_gap_ms: float = 4000.0
    fast_start_confirmation_peaks: int = 2
    ambiguous_confirmation_peaks: int = 3
    min_walk_conf_enter: float = 0.34
    min_walk_conf_stay: float = 0.24
    max_shake_suspicion: float = 0.52
    # Feature toggles (for ablation)
    use_gyro: bool = True
    use_multiaxis: bool = True
    use_frequency: bool = True
    use_periodicity: bool = True
    use_jerk: bool = True
    use_confidence_gating: bool = True


class ImprovedHybridDspEngine(StepAlgorithm):
    """Streaming causal Hybrid Adaptive DSP Engine v2 (Algorithm E2)."""

    algorithm_id = "hybrid_adaptive_dsp_e2"
    streaming_compatible = True

    def __init__(self, config: ImprovedHybridConfig | None = None) -> None:
        self.config = config or ImprovedHybridConfig()
        self._build_filter(self.config.sampling_rate_hz)
        self._per_len = max(40, int(round(self.config.periodicity_window_seconds * self.config.sampling_rate_hz)))
        self._stats_len = max(15, int(round(self.config.stats_window_seconds * self.config.sampling_rate_hz)))
        self._ax = deque(maxlen=self._per_len)
        self._ay = deque(maxlen=self._per_len)
        self._az = deque(maxlen=self._per_len)
        self._filt = deque(maxlen=self._per_len)
        self._raw_dyn = deque(maxlen=self._stats_len)
        self._gx = deque(maxlen=self._per_len)
        self._gy = deque(maxlen=self._per_len)
        self._gz = deque(maxlen=self._per_len)
        self._stats_buf = FloatRingBuffer(self._stats_len)
        self._interval_buf = FloatRingBuffer(8)
        self._classifier = InterpretableMotionClassifier(
            HeuristicClassifierConfig(
                walk_low_hz=self.config.lowcut_hz,
                walk_high_hz=self.config.highcut_hz,
                use_gyro=self.config.use_gyro,
                use_multiaxis=self.config.use_multiaxis,
                use_frequency=self.config.use_frequency,
                use_periodicity=self.config.use_periodicity,
                use_jerk=self.config.use_jerk,
            )
        )
        self._feat_cfg = FeatureConfig(
            sampling_rate_hz=self.config.sampling_rate_hz,
            walk_low_hz=self.config.lowcut_hz,
            walk_high_hz=self.config.highcut_hz,
            use_gyro=self.config.use_gyro,
            use_multiaxis=self.config.use_multiaxis,
            use_frequency=self.config.use_frequency,
            use_periodicity=self.config.use_periodicity,
            use_jerk=self.config.use_jerk,
        )
        self.reset()

    def _build_filter(self, fs: float) -> None:
        nyq = 0.5 * fs
        low = clamp(self.config.lowcut_hz, 0.05, nyq * 0.45)
        high = clamp(self.config.highcut_hz, low + 0.2, nyq * 0.90)
        self._filter_fs = fs
        self._sos = butter(
            self.config.filter_order, [low, high], btype="bandpass", fs=fs, output="sos"
        )

    def reset(self) -> None:
        self._zi = np.zeros((self._sos.shape[0], 2), dtype=float)
        for b in (self._ax, self._ay, self._az, self._filt, self._raw_dyn, self._gx, self._gy, self._gz):
            b.clear()
        self._stats_buf.clear()
        self._interval_buf.clear()
        self.gravity_estimate: float | None = None
        self.prev_filt: float = 0.0
        self.prev_prev_filt: float = 0.0
        self.last_ts_ms: float | None = None
        self.last_peak_ts_ms: float | None = None
        self.last_emitted_ts_ms: float | None = None
        self.armed: bool = True
        self.gyro_seen: bool = False
        self._hop: int = 0

        self.state: str = MOTION_STATIONARY
        self.walking_confidence: float = 0.0
        self.shake_suspicion: float = 0.0
        self.current_threshold: float = self.config.min_threshold_mps2
        self.current_refractory_ms: float = self.config.min_refractory_ms
        self.current_cadence_spm: float = 0.0
        self.pending_peaks: list[tuple[float, float]] = []
        self.accepted_step_count: int = 0
        self.candidate_log: list[dict[str, Any]] = []
        self.latencies_ms: list[float] = []

    @property
    def estimated_state_bytes(self) -> int:
        return int(
            self._zi.nbytes
            + self._sos.nbytes
            + self._per_len * 7 * 16
            + self._stats_buf.estimated_bytes
            + self._interval_buf.estimated_bytes
            + 1024
        )

    def _classify_window(self) -> None:
        if len(self._filt) < 16:
            return
        # Adaptive slice: use up to 3.2 s for low cadence, ~2.0 s for brisk/normal
        use_len = len(self._filt)
        if self.current_cadence_spm >= 95.0:
            use_len = min(use_len, max(40, int(round(2.0 * self._filter_fs))))
        ax = np.array(list(self._ax)[-use_len:], dtype=float)
        ay = np.array(list(self._ay)[-use_len:], dtype=float)
        az = np.array(list(self._az)[-use_len:], dtype=float)
        dyn = np.array(list(self._filt)[-use_len:], dtype=float)
        if self.gyro_seen and len(self._gx) >= use_len:
            gx = np.array(list(self._gx)[-use_len:], dtype=float)
            gy = np.array(list(self._gy)[-use_len:], dtype=float)
            gz = np.array(list(self._gz)[-use_len:], dtype=float)
        else:
            gx = gy = gz = None

        fv = extract_motion_features(ax, ay, az, dyn, self._filter_fs, gx, gy, gz, self._feat_cfg)
        cl = self._classifier.classify(fv)
        self.walking_confidence = cl.walking_confidence
        self.shake_suspicion = cl.shake_suspicion

        # Hysteresis between walking and non-walking states
        if cl.label in (MOTION_NON_WALKING_REPETITIVE, MOTION_PHONE_ROTATION):
            self.state = cl.label
        elif cl.label == MOTION_STATIONARY and len(self.pending_peaks) == 0:
            self.state = MOTION_STATIONARY
        elif self.state == MOTION_CONFIRMED_WALKING and self.walking_confidence >= self.config.min_walk_conf_stay and self.shake_suspicion < self.config.max_shake_suspicion:
            self.state = MOTION_CONFIRMED_WALKING
        elif cl.label == MOTION_CONFIRMED_WALKING:
            self.state = MOTION_CONFIRMED_WALKING
        elif cl.label == MOTION_POSSIBLE_WALKING:
            self.state = MOTION_POSSIBLE_WALKING
        else:
            self.state = MOTION_AMBIGUOUS

    def _emit_step(self, peak_ts: float, confirm_ts: float, reason: str, val: float) -> bool:
        if self.last_emitted_ts_ms is not None and peak_ts <= self.last_emitted_ts_ms:
            self.candidate_log.append({"t_ms": round(peak_ts, 2), "accepted": False, "reason": "duplicate_blocked"})
            return False
        self.last_emitted_ts_ms = peak_ts
        self.accepted_step_count += 1
        self.latencies_ms.append(max(0.0, confirm_ts - peak_ts))
        self.candidate_log.append(
            {
                "t_ms": round(peak_ts, 2),
                "accepted": True,
                "reason": reason,
                "val": round(val, 3),
                "conf": self.walking_confidence,
                "shake": self.shake_suspicion,
            }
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

        nom_dt = 1000.0 / self._filter_fs
        dt_ms = nom_dt
        if self.last_ts_ms is not None:
            dt_ms = timestamp_ms - self.last_ts_ms
            if dt_ms > self.config.max_sample_gap_ms:
                self._zi = np.zeros((self._sos.shape[0], 2), dtype=float)
                for b in (self._ax, self._ay, self._az, self._filt, self._raw_dyn, self._gx, self._gy, self._gz):
                    b.clear()
                self._stats_buf.clear()
                self._interval_buf.clear()
                self.pending_peaks.clear()
                self.gravity_estimate = mag
                self.prev_filt = self.prev_prev_filt = 0.0
                self.last_peak_ts_ms = None
                self.armed = True
                self.state = MOTION_STATIONARY

        self.last_ts_ms = timestamp_ms
        g_alpha = effective_alpha(self.config.gravity_alpha, dt_ms, nom_dt)
        self.gravity_estimate = mag if self.gravity_estimate is None else (
            g_alpha * self.gravity_estimate + (1.0 - g_alpha) * mag
        )
        dyn_raw = mag - self.gravity_estimate
        filt_arr, self._zi = sosfilt(self._sos, [dyn_raw], zi=self._zi)
        fv = float(filt_arr[0])

        self._ax.append(x)
        self._ay.append(y)
        self._az.append(z)
        self._filt.append(fv)
        self._raw_dyn.append(dyn_raw)
        self._stats_buf.append(fv)
        if gx is not None and gy is not None and gz is not None and math.isfinite(gx) and math.isfinite(gy) and math.isfinite(gz):
            self.gyro_seen = True
            self._gx.append(gx)
            self._gy.append(gy)
            self._gz.append(gz)
        elif self.gyro_seen:
            self._gx.append(float("nan"))
            self._gy.append(float("nan"))
            self._gz.append(float("nan"))

        if len(self._stats_buf) >= 12:
            _, smad = robust_mad([abs(v) for v in self._stats_buf.values()])
            self.current_threshold = clamp(
                smad * self.config.mad_multiplier,
                self.config.min_threshold_mps2,
                self.config.max_threshold_mps2,
            )

        if not self.armed and self.prev_filt < self.current_threshold * self.config.hysteresis_ratio:
            self.armed = True

        self._hop += 1
        if self._hop >= self.config.classify_hop_samples:
            self._hop = 0
            self._classify_window()

        if self.last_peak_ts_ms is not None and (timestamp_ms - self.last_peak_ts_ms) > self.config.max_bout_interval_ms:
            self.pending_peaks.clear()
            self._interval_buf.clear()
            self.current_cadence_spm = 0.0
            self.current_refractory_ms = self.config.min_refractory_ms
            if self.state not in (MOTION_NON_WALKING_REPETITIVE, MOTION_PHONE_ROTATION):
                self.state = MOTION_STATIONARY

        is_peak = (
            self.armed
            and self.prev_filt >= self.current_threshold
            and self.prev_filt > self.prev_prev_filt
            and self.prev_filt >= fv
        )
        peak_val = self.prev_filt
        self.prev_prev_filt = self.prev_filt
        self.prev_filt = fv

        accepted: list[float] = []
        if is_peak:
            peak_ts = timestamp_ms - dt_ms
            recent_min = min(self._stats_buf.values()[-15:]) if len(self._stats_buf) >= 5 else 0.0
            prom = peak_val - recent_min
            self._classify_window()

            if prom < self.config.min_prominence_mps2:
                self.candidate_log.append({"t_ms": round(peak_ts, 2), "accepted": False, "reason": "low_prominence"})
            elif self.last_peak_ts_ms is not None and (peak_ts - self.last_peak_ts_ms) < self.current_refractory_ms:
                self.candidate_log.append({"t_ms": round(peak_ts, 2), "accepted": False, "reason": "below_adaptive_refractory"})
            elif self.config.use_confidence_gating and (
                self.state in (MOTION_NON_WALKING_REPETITIVE, MOTION_PHONE_ROTATION)
                or self.shake_suspicion >= self.config.max_shake_suspicion
            ):
                self.candidate_log.append(
                    {"t_ms": round(peak_ts, 2), "accepted": False, "reason": f"gated_{self.state}", "shake": self.shake_suspicion}
                )
                self.pending_peaks.clear()
                self.armed = False
            else:
                if self.last_peak_ts_ms is not None:
                    iv = peak_ts - self.last_peak_ts_ms
                    if iv <= self.config.max_bout_interval_ms:
                        self._interval_buf.append(iv)
                        med_iv = median(self._interval_buf.values())
                        if med_iv > 0:
                            self.current_cadence_spm = 60000.0 / med_iv
                            self.current_refractory_ms = clamp(
                                med_iv * 0.55, self.config.min_refractory_ms, self.config.max_refractory_ms
                            )
                self.last_peak_ts_ms = peak_ts
                self.armed = False

                if self.state == MOTION_CONFIRMED_WALKING and self.last_emitted_ts_ms is not None:
                    if self._emit_step(peak_ts, timestamp_ms, "accepted_confirmed", peak_val):
                        accepted.append(peak_ts)
                else:
                    self.pending_peaks.append((peak_ts, peak_val))
                    req_peaks = (
                        self.config.fast_start_confirmation_peaks
                        if (not self.config.use_confidence_gating or self.walking_confidence >= self.config.min_walk_conf_enter)
                        else self.config.ambiguous_confirmation_peaks
                    )
                    if len(self.pending_peaks) >= req_peaks:
                        self.state = MOTION_CONFIRMED_WALKING
                        for p_ts, p_val in self.pending_peaks:
                            rsn = "accepted_retrospective" if p_ts < peak_ts else "accepted_confirmed"
                            if self._emit_step(p_ts, timestamp_ms, rsn, p_val):
                                accepted.append(p_ts)
                        self.pending_peaks.clear()

        return {
            "magnitude": mag,
            "gravity": self.gravity_estimate,
            "filtered": fv,
            "threshold": self.current_threshold,
            "confidence": self.walking_confidence,
            "cadence_spm": self.current_cadence_spm,
            "state": self.state,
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

        req_hz = float((metadata or {}).get("requestedSamplingHz", self.config.sampling_rate_hz))
        est_hz = estimate_sampling_hz(accelerometer, default_hz=req_hz)
        if abs(est_hz - self._filter_fs) > 4.0:
            self._build_filter(est_hz)
            self._feat_cfg = FeatureConfig(
                sampling_rate_hz=est_hz,
                walk_low_hz=self.config.lowcut_hz,
                walk_high_hz=self.config.highcut_hz,
                use_gyro=self.config.use_gyro,
                use_multiaxis=self.config.use_multiaxis,
                use_frequency=self.config.use_frequency,
                use_periodicity=self.config.use_periodicity,
                use_jerk=self.config.use_jerk,
            )
            self.reset()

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
            candidates=list(self.candidate_log[-250:]),
            streaming_compatible=True,
            estimated_state_bytes=self.estimated_state_bytes,
            mean_detection_latency_ms=round(mean_lat, 2) if mean_lat is not None else None,
            diagnostics={
                "gyro_used": self.gyro_seen,
                "final_state": self.state,
                "final_confidence": self.walking_confidence,
                "final_shake_suspicion": self.shake_suspicion,
                "rejected_candidate_count": sum(1 for c in self.candidate_log if not c["accepted"]),
            },
        )
