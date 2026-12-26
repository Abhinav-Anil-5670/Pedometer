"""Streaming-compatible multi-domain motion feature extraction (Phase 2.3).

All functions operate on fixed-size numeric windows (no plotting/dataset deps).
Units contract:
- Acceleration: m/s^2
- Angular velocity: rad/s
- Sampling rate: Hz
- Jerk: m/s^3

Missing gyroscope is always represented explicitly (`gyro_available: False` and
`None` values) — never treated silently as proof of stationary motion.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from algorithms.common import clamp, robust_mad


@dataclass(frozen=True)
class FeatureConfig:
    sampling_rate_hz: float = 50.0
    walk_low_hz: float = 0.60
    walk_high_hz: float = 3.15
    harmonic_high_hz: float = 6.30
    use_time: bool = True
    use_jerk: bool = True
    use_frequency: bool = True
    use_periodicity: bool = True
    use_multiaxis: bool = True
    use_gyro: bool = True


@dataclass
class MotionFeatureVector:
    window_samples: int
    sampling_rate_hz: float
    gyro_available: bool
    time: dict[str, float] = field(default_factory=dict)
    jerk: dict[str, float] = field(default_factory=dict)
    frequency: dict[str, float] = field(default_factory=dict)
    multiaxis: dict[str, float] = field(default_factory=dict)
    fusion: dict[str, float | None] = field(default_factory=dict)

    def flat(self) -> dict[str, float | None]:
        out: dict[str, float | None] = {
            "window_samples": float(self.window_samples),
            "sampling_rate_hz": float(self.sampling_rate_hz),
            "gyro_available": 1.0 if self.gyro_available else 0.0,
        }
        for prefix, d in (
            ("t_", self.time),
            ("j_", self.jerk),
            ("f_", self.frequency),
            ("m_", self.multiaxis),
            ("g_", self.fusion),
        ):
            for k, v in d.items():
                out[f"{prefix}{k}"] = v
        return out


def _skewness_kurtosis(x: np.ndarray) -> tuple[float, float]:
    n = x.size
    if n < 4:
        return 0.0, 0.0
    mu = float(np.mean(x))
    centered = x - mu
    var = float(np.mean(centered * centered))
    if var < 1e-12:
        return 0.0, 0.0
    std = math.sqrt(var)
    z = centered / std
    skew = float(np.mean(z ** 3))
    # Excess kurtosis (0 for normal distribution)
    kurt = float(np.mean(z ** 4)) - 3.0
    return skew, kurt


def _pearson(a: np.ndarray, b: np.ndarray) -> float:
    if a.size < 4 or b.size != a.size:
        return 0.0
    sa = float(np.std(a))
    sb = float(np.std(b))
    if sa < 1e-9 or sb < 1e-9:
        return 0.0
    corr = float(np.corrcoef(a, b)[0, 1])
    return 0.0 if not math.isfinite(corr) else corr


def extract_motion_features(
    ax: np.ndarray,
    ay: np.ndarray,
    az: np.ndarray,
    dyn_mag: np.ndarray,
    fs: float,
    gx: np.ndarray | None = None,
    gy: np.ndarray | None = None,
    gz: np.ndarray | None = None,
    config: FeatureConfig | None = None,
) -> MotionFeatureVector:
    """Computes interpretable motion features over a synchronized window."""
    cfg = config or FeatureConfig(sampling_rate_hz=fs)
    n = int(dyn_mag.size)
    has_gyro = (
        cfg.use_gyro
        and gx is not None
        and gy is not None
        and gz is not None
        and gx.size == n
        and gy.size == n
        and gz.size == n
        and n >= 4
        and bool(np.all(np.isfinite(gx)) and np.all(np.isfinite(gy)) and np.all(np.isfinite(gz)))
    )

    fv = MotionFeatureVector(window_samples=n, sampling_rate_hz=fs, gyro_available=has_gyro)
    if n < 8 or fs <= 0:
        return fv

    # 1. Time-domain features (dynamic magnitude in m/s^2)
    if cfg.use_time:
        mean_v = float(np.mean(dyn_mag))
        centered = dyn_mag - mean_v
        var_v = float(np.mean(centered * centered))
        rms_v = math.sqrt(float(np.mean(dyn_mag * dyn_mag)))
        p2p = float(np.max(dyn_mag) - np.min(dyn_mag))
        _, smad = robust_mad(dyn_mag.tolist())
        skew, kurt = _skewness_kurtosis(dyn_mag)
        signs = np.sign(centered)
        zcr = float(np.sum(np.diff(signs) != 0)) / max(1, n - 1)
        # Signal Magnitude Area (dynamic sum normalized per second)
        sma = float(np.mean(np.abs(ax - np.mean(ax)) + np.abs(ay - np.mean(ay)) + np.abs(az - np.mean(az))))
        fv.time = {
            "mean": round(mean_v, 4),
            "variance": round(var_v, 4),
            "rms": round(rms_v, 4),
            "ptp": round(p2p, 4),
            "mad": round(smad, 4),
            "skewness": round(skew, 4),
            "kurtosis": round(kurt, 4),
            "zcr": round(zcr, 4),
            "zcr_hz": round((zcr * fs) / 2.0, 3),
            "sma": round(sma, 4),
        }

    # 2. Jerk features (d(dyn_mag)/dt in m/s^3)
    if cfg.use_jerk and n >= 6:
        jerk = np.diff(dyn_mag) * fs
        j_rms = float(np.sqrt(np.mean(jerk * jerk)))
        _, j_kurt = _skewness_kurtosis(jerk)
        j_p2p = float(np.max(jerk) - np.min(jerk))
        fv.jerk = {
            "rms": round(j_rms, 3),
            "kurtosis": round(j_kurt, 3),
            "ptp": round(j_p2p, 3),
            "ratio_to_rms": round(j_rms / max(float(np.sqrt(np.mean(dyn_mag * dyn_mag))), 0.05), 3),
        }

    # 3. Frequency-domain & periodicity features
    if (cfg.use_frequency or cfg.use_periodicity) and n >= 16:
        x = dyn_mag - float(np.mean(dyn_mag))
        freq_out: dict[str, float] = {}

        if cfg.use_frequency:
            win = np.hanning(n)
            power = np.abs(np.fft.rfft(x * win)) ** 2
            freqs = np.fft.rfftfreq(n, d=1.0 / fs)
            valid = freqs >= 0.25
            p_valid = power[valid]
            f_valid = freqs[valid]
            total_e = float(np.sum(p_valid))

            walk_mask = (freqs >= cfg.walk_low_hz) & (freqs <= cfg.walk_high_hz)
            harm_mask = (freqs > cfg.walk_high_hz) & (freqs <= cfg.harmonic_high_hz)
            walk_e = float(np.sum(power[walk_mask]))
            harm_e = float(np.sum(power[harm_mask]))

            if total_e > 1e-12 and p_valid.size > 0:
                p_norm = p_valid / total_e
                p_nz = p_norm[p_norm > 1e-12]
                spec_entropy = float(-np.sum(p_nz * np.log(p_nz)) / math.log(max(2, p_valid.size)))
                dom_idx = int(np.argmax(p_valid))
                dom_freq = float(f_valid[dom_idx])
                concentration = float(p_valid[dom_idx] / total_e)
                band_ratio = walk_e / total_e
                harm_ratio = harm_e / max(walk_e, 1e-12)
                hf_ratio = float(np.sum(power[freqs > cfg.walk_high_hz])) / total_e
            else:
                spec_entropy = 1.0
                dom_freq = 0.0
                concentration = 0.0
                band_ratio = 0.0
                harm_ratio = 0.0
                hf_ratio = 0.0

            freq_out.update(
                {
                    "dominant_hz": round(dom_freq, 3),
                    "spectral_entropy": round(clamp(spec_entropy, 0.0, 1.0), 4),
                    "walk_band_ratio": round(clamp(band_ratio, 0.0, 1.0), 4),
                    "hf_energy_ratio": round(clamp(hf_ratio, 0.0, 1.0), 4),
                    "spectral_concentration": round(clamp(concentration, 0.0, 1.0), 4),
                    "harmonic_ratio": round(min(10.0, harm_ratio), 4),
                }
            )

        if cfg.use_periodicity:
            spec = np.fft.rfft(x, n=2 * n)
            ac_raw = np.fft.irfft(spec * np.conj(spec))[:n]
            ac = ac_raw / ac_raw[0] if ac_raw[0] > 1e-12 else np.zeros(n)
            min_lag = max(2, int(round(fs / cfg.walk_high_hz)))
            max_lag = min(n - 3, int(round(fs / cfg.walk_low_hz)))
            if max_lag > min_lag:
                seg = ac[min_lag : max_lag + 1]
                best = int(np.argmax(seg))
                ac_peak = clamp(float(max(0.0, seg[best])), 0.0, 1.0)
                ac_freq = fs / float(min_lag + best)
            else:
                ac_peak = 0.0
                ac_freq = 0.0
            freq_out.update(
                {
                    "autocorr_peak": round(ac_peak, 4),
                    "autocorr_hz": round(ac_freq, 3),
                }
            )

        fv.frequency = freq_out

    # 4. Multi-axis features (axis variance ratios, correlations, eigenvalue ratios, gravity alignment)
    if cfg.use_multiaxis and n >= 8:
        ax_c = ax - np.mean(ax)
        ay_c = ay - np.mean(ay)
        az_c = az - np.mean(az)
        vx, vy, vz = float(np.var(ax_c)), float(np.var(ay_c)), float(np.var(az_c))
        vsum = max(vx + vy + vz, 1e-12)
        ratios = sorted([vx / vsum, vy / vsum, vz / vsum], reverse=True)

        mat = np.vstack([ax_c, ay_c, az_c])
        cov = np.cov(mat)
        eigvals = np.sort(np.maximum(0.0, np.linalg.eigvalsh(cov)))[::-1]
        esum = max(float(np.sum(eigvals)), 1e-12)

        # Gravity-aligned vertical vs horizontal motion energy
        g_vec = np.array([float(np.mean(ax)), float(np.mean(ay)), float(np.mean(az))], dtype=float)
        g_norm = float(np.linalg.norm(g_vec))
        if g_norm > 4.0:
            g_hat = g_vec / g_norm
            centered_mat = np.vstack([ax_c, ay_c, az_c]).T  # (n, 3)
            proj_v = centered_mat @ g_hat
            horiz_sq = np.maximum(0.0, np.sum(centered_mat ** 2, axis=1) - proj_v ** 2)
            v_energy = float(np.mean(proj_v ** 2))
            h_energy = float(np.mean(horiz_sq))
            hv_ratio = h_energy / max(v_energy, 1e-6)
            v_frac = v_energy / max(v_energy + h_energy, 1e-12)
        else:
            hv_ratio = 1.0
            v_frac = 0.5

        fv.multiaxis = {
            "axis_ratio_max": round(ratios[0], 4),
            "axis_ratio_min": round(ratios[2], 4),
            "eig_ratio_1": round(float(eigvals[0] / esum), 4),
            "eig_ratio_2": round(float(eigvals[1] / esum), 4),
            "eig_ratio_3": round(float(eigvals[2] / esum), 4),
            "corr_xy": round(_pearson(ax_c, ay_c), 4),
            "corr_xz": round(_pearson(ax_c, az_c), 4),
            "corr_yz": round(_pearson(ay_c, az_c), 4),
            "horiz_to_vert_ratio": round(min(50.0, hv_ratio), 4),
            "vert_energy_fraction": round(clamp(v_frac, 0.0, 1.0), 4),
        }

    # 5. Sensor-fusion features (gyroscope + cross-sensor relationships)
    if has_gyro and gx is not None and gy is not None and gz is not None:
        g_mag = np.sqrt(gx * gx + gy * gy + gz * gz)
        g_rms = float(np.sqrt(np.mean(g_mag * g_mag)))
        g_std = float(np.std(g_mag))
        g_max = float(np.max(g_mag))
        a_rms = float(np.sqrt(np.mean(dyn_mag * dyn_mag)))
        g_centered = g_mag - float(np.mean(g_mag))
        a_centered = dyn_mag - float(np.mean(dyn_mag))
        ag_corr = _pearson(a_centered, g_centered)

        # Normalized phase/envelope coherence via max cross-correlation lag in +/- 200 ms
        max_lag = min(n // 3, int(round(0.2 * fs)))
        best_xcorr = abs(ag_corr)
        ga_std = float(np.std(g_centered)) * float(np.std(a_centered))
        if ga_std > 1e-9 and max_lag >= 1:
            for lag in range(-max_lag, max_lag + 1):
                if lag == 0:
                    continue
                if lag > 0:
                    c = float(np.mean(a_centered[lag:] * g_centered[:-lag])) / ga_std
                else:
                    c = float(np.mean(a_centered[:lag] * g_centered[-lag:])) / ga_std
                if abs(c) > best_xcorr:
                    best_xcorr = abs(c)

        fv.fusion = {
            "gyro_rms": round(g_rms, 4),
            "gyro_std": round(g_std, 4),
            "gyro_max": round(g_max, 4),
            "gyro_to_accel_ratio": round(min(50.0, g_rms / max(a_rms, 0.05)), 4),
            "accel_gyro_corr": round(ag_corr, 4),
            "accel_gyro_max_xcorr": round(clamp(best_xcorr, 0.0, 1.0), 4),
        }
    else:
        fv.fusion = {
            "gyro_rms": None,
            "gyro_std": None,
            "gyro_max": None,
            "gyro_to_accel_ratio": None,
            "accel_gyro_corr": None,
            "accel_gyro_max_xcorr": None,
        }

    return fv
