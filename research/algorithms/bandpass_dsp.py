"""Algorithm B — Butterworth Band-Pass DSP Step Detector.

Supports two explicit modes:
- `mode="causal"` (default): Real-time streaming compatible second-order-sections
  (`sosfilt`) causal filter with bounded `zi` state, gap re-initialization, and
  adaptive sampling-rate coefficient refresh.
- `mode="zero_phase"`: Noncausal offline research variant (`sosfiltfilt`) over
  uniformly resampled data for zero phase delay comparison. NEVER use offline
  mode directly for streaming mobile deployment.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd
from scipy.signal import butter, sosfilt, sosfilt_zi, sosfiltfilt

from algorithms.base import AlgorithmResult, StepAlgorithm
from algorithms.common import (
    MAX_PLAUSIBLE_ACCEL_MPS2,
    FloatRingBuffer,
    clamp,
    effective_alpha,
    estimate_sampling_hz,
    is_valid_vector,
    robust_mad,
)


@dataclass(frozen=True)
class BandpassDspConfig:
    sampling_rate_hz: float = 50.0
    lowcut_hz: float = 0.60
    highcut_hz: float = 3.10
    filter_order: int = 2
    mode: str = "causal"  # "causal" | "zero_phase"
    gravity_alpha: float = 0.92
    stats_window_seconds: float = 2.0
    mad_multiplier: float = 1.60
    min_threshold_mps2: float = 0.55
    max_threshold_mps2: float = 3.00
    hysteresis_ratio: float = 0.40
    min_step_interval_ms: float = 280.0
    max_bout_interval_ms: float = 2200.0
    max_sample_gap_ms: float = 4000.0
    confirmation_steps_required: int = 2
    max_plausible_accel_mps2: float = MAX_PLAUSIBLE_ACCEL_MPS2

    def validate(self) -> None:
        if self.mode not in ("causal", "zero_phase"):
            raise ValueError("mode must be 'causal' or 'zero_phase'")
        if self.sampling_rate_hz <= 0:
            raise ValueError("sampling_rate_hz must be > 0")
        nyq = 0.5 * self.sampling_rate_hz
        if not (0.05 < self.lowcut_hz < self.highcut_hz < nyq):
            raise ValueError(
                f"band-pass cutoffs ({self.lowcut_hz}, {self.highcut_hz}) must lie inside (0.05, {nyq})"
            )
        if self.filter_order < 1 or self.filter_order > 6:
            raise ValueError("filter_order must be in [1, 6]")


class BandpassDspDetector(StepAlgorithm):
    """Butterworth band-pass DSP detector (causal streaming or offline zero-phase)."""

    def __init__(self, config: BandpassDspConfig | None = None) -> None:
        self.config = config or BandpassDspConfig()
        self.config.validate()
        self.streaming_compatible = self.config.mode == "causal"
        self.algorithm_id = (
            "bandpass_causal" if self.config.mode == "causal" else "bandpass_zero_phase_offline"
        )
        self._build_filter(self.config.sampling_rate_hz)
        self._window_len = max(15, int(round(self.config.stats_window_seconds * self.config.sampling_rate_hz)))
        self._sig_buf = FloatRingBuffer(self._window_len)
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
        self._zi_template = sosfilt_zi(self._sos)

    def reset(self) -> None:
        self._zi = np.zeros_like(self._zi_template)
        self._sig_buf.clear()
        self.gravity_estimate: float | None = None
        self.last_timestamp_ms: float | None = None
        self.prev_filt: float = 0.0
        self.prev_prev_filt: float = 0.0
        self.armed: bool = True
        self.last_peak_ts_ms: float | None = None
        self.pending_peaks: list[float] = []
        self.bout_active: bool = False
        self.accepted_step_count: int = 0
        self.rejected_sample_count: int = 0
        self.candidate_log: list[dict[str, Any]] = []
        self.latencies_ms: list[float] = []
        self.current_threshold: float = self.config.min_threshold_mps2

    @property
    def estimated_state_bytes(self) -> int:
        return int(self._zi.nbytes + self._sos.nbytes + self._sig_buf.estimated_bytes + 512)

    def _adaptive_threshold(self) -> float:
        if len(self._sig_buf) < 12:
            return self.config.min_threshold_mps2
        _, scaled_mad = robust_mad([abs(v) for v in self._sig_buf.values()])
        return clamp(
            scaled_mad * self.config.mad_multiplier,
            self.config.min_threshold_mps2,
            self.config.max_threshold_mps2,
        )

    def _detect_from_filtered_sample(self, filt_val: float, dt_ms: float, ts_ms: float) -> list[float]:
        self._sig_buf.append(filt_val)
        self.current_threshold = self._adaptive_threshold()
        hyst = self.current_threshold * self.config.hysteresis_ratio
        if not self.armed and self.prev_filt < hyst:
            self.armed = True

        if (
            self.last_peak_ts_ms is not None
            and ts_ms - self.last_peak_ts_ms > self.config.max_bout_interval_ms
        ):
            if self.pending_peaks and not self.bout_active:
                for p in self.pending_peaks:
                    self.candidate_log.append(
                        {"t_ms": p, "accepted": False, "reason": "unconfirmed_bout_expired"}
                    )
            self.pending_peaks.clear()
            self.bout_active = False

        is_peak = (
            self.armed
            and self.prev_filt >= self.current_threshold
            and self.prev_filt > self.prev_prev_filt
            and self.prev_filt >= filt_val
        )
        self.prev_prev_filt = self.prev_filt
        self.prev_filt = filt_val

        if not is_peak:
            return []

        peak_ts = ts_ms - dt_ms
        if self.last_peak_ts_ms is not None and peak_ts - self.last_peak_ts_ms < self.config.min_step_interval_ms:
            self.candidate_log.append({"t_ms": peak_ts, "accepted": False, "reason": "below_min_step_interval"})
            return []

        self.last_peak_ts_ms = peak_ts
        self.armed = False

        if self.bout_active:
            self.accepted_step_count += 1
            self.latencies_ms.append(ts_ms - peak_ts)
            self.candidate_log.append({"t_ms": peak_ts, "accepted": True, "reason": "accepted_confirmed"})
            return [peak_ts]

        self.pending_peaks.append(peak_ts)
        if len(self.pending_peaks) >= self.config.confirmation_steps_required:
            self.bout_active = True
            flushed = list(self.pending_peaks)
            for p in flushed:
                self.accepted_step_count += 1
                self.latencies_ms.append(ts_ms - p)
                self.candidate_log.append({"t_ms": p, "accepted": True, "reason": "accepted_retrospective"})
            self.pending_peaks.clear()
            return flushed
        return []

    def process_sample(self, x: float, y: float, z: float, timestamp_ms: float) -> dict[str, Any]:
        """Causal single-sample streaming step."""
        if not is_valid_vector(x, y, z, timestamp_ms):
            self.rejected_sample_count += 1
            return {"accepted": [], "rejected": True}
        mag = math.sqrt(x * x + y * y + z * z)
        if not math.isfinite(mag) or mag > self.config.max_plausible_accel_mps2:
            self.rejected_sample_count += 1
            return {"accepted": [], "rejected": True}
        if self.last_timestamp_ms is not None and timestamp_ms <= self.last_timestamp_ms:
            self.rejected_sample_count += 1
            return {"accepted": [], "rejected": True}

        nominal_dt = 1000.0 / self._filter_fs
        dt_ms = nominal_dt
        if self.last_timestamp_ms is not None:
            dt_ms = timestamp_ms - self.last_timestamp_ms
            if dt_ms > self.config.max_sample_gap_ms:
                # Re-initialize filter state cleanly after discontinuity
                self._zi = np.zeros_like(self._zi_template)
                self.gravity_estimate = mag
                self.prev_filt = 0.0
                self.prev_prev_filt = 0.0
                self._sig_buf.clear()
                self.pending_peaks.clear()
                self.bout_active = False
                self.armed = True
                self.last_peak_ts_ms = None

        self.last_timestamp_ms = timestamp_ms
        g_alpha = effective_alpha(self.config.gravity_alpha, dt_ms, nominal_dt)
        if self.gravity_estimate is None:
            self.gravity_estimate = mag
        else:
            self.gravity_estimate = g_alpha * self.gravity_estimate + (1.0 - g_alpha) * mag

        dyn = mag - self.gravity_estimate
        filt_arr, self._zi = sosfilt(self._sos, [dyn], zi=self._zi)
        filt_val = float(filt_arr[0])
        accepted = self._detect_from_filtered_sample(filt_val, dt_ms, timestamp_ms)
        return {
            "magnitude": mag,
            "gravity": self.gravity_estimate,
            "filtered": filt_val,
            "threshold": self.current_threshold,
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

        events: list[float] = []
        trace_rows: list[dict[str, float]] = []

        if self.config.mode == "causal":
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
                        }
                    )
        else:
            # Offline zero-phase research path (uniform resample -> sosfiltfilt per contiguous segment)
            clean = accelerometer.dropna(subset=["relative_ms", "x_mps2", "y_mps2", "z_mps2"]).copy()
            clean = clean.drop_duplicates(subset=["relative_ms"]).sort_values("relative_ms")
            if len(clean) >= 16:
                t_arr = clean["relative_ms"].to_numpy(dtype=float)
                mag_arr = np.sqrt(
                    clean["x_mps2"].to_numpy(dtype=float) ** 2
                    + clean["y_mps2"].to_numpy(dtype=float) ** 2
                    + clean["z_mps2"].to_numpy(dtype=float) ** 2
                )
                # Split across large timestamp discontinuities before zero-phase filtering
                split_idx = [0] + [i for i in range(1, len(t_arr)) if (t_arr[i] - t_arr[i - 1]) > self.config.max_sample_gap_ms] + [len(t_arr)]
                dt_nom = 1000.0 / self._filter_fs
                for s_i in range(len(split_idx) - 1):
                    a, b = split_idx[s_i], split_idx[s_i + 1]
                    seg_t = t_arr[a:b]
                    seg_m = mag_arr[a:b]
                    if len(seg_t) < 16:
                        continue
                    t_u = np.arange(seg_t[0], seg_t[-1] + dt_nom * 0.5, dt_nom)
                    m_u = np.interp(t_u, seg_t, seg_m)
                    dyn_u = m_u - float(np.median(m_u))
                    padlen = min(3 * (self._sos.shape[0] * 2 + 1), len(dyn_u) - 1)
                    if padlen < 3:
                        continue
                    filt_u = sosfiltfilt(self._sos, dyn_u, padlen=padlen)
                    self.prev_filt = 0.0
                    self.prev_prev_filt = 0.0
                    self.armed = True
                    self.pending_peaks.clear()
                    self.bout_active = False
                    self.last_peak_ts_ms = None
                    self._sig_buf.clear()
                    for idx_u in range(len(t_u)):
                        ts_u = float(t_u[idx_u])
                        fv = float(filt_u[idx_u])
                        acc = self._detect_from_filtered_sample(fv, dt_nom, ts_u)
                        if acc:
                            events.extend(acc)
                        trace_rows.append(
                            {
                                "relative_ms": ts_u,
                                "magnitude_mps2": float(m_u[idx_u]),
                                "gravity_mps2": float(np.median(m_u)),
                                "filtered_mps2": fv,
                                "threshold_mps2": self.current_threshold,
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
            streaming_compatible=self.streaming_compatible,
            estimated_state_bytes=self.estimated_state_bytes,
            mean_detection_latency_ms=round(mean_lat, 2) if mean_lat is not None else None,
            diagnostics={
                "mode": self.config.mode,
                "filter_fs_hz": round(self._filter_fs, 2),
                "lowcut_hz": self.config.lowcut_hz,
                "highcut_hz": self.config.highcut_hz,
                "filter_order": self.config.filter_order,
                "rejected_sample_count": self.rejected_sample_count,
                "candidate_count": len(self.candidate_log),
            },
        )
