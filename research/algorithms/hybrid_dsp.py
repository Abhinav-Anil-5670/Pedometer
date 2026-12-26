"""Algorithm E — Hybrid Adaptive DSP Step Detection Engine.

10-stage streaming causal pipeline combining the strongest components of
Algorithms A–D with bounded memory, explicit internal states, provisional
candidates with retrospective short-bout confirmation, duplicate prevention,
and rich per-candidate accept/reject diagnostics:

1. Timestamp and sample validation
2. Dynamic gravity estimation (timestamp-aware EMA)
3. Orientation-independent motion features (accel magnitude + optional gyro)
4. Noise filtering (causal Butterworth SOS band-pass)
5. Adaptive threshold calculation (rolling robust MAD)
6. Step candidate detection (prominence + hysteresis + adaptive refractory)
7. Cadence estimation (rolling median inter-peak interval)
8. Walking confidence estimation (amplitude + cadence + periodicity + optional gyro)
9. Candidate acceptance / provisional buffering / rejection with reason codes
10. Confirmed unique monotonically-indexed step events (no double counting)
"""

from __future__ import annotations

import math
import time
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
from algorithms.periodicity import compute_window_periodicity


# Explicit internal motion states
STATE_STATIONARY = "stationary"
STATE_POSSIBLE_WALKING = "possible_walking"
STATE_CONFIRMED_WALKING = "confirmed_walking"
STATE_AMBIGUOUS_MOTION = "ambiguous_motion"


@dataclass(frozen=True)
class HybridDspConfig:
    sampling_rate_hz: float = 50.0
    gravity_alpha: float = 0.92
    lowcut_hz: float = 0.60
    highcut_hz: float = 3.15
    filter_order: int = 2
    stats_window_seconds: float = 2.0
    periodicity_window_seconds: float = 2.0
    periodicity_hop_samples: int = 10
    mad_multiplier: float = 1.55
    min_threshold_mps2: float = 0.55
    max_threshold_mps2: float = 3.10
    min_prominence_mps2: float = 0.55
    hysteresis_ratio: float = 0.40
    min_refractory_ms: float = 280.0
    max_refractory_ms: float = 520.0
    refractory_cadence_fraction: float = 0.55
    max_bout_interval_ms: float = 2200.0
    max_sample_gap_ms: float = 4000.0
    confirmation_steps_required: int = 2
    min_confidence_accept: float = 0.38
    min_energy_rms_mps2: float = 0.25
    # False-step rejection heuristics (experimental)
    high_freq_crossing_hz: float = 3.8
    pure_rotation_gyro_rms_rads: float = 1.2
    pure_rotation_max_accel_rms_mps2: float = 0.75
    extreme_shake_gyro_rms_rads: float = 5.5
    max_gyro_to_accel_ratio: float = 3.4
    max_plausible_accel_mps2: float = MAX_PLAUSIBLE_ACCEL_MPS2

    def validate(self) -> None:
        if self.sampling_rate_hz <= 0:
            raise ValueError("sampling_rate_hz must be > 0")
        nyq = 0.5 * self.sampling_rate_hz
        if not (0.05 < self.lowcut_hz < self.highcut_hz < nyq):
            raise ValueError("band-pass cutoffs out of valid Nyquist range")
        if self.min_threshold_mps2 <= 0 or self.max_threshold_mps2 < self.min_threshold_mps2:
            raise ValueError("invalid threshold bounds")
        if self.confirmation_steps_required < 1:
            raise ValueError("confirmation_steps_required must be >= 1")


