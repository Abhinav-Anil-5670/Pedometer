"""Algorithm C — Sliding-Window Periodicity Walking Detector.

Uses bounded sliding-window autocorrelation, FFT dominant frequency & in-band
energy ratio, cadence stability, and RMS motion energy to compute a rhythm
confidence score in [0, 1] supporting walking-state recognition and step gating.

Note: High periodicity alone CANNOT distinguish genuine walking from rhythmic
walking-frequency hand shaking.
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
class PeriodicityConfig:
    sampling_rate_hz: float = 50.0
    window_seconds: float = 2.5
    hop_samples: int = 10  # ~200 ms at 50 Hz
    gravity_alpha: float = 0.90
    smoothing_alpha: float = 0.35
    min_walk_freq_hz: float = 0.65  # ~39 spm
    max_walk_freq_hz: float = 3.20  # ~192 spm
    min_rms_mps2: float = 0.35
    min_autocorr_peak: float = 0.35
    min_confidence: float = 0.45
    min_threshold_mps2: float = 0.60
    hysteresis_ratio: float = 0.45
    min_step_interval_ms: float = 290.0
    max_sample_gap_ms: float = 4000.0
    use_fft_check: bool = True


def compute_window_periodicity(
    signal: np.ndarray,
    fs: float,
    min_walk_freq_hz: float = 0.65,
    max_walk_freq_hz: float = 3.20,
    use_fft_check: bool = True,
) -> dict[str, Any]:
    """Computes normalized autocorrelation, dominant frequency, energy ratio, and confidence."""
    n = len(signal)
    if n < 16 or fs <= 0:
        return {
            "rms": 0.0,
            "autocorr_peak": 0.0,
            "dominant_freq_hz": 0.0,
            "in_band_energy_ratio": 0.0,
            "lag_ms": 0.0,
            "autocorr": np.zeros(0),
        }

    x = signal - float(np.mean(signal))
    rms = float(np.sqrt(np.mean(x * x)))
    if rms < 1e-6:
        return {
            "rms": rms,
            "autocorr_peak": 0.0,
            "dominant_freq_hz": 0.0,
            "in_band_energy_ratio": 0.0,
            "lag_ms": 0.0,
            "autocorr": np.zeros(n),
        }

    # Unbiased normalized autocorrelation via FFT (fast O(n log n))
    spec = np.fft.rfft(x, n=2 * n)
    raw_ac = np.fft.irfft(spec * np.conj(spec))[:n]
    denom = raw_ac[0] if raw_ac[0] > 1e-12 else 1.0
    ac = raw_ac / denom

    min_lag = max(2, int(round(fs / max_walk_freq_hz)))
    max_lag = min(n - 4, int(round(fs / min_walk_freq_hz)))
    if max_lag <= min_lag:
        peak_val = 0.0
        best_lag = 0
    else:
        segment = ac[min_lag : max_lag + 1]
        best_idx = int(np.argmax(segment))
        peak_val = float(max(0.0, segment[best_idx]))
        best_lag = min_lag + best_idx

    lag_ms = (best_lag / fs) * 1000.0 if best_lag > 0 else 0.0
    dom_freq = (fs / best_lag) if best_lag > 0 else 0.0
    in_band_ratio = 0.5

    if use_fft_check:
        win = np.hanning(n)
        fft_mag2 = np.abs(np.fft.rfft(x * win)) ** 2
        freqs = np.fft.rfftfreq(n, d=1.0 / fs)
        total_e = float(np.sum(fft_mag2[freqs >= 0.25]))
        walk_mask = (freqs >= min_walk_freq_hz) & (freqs <= max_walk_freq_hz)
        walk_e = float(np.sum(fft_mag2[walk_mask]))
        in_band_ratio = (walk_e / total_e) if total_e > 1e-12 else 0.0
        if np.any(walk_mask):
            wf = freqs[walk_mask]
            wp = fft_mag2[walk_mask]
            fft_dom = float(wf[int(np.argmax(wp))])
            if peak_val < 0.25:
                dom_freq = fft_dom

    return {
        "rms": rms,
        "autocorr_peak": clamp(peak_val, 0.0, 1.0),
        "dominant_freq_hz": round(dom_freq, 3),
        "in_band_energy_ratio": clamp(in_band_ratio, 0.0, 1.0),
        "lag_ms": lag_ms,
        "autocorr": ac[: max_lag + 1] if max_lag > 0 else ac,
    }


class PeriodicityWalkingDetector(StepAlgorithm):
    """Streaming periodicity-gated step detector (Algorithm C)."""

    algorithm_id = "periodicity_autocorr"
    streaming_compatible = True

    def __init__(self, config: PeriodicityConfig | None = None) -> None:
        self.config = config or PeriodicityConfig()
        self._win_len = max(32, int(round(self.config.window_seconds * self.config.sampling_rate_hz)))
        self._buf = FloatRingBuffer(self._win_len)
        self._freq_hist = FloatRingBuffer(6)
        self.reset()

    def reset(self) -> None:
        self._buf.clear()
        self._freq_hist.clear()
        self.gravity_estimate: float | None = None
        self.smoothed: float = 0.0
        self.prev_smoothed: float = 0.0
        self.prev_prev_smoothed: float = 0.0
        self.last_ts_ms: float | None = None
        self.last_peak_ts_ms: float | None = None
        self.armed: bool = True
        self._hop_counter: int = 0
        self.confidence: float = 0.0
        self.dominant_freq_hz: float = 0.0
        self.in_band_ratio: float = 0.0
        self.autocorr_peak: float = 0.0
        self.state: str = "stationary"
        self.accepted_step_count: int = 0
        self.last_autocorr: np.ndarray = np.zeros(0)
        self.pending_peaks: list[float] = []
        self.candidate_log: list[dict[str, Any]] = []
        self.latencies_ms: list[float] = []

    @property
    def estimated_state_bytes(self) -> int:
        return self._buf.estimated_bytes + self._freq_hist.estimated_bytes + 1024

    def _update_periodicity(self) -> None:
        if len(self._buf) < max(25, self._win_len // 2):
            return
        arr = np.array(self._buf.values(), dtype=float)
        metrics = compute_window_periodicity(
            arr,
            self.config.sampling_rate_hz,
            self.config.min_walk_freq_hz,
            self.config.max_walk_freq_hz,
            self.config.use_fft_check,
        )
        self.last_autocorr = metrics["autocorr"]
        self.autocorr_peak = metrics["autocorr_peak"]
        self.dominant_freq_hz = metrics["dominant_freq_hz"]
        self.in_band_ratio = metrics["in_band_energy_ratio"]
        rms = metrics["rms"]

        if rms < self.config.min_rms_mps2:
            self.confidence = 0.0
            self.state = "stationary"
            self._freq_hist.clear()
            return

        if self.dominant_freq_hz > 0:
            self._freq_hist.append(self.dominant_freq_hz)
        freq_vals = self._freq_hist.values()
        if len(freq_vals) >= 2:
            std_f = float(np.std(freq_vals))
            stability = clamp(1.0 - std_f / 0.8, 0.0, 1.0)
        else:
            stability = 0.6

        energy_score = clamp((rms - self.config.min_rms_mps2) / 1.5, 0.0, 1.0)
        self.confidence = clamp(
            0.40 * self.autocorr_peak
            + 0.30 * self.in_band_ratio
            + 0.20 * stability
            + 0.10 * energy_score,
            0.0,
            1.0,
        )
        if self.confidence >= self.config.min_confidence and self.autocorr_peak >= self.config.min_autocorr_peak:
            self.state = "walking"
        elif rms >= self.config.min_rms_mps2:
            self.state = "ambiguous"
        else:
            self.state = "stationary"

    def process_sample(self, x: float, y: float, z: float, timestamp_ms: float) -> dict[str, Any]:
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
                self._buf.clear()
                self._freq_hist.clear()
                self.gravity_estimate = mag
                self.smoothed = 0.0
                self.prev_smoothed = 0.0
                self.prev_prev_smoothed = 0.0
                self.pending_peaks.clear()
                self.last_peak_ts_ms = None
                self.armed = True
                self.confidence = 0.0
                self.state = "stationary"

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
        self._buf.append(self.smoothed)

        self._hop_counter += 1
        if self._hop_counter >= self.config.hop_samples:
            self._hop_counter = 0
            self._update_periodicity()

        # Expire stale pending candidates
        if self.pending_peaks and (timestamp_ms - self.pending_peaks[0] > 3000.0):
            for p in self.pending_peaks:
                self.candidate_log.append({"t_ms": p, "accepted": False, "reason": "low_periodicity_expired"})
            self.pending_peaks.clear()

        # Flush pending candidates retroactively once walking rhythm confirms
        accepted: list[float] = []
        if self.state == "walking" and self.pending_peaks:
            for p in self.pending_peaks:
                self.accepted_step_count += 1
                self.latencies_ms.append(timestamp_ms - p)
                self.candidate_log.append({"t_ms": p, "accepted": True, "reason": "accepted_by_rhythm_confirm"})
                accepted.append(p)
            self.pending_peaks.clear()

        _, smad = robust_mad(self._buf.values()) if len(self._buf) >= 12 else (0.0, 0.0)
        thr = max(self.config.min_threshold_mps2, 1.35 * smad)
        if not self.armed and self.prev_smoothed < thr * self.config.hysteresis_ratio:
            self.armed = True

        is_peak = (
            self.armed
            and self.prev_smoothed >= thr
            and self.prev_smoothed > self.prev_prev_smoothed
            and self.prev_smoothed >= self.smoothed
        )
        if is_peak:
            peak_ts = timestamp_ms - dt_ms
            if self.last_peak_ts_ms is None or (peak_ts - self.last_peak_ts_ms) >= self.config.min_step_interval_ms:
                self.last_peak_ts_ms = peak_ts
                self.armed = False
                if self.state == "walking":
                    self.accepted_step_count += 1
                    self.latencies_ms.append(timestamp_ms - peak_ts)
                    self.candidate_log.append({"t_ms": peak_ts, "accepted": True, "reason": "accepted_periodic"})
                    accepted.append(peak_ts)
                else:
                    self.pending_peaks.append(peak_ts)

        return {
            "magnitude": mag,
            "gravity": self.gravity_estimate,
            "filtered": self.smoothed,
            "threshold": thr,
            "confidence": self.confidence,
            "dominant_freq_hz": self.dominant_freq_hz,
            "cadence_spm": self.dominant_freq_hz * 60.0 if self.state == "walking" else 0.0,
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
                        "confidence": res["confidence"],
                        "cadence_spm": res["cadence_spm"],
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
                "final_confidence": round(self.confidence, 3),
                "dominant_freq_hz": round(self.dominant_freq_hz, 3),
                "in_band_energy_ratio": round(self.in_band_ratio, 3),
                "autocorr_peak": round(self.autocorr_peak, 3),
                "window_seconds": self.config.window_seconds,
            },
        )