class HybridAdaptiveDspEngine(StepAlgorithm):
    """Streaming causal Hybrid Adaptive DSP step detector (Algorithm E)."""

    algorithm_id = "hybrid_adaptive_dsp"
    streaming_compatible = True

    def __init__(self, config: HybridDspConfig | None = None) -> None:
        self.config = config or HybridDspConfig()
        self.config.validate()
        self._build_filter(self.config.sampling_rate_hz)
        self._stats_len = max(15, int(round(self.config.stats_window_seconds * self.config.sampling_rate_hz)))
        self._per_len = max(32, int(round(self.config.periodicity_window_seconds * self.config.sampling_rate_hz)))
        self._stats_buf = FloatRingBuffer(self._stats_len)
        self._per_buf = FloatRingBuffer(self._per_len)
        self._gyro_buf = FloatRingBuffer(self._stats_len)
        self._interval_buf = FloatRingBuffer(8)
        self.reset()

    def _build_filter(self, fs: float) -> None:
        nyq = 0.5 * fs
        low = clamp(self.config.lowcut_hz, 0.05, nyq * 0.45)
        high = clamp(self.config.highcut_hz, low + 0.2, nyq * 0.90)
        self._filter_fs = fs
        self._sos = butter(
            self.config.filter_order,
            [low, high],
            btype="bandpass",
            fs=fs,
            output="sos",
        )

    def reset(self) -> None:
        self._zi = np.zeros((self._sos.shape[0], 2), dtype=float)
        self._stats_buf.clear()
        self._per_buf.clear()
        self._gyro_buf.clear()
        self._interval_buf.clear()

        self.gravity_estimate: float | None = None
        self.prev_filt: float = 0.0
        self.prev_prev_filt: float = 0.0
        self.valley_since_peak: float = 0.0
        self.armed: bool = True

        self.last_timestamp_ms: float | None = None
        self.last_peak_ts_ms: float | None = None
        self.last_emitted_ts_ms: float | None = None
        self.last_gyro_mag: float = 0.0
        self.gyro_available: bool = False

        self.state: str = STATE_STATIONARY
        self.pending_peaks: list[tuple[float, float]] = []  # (peak_ts, val)
        self.current_threshold: float = self.config.min_threshold_mps2
        self.current_refractory_ms: float = self.config.min_refractory_ms
        self.current_cadence_spm: float = 0.0
        self.walking_confidence: float = 0.0
        self.dominant_freq_hz: float = 0.0
        self.autocorr_peak: float = 0.0
        self.last_autocorr: np.ndarray = np.zeros(0)
        self._hop_counter: int = 0
        self._raw_dyn_buf = FloatRingBuffer(self._stats_len)

        self.accepted_step_count: int = 0
        self.rejected_sample_count: int = 0
        self.candidate_log: list[dict[str, Any]] = []
        self.latencies_ms: list[float] = []
        self._state_counts: dict[str, int] = {
            STATE_STATIONARY: 0,
            STATE_POSSIBLE_WALKING: 0,
            STATE_CONFIRMED_WALKING: 0,
            STATE_AMBIGUOUS_MOTION: 0,
        }

    @property
    def estimated_state_bytes(self) -> int:
        return int(
            self._zi.nbytes
            + self._sos.nbytes
            + self._stats_buf.estimated_bytes
            + self._per_buf.estimated_bytes
            + self._gyro_buf.estimated_bytes
            + self._raw_dyn_buf.estimated_bytes
            + self._interval_buf.estimated_bytes
            + 1024
        )

    def _emit_step(self, peak_ts: float, confirm_ts: float, reason: str, peak_val: float) -> bool:
        """Duplicate-safe step emission guarantee."""
        if self.last_emitted_ts_ms is not None and peak_ts <= self.last_emitted_ts_ms:
            self.candidate_log.append(
                {"t_ms": round(peak_ts, 2), "accepted": False, "reason": "duplicate_blocked", "val": round(peak_val, 3)}
            )
            return False
        self.last_emitted_ts_ms = peak_ts
        self.accepted_step_count += 1
        self.latencies_ms.append(max(0.0, confirm_ts - peak_ts))
        self.candidate_log.append(
            {
                "t_ms": round(peak_ts, 2),
                "accepted": True,
                "reason": reason,
                "val": round(peak_val, 3),
                "confidence": round(self.walking_confidence, 3),
            }
        )
        return True

    def _update_periodicity_and_confidence(self) -> str | None:
        raw_vals = self._raw_dyn_buf.values()
        if len(raw_vals) < 12:
            self.walking_confidence = 0.0
            return None

        raw_arr = np.array(raw_vals, dtype=float)
        raw_rms = float(np.sqrt(np.mean(raw_arr * raw_arr)))
        if raw_rms < self.config.min_energy_rms_mps2:
            self.walking_confidence = 0.0
            self.state = STATE_STATIONARY
            return None

        # High-frequency shake check on UNFILTERED dynamic signal (before band-pass removes it!)
        signs = np.sign(raw_arr)
        crossings = int(np.sum(np.diff(signs) != 0))
        dur_s = len(raw_arr) / self._filter_fs
        est_freq = (crossings / 2.0) / dur_s if dur_s > 0 else 0.0
        if est_freq > self.config.high_freq_crossing_hz:
            self.walking_confidence = 0.05
            self.state = STATE_AMBIGUOUS_MOTION
            return "high_freq_shake"

        # Gyro-accel fusion check (when gyroscope is available)
        gyro_score = 0.75
        if self.gyro_available and len(self._gyro_buf) >= 12:
            g_arr = np.array(self._gyro_buf.values(), dtype=float)
            g_rms = float(np.sqrt(np.mean(g_arr * g_arr)))
            ratio = g_rms / max(raw_rms, 0.1)
            if g_rms >= self.config.pure_rotation_gyro_rms_rads and raw_rms <= self.config.pure_rotation_max_accel_rms_mps2:
                self.walking_confidence = 0.05
                self.state = STATE_AMBIGUOUS_MOTION
                return "pure_rotation"
            if g_rms >= self.config.extreme_shake_gyro_rms_rads:
                self.walking_confidence = 0.05
                self.state = STATE_AMBIGUOUS_MOTION
                return "extreme_shake"
            if ratio > self.config.max_gyro_to_accel_ratio and g_rms > 1.8:
                self.walking_confidence = 0.15
                self.state = STATE_AMBIGUOUS_MOTION
                return "rotation_dominant"
            gyro_score = clamp(0.90 - 0.10 * max(0.0, ratio - 1.0), 0.35, 0.95)

        # Periodicity metrics on filtered signal
        per_vals = self._per_buf.values()
        if len(per_vals) >= 24:
            p = compute_window_periodicity(
                np.array(per_vals, dtype=float),
                self._filter_fs,
                self.config.lowcut_hz,
                self.config.highcut_hz,
                use_fft_check=True,
            )
            self.autocorr_peak = p["autocorr_peak"]
            self.dominant_freq_hz = p["dominant_freq_hz"]
            self.last_autocorr = p["autocorr"]
            in_band = p["in_band_energy_ratio"]
        else:
            in_band = 0.55

        # Cadence regularity from accepted intervals
        iv = self._interval_buf.values()
        if len(iv) >= 2:
            med_iv = median(iv)
            spread = float(np.std(iv)) / max(med_iv, 1.0)
            regularity = clamp(1.0 - spread * 1.4, 0.0, 1.0)
        else:
            regularity = 0.65

        self.walking_confidence = clamp(
            0.30 * max(self.autocorr_peak, 0.35 if len(per_vals) < 45 else 0.0)
            + 0.25 * in_band
            + 0.25 * regularity
            + 0.20 * gyro_score,
            0.0,
            1.0,
        )
        return None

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
        # 1. Validate sample & timestamp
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

        nom_dt = 1000.0 / self._filter_fs
        dt_ms = nom_dt
        if self.last_timestamp_ms is not None:
            dt_ms = timestamp_ms - self.last_timestamp_ms
            if dt_ms > self.config.max_sample_gap_ms:
                # Safe discontinuity reset
                self._zi = np.zeros((self._sos.shape[0], 2), dtype=float)
                self._stats_buf.clear()
                self._per_buf.clear()
                self._gyro_buf.clear()
                self._raw_dyn_buf.clear()
                self._interval_buf.clear()
                self.pending_peaks.clear()
                self.gravity_estimate = mag
                self.prev_filt = 0.0
                self.prev_prev_filt = 0.0
                self.valley_since_peak = 0.0
                self.armed = True
                self.last_peak_ts_ms = None
                self.state = STATE_STATIONARY
                self.current_cadence_spm = 0.0
                self.walking_confidence = 0.0
                self.candidate_log.append({"t_ms": round(timestamp_ms, 2), "accepted": False, "reason": "gap_reset"})

        self.last_timestamp_ms = timestamp_ms

        # 2. Dynamic gravity estimation
        g_alpha = effective_alpha(self.config.gravity_alpha, dt_ms, nom_dt)
        if self.gravity_estimate is None:
            self.gravity_estimate = mag
        else:
            self.gravity_estimate = g_alpha * self.gravity_estimate + (1.0 - g_alpha) * mag

        # 3. Orientation-independent motion features
        dyn_raw = mag - self.gravity_estimate
        self._raw_dyn_buf.append(dyn_raw)
        if gx is not None and gy is not None and gz is not None and math.isfinite(gx) and math.isfinite(gy) and math.isfinite(gz):
            self.gyro_available = True
            self.last_gyro_mag = math.sqrt(gx * gx + gy * gy + gz * gz)
            self._gyro_buf.append(self.last_gyro_mag)

        # 4. Causal Butterworth band-pass filtering
        filt_arr, self._zi = sosfilt(self._sos, [dyn_raw], zi=self._zi)
        filt_val = float(filt_arr[0])
        self._stats_buf.append(filt_val)
        self._per_buf.append(filt_val)

        if filt_val < self.valley_since_peak:
            self.valley_since_peak = filt_val

        # 5. Adaptive threshold calculation (MAD over |filtered|)
        if len(self._stats_buf) >= 12:
            _, smad = robust_mad([abs(v) for v in self._stats_buf.values()])
            self.current_threshold = clamp(
                smad * self.config.mad_multiplier,
                self.config.min_threshold_mps2,
                self.config.max_threshold_mps2,
            )
        else:
            self.current_threshold = self.config.min_threshold_mps2

        if not self.armed and self.prev_filt < self.current_threshold * self.config.hysteresis_ratio:
            self.armed = True

        # Periodic confidence & false-motion flag update
        self._hop_counter += 1
        motion_veto: str | None = None
        if self._hop_counter >= self.config.periodicity_hop_samples:
            self._hop_counter = 0
            motion_veto = self._update_periodicity_and_confidence()
        elif self.state == STATE_AMBIGUOUS_MOTION and self.walking_confidence < self.config.min_confidence_accept:
            motion_veto = self._update_periodicity_and_confidence()

        # Bout expiration
        if self.last_peak_ts_ms is not None and (timestamp_ms - self.last_peak_ts_ms) > self.config.max_bout_interval_ms:
            if self.pending_peaks:
                for p_ts, p_val in self.pending_peaks:
                    self.candidate_log.append(
                        {"t_ms": round(p_ts, 2), "accepted": False, "reason": "bout_expired", "val": round(p_val, 3)}
                    )
            self.pending_peaks.clear()
            self._interval_buf.clear()
            self.current_cadence_spm = 0.0
            self.current_refractory_ms = self.config.min_refractory_ms
            if self.state != STATE_AMBIGUOUS_MOTION:
                self.state = STATE_STATIONARY

        # 6. Step candidate detection
        is_peak = (
            self.armed
            and self.prev_filt >= self.current_threshold
            and self.prev_filt > self.prev_prev_filt
            and self.prev_filt >= filt_val
        )
        peak_val = self.prev_filt
        self.prev_prev_filt = self.prev_filt
        self.prev_filt = filt_val

        accepted: list[float] = []
        if is_peak:
            peak_ts = timestamp_ms - dt_ms
            recent_min = min(self._stats_buf.values()[-15:]) if len(self._stats_buf) >= 5 else self.valley_since_peak
            prominence = peak_val - recent_min

            # Refresh veto/confidence synchronously at candidate time
            veto_now = self._update_periodicity_and_confidence() or motion_veto

            if veto_now is not None:
                self.candidate_log.append(
                    {"t_ms": round(peak_ts, 2), "accepted": False, "reason": veto_now, "val": round(peak_val, 3)}
                )
                self.pending_peaks.clear()
                self.state = STATE_AMBIGUOUS_MOTION
                self.armed = False
            elif prominence < self.config.min_prominence_mps2:
                self.candidate_log.append(
                    {"t_ms": round(peak_ts, 2), "accepted": False, "reason": "low_prominence", "val": round(peak_val, 3)}
                )
            elif self.last_peak_ts_ms is not None and (peak_ts - self.last_peak_ts_ms) < self.current_refractory_ms:
                self.candidate_log.append(
                    {"t_ms": round(peak_ts, 2), "accepted": False, "reason": "below_adaptive_refractory", "val": round(peak_val, 3)}
                )
            else:
                # 7. Cadence estimation
                if self.last_peak_ts_ms is not None:
                    iv = peak_ts - self.last_peak_ts_ms
                    if iv <= self.config.max_bout_interval_ms:
                        self._interval_buf.append(iv)
                        med_iv = median(self._interval_buf.values())
                        if med_iv > 0:
                            self.current_cadence_spm = 60000.0 / med_iv
                            self.current_refractory_ms = clamp(
                                med_iv * self.config.refractory_cadence_fraction,
                                self.config.min_refractory_ms,
                                self.config.max_refractory_ms,
                            )

                self.last_peak_ts_ms = peak_ts
                self.armed = False
                self.valley_since_peak = filt_val

                # 8–10. Confidence gating + provisional confirmation + duplicate-safe emit
                if self.state == STATE_CONFIRMED_WALKING:
                    if self.walking_confidence >= self.config.min_confidence_accept * 0.75:
                        if self._emit_step(peak_ts, timestamp_ms, "accepted_confirmed", peak_val):
                            accepted.append(peak_ts)
                    else:
                        self.candidate_log.append(
                            {"t_ms": round(peak_ts, 2), "accepted": False, "reason": "low_confidence_unconfirmed", "val": round(peak_val, 3)}
                        )
                        self.state = STATE_POSSIBLE_WALKING
                        self.pending_peaks.append((peak_ts, peak_val))
                else:
                    self.state = STATE_POSSIBLE_WALKING
                    self.pending_peaks.append((peak_ts, peak_val))
                    if (
                        len(self.pending_peaks) >= self.config.confirmation_steps_required
                        and self.walking_confidence >= self.config.min_confidence_accept
                    ):
                        self.state = STATE_CONFIRMED_WALKING
                        for p_ts, p_val in self.pending_peaks:
                            reason = "accepted_retrospective" if p_ts < peak_ts else "accepted_confirmed"
                            if self._emit_step(p_ts, timestamp_ms, reason, p_val):
                                accepted.append(p_ts)
                        self.pending_peaks.clear()

        self._state_counts[self.state] = self._state_counts.get(self.state, 0) + 1
        return {
            "magnitude": mag,
            "gravity": self.gravity_estimate,
            "filtered": filt_val,
            "threshold": self.current_threshold,
            "confidence": self.walking_confidence,
            "cadence_spm": self.current_cadence_spm,
            "state": self.state,
            "gyro_magnitude": self.last_gyro_mag if self.gyro_available else 0.0,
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
                        "confidence": res["confidence"],
                        "cadence_spm": res["cadence_spm"],
                        "state": res["state"],
                        "gyro_magnitude_rads": res["gyro_magnitude"],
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
            candidates=list(self.candidate_log[-300:]),
            streaming_compatible=True,
            estimated_state_bytes=self.estimated_state_bytes,
            mean_detection_latency_ms=round(mean_lat, 2) if mean_lat is not None else None,
            diagnostics={
                "gyro_used": self.gyro_available,
                "filter_fs_hz": round(self._filter_fs, 2),
                "rejected_sample_count": self.rejected_sample_count,
                "candidate_count": len(self.candidate_log),
                "rejected_candidate_count": sum(1 for c in self.candidate_log if not c["accepted"]),
                "state_sample_counts": dict(self._state_counts),
                "final_cadence_spm": round(self.current_cadence_spm, 1),
                "final_confidence": round(self.walking_confidence, 3),
                "autocorr_peak": round(self.autocorr_peak, 3),
                "dominant_freq_hz": round(self.dominant_freq_hz, 3),
            },
        )
