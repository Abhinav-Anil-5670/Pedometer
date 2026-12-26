"""Headless Matplotlib visualizations for Phase 2.2 DSP analysis and comparison."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from algorithms.base import AlgorithmResult
from algorithms.periodicity import compute_window_periodicity
from preprocessing.dataset import ResearchDataset


def plot_recording_analysis(
    dataset: ResearchDataset,
    algo_result: AlgorithmResult,
    output_path: str | Path,
) -> Path:
    """Generates a 6-panel deep DSP diagnostic figure for a single recording."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    accel = dataset.accelerometer
    t_sec = accel["relative_ms"].to_numpy(dtype=float) / 1000.0
    trace = algo_result.trace

    fig, axes = plt.subplots(6, 1, figsize=(13, 16), sharex=False)
    synthetic_tag = " [SYNTHETIC]" if dataset.synthetic else ""
    fig.suptitle(
        f"Pedometer DSP Analysis ({algo_result.algorithm_id}) — {dataset.recording_id}{synthetic_tag}\n"
        f"Activity: {dataset.ground_truth.get('activity', 'unknown')} | "
        f"GT: {dataset.ground_truth.get('manualStepCount')} | "
        f"Detected: {algo_result.step_count} | "
        f"Measured: {dataset.quality['accelerometer']['measured_sampling_hz']:.1f} Hz",
        fontsize=12,
        fontweight="bold",
    )

    # Panel 1: Raw accel + gyro magnitude
    ax1 = axes[0]
    ax1.plot(t_sec, accel["x_mps2"], label="Accel X", linewidth=0.7, alpha=0.75)
    ax1.plot(t_sec, accel["y_mps2"], label="Accel Y", linewidth=0.7, alpha=0.75)
    ax1.plot(t_sec, accel["z_mps2"], label="Accel Z", linewidth=0.7, alpha=0.75)
    if dataset.gyroscope is not None and not dataset.gyroscope.empty:
        g_sec = dataset.gyroscope["relative_ms"].to_numpy(dtype=float) / 1000.0
        ax1b = ax1.twinx()
        ax1b.plot(g_sec, dataset.gyroscope["magnitude_rads"], label="Gyro |w|", color="#6b7280", linewidth=0.8, alpha=0.7)
        ax1b.set_ylabel("rad/s", color="#6b7280")
    ax1.set_ylabel("m/s²")
    ax1.set_title("Raw Accelerometer X/Y/Z & Gyroscope Magnitude")
    ax1.legend(loc="upper right", ncol=3, fontsize=8)
    ax1.grid(True, alpha=0.3)

    # Panel 2: Filtered signal, adaptive threshold, accepted/rejected candidates
    ax2 = axes[1]
    if trace is not None and not trace.empty:
        tr_sec = trace["relative_ms"].to_numpy(dtype=float) / 1000.0
        ax2.plot(tr_sec, trace["filtered_mps2"], label="Filtered Signal", color="#15803d", linewidth=1.0)
        if "threshold_mps2" in trace.columns:
            ax2.plot(tr_sec, trace["threshold_mps2"], label="Adaptive Threshold", color="#d62728", linestyle="--", linewidth=0.9)
    acc_c = [c for c in algo_result.candidates if c.get("accepted")]
    rej_c = [c for c in algo_result.candidates if not c.get("accepted") and c.get("t_ms") is not None]
    if acc_c:
        ax2.scatter([c["t_ms"] / 1000.0 for c in acc_c], [c.get("val", 1.0) for c in acc_c], marker="v", color="#15803d", s=32, label="Accepted", zorder=5)
    if rej_c:
        ax2.scatter([c["t_ms"] / 1000.0 for c in rej_c], [c.get("val", 0.5) or 0.5 for c in rej_c], marker="x", color="#dc2626", s=26, label="Rejected", zorder=5)
    ax2.set_ylabel("m/s²")
    ax2.set_title("Filtered Signal, Adaptive Threshold & Step Candidates")
    ax2.legend(loc="upper right", ncol=4, fontsize=8)
    ax2.grid(True, alpha=0.3)

    # Panel 3: Walking confidence & state
    ax3 = axes[2]
    if trace is not None and "confidence" in trace.columns:
        tr_sec = trace["relative_ms"].to_numpy(dtype=float) / 1000.0
        ax3.plot(tr_sec, trace["confidence"], label="Walking Confidence", color="#2563eb", linewidth=1.0)
        ax3.set_ylim(-0.05, 1.05)
        ax3.legend(loc="upper right", fontsize=8)
    else:
        ax3.text(0.5, 0.5, "Confidence trace not emitted by this algorithm", ha="center", va="center", transform=ax3.transAxes)
    ax3.set_ylabel("Confidence")
    ax3.set_title("Walking Confidence (0–1)")
    ax3.grid(True, alpha=0.3)

    # Panel 4: Estimated cadence
    ax4 = axes[3]
    if trace is not None and "cadence_spm" in trace.columns:
        tr_sec = trace["relative_ms"].to_numpy(dtype=float) / 1000.0
        ax4.plot(tr_sec, trace["cadence_spm"], label="Estimated Cadence (spm)", color="#7c3aed", linewidth=1.0)
        ax4.legend(loc="upper right", fontsize=8)
    else:
        ax4.text(0.5, 0.5, "Cadence trace not emitted by this algorithm", ha="center", va="center", transform=ax4.transAxes)
    ax4.set_ylabel("steps/min")
    ax4.set_title("Estimated Walking Cadence")
    ax4.grid(True, alpha=0.3)

    # Panel 5: Autocorrelation & FFT Spectrum (first 3s or full filtered signal)
    ax5 = axes[4]
    if trace is not None and len(trace) >= 32:
        sig = trace["filtered_mps2"].to_numpy(dtype=float)
        fs = float(dataset.requested_hz)
        per = compute_window_periodicity(sig[: min(len(sig), 400)], fs)
        ac = per["autocorr"]
        lags_s = np.arange(len(ac)) / fs
        ax5.plot(lags_s, ac, label=f"Autocorrelation (dom={per['dominant_freq_hz']:.2f} Hz)", color="#0d9488", linewidth=1.0)
        ax5.set_xlabel("Lag (s)")
        ax5.set_ylabel("Norm R(lag)")
        ax5.legend(loc="upper right", fontsize=8)
    ax5.set_title("Autocorrelation Profile")
    ax5.grid(True, alpha=0.3)

    # Panel 6: Cumulative step counts
    ax6 = axes[5]
    if algo_result.step_timestamps_ms:
        sw_sec = np.array(algo_result.step_timestamps_ms) / 1000.0
        ax6.step(sw_sec, np.arange(1, len(sw_sec) + 1), where="post", label=f"{algo_result.algorithm_id} ({len(sw_sec)})", color="#15803d")
    gt_count = dataset.ground_truth.get("manualStepCount")
    if gt_count is not None:
        ax6.axhline(gt_count, color="#111827", linestyle="--", linewidth=0.9, label=f"Ground Truth ({gt_count})")
    ax6.set_xlabel("Time (seconds)")
    ax6.set_ylabel("Steps")
    ax6.set_title("Cumulative Detected Steps vs Ground Truth")
    ax6.legend(loc="upper left", fontsize=8)
    ax6.grid(True, alpha=0.3)

    fig.tight_layout(rect=[0, 0, 1, 0.95])
    fig.savefig(out, dpi=120)
    plt.close(fig)
    return out


def plot_algorithm_comparison(
    summary: dict[str, Any],
    output_path: str | Path,
) -> Path:
    """Plots aggregate MAE, Mean APE, and zero-GT false steps across algorithms."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    algos = list(summary["aggregates"].keys())
    maes = [summary["aggregates"][a]["mean_absolute_error"] or 0.0 for a in algos]
    apes = [summary["aggregates"][a]["mean_absolute_percentage_error"] or 0.0 for a in algos]
    fp_zeros = [summary["aggregates"][a]["total_false_steps_on_zero_gt"] or 0 for a in algos]

    x = np.arange(len(algos))
    fig, axes = plt.subplots(3, 1, figsize=(12, 10), sharex=True)
    fig.suptitle(
        "Algorithm Comparison — Synthetic Held-Out Validation Set [SYNTHETIC ONLY]",
        fontsize=13,
        fontweight="bold",
    )

    axes[0].bar(x, maes, color="#2563eb")
    axes[0].set_ylabel("Steps")
    axes[0].set_title("Mean Absolute Error (lower is better)")
    axes[0].grid(axis="y", alpha=0.3)

    axes[1].bar(x, apes, color="#15803d")
    axes[1].set_ylabel("% Error")
    axes[1].set_title("Mean Absolute Percentage Error on Nonzero GT (lower is better)")
    axes[1].grid(axis="y", alpha=0.3)

    axes[2].bar(x, fp_zeros, color="#dc2626")
    axes[2].set_ylabel("False Steps")
    axes[2].set_title("Total False Steps on Zero-Step Activities (lower is better)")
    axes[2].set_xticks(x)
    axes[2].set_xticklabels(algos, rotation=20, ha="right", fontsize=9)
    axes[2].grid(axis="y", alpha=0.3)

    fig.tight_layout(rect=[0, 0, 1, 0.94])
    fig.savefig(out, dpi=120)
    plt.close(fig)
    return out


def plot_frequency_spectrum(
    dataset: ResearchDataset,
    output_path: str | Path,
) -> Path:
    """Plots Hanning-windowed FFT magnitude spectrum highlighting the walking band."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    mag = dataset.accelerometer["magnitude_mps2"].to_numpy(dtype=float)
    x = mag - float(np.mean(mag))
    fs = float(dataset.requested_hz)
    win = np.hanning(len(x))
    freqs = np.fft.rfftfreq(len(x), d=1.0 / fs)
    amp = np.abs(np.fft.rfft(x * win)) * (2.0 / max(1, np.sum(win)))

    fig, ax = plt.subplots(figsize=(10, 4))
    ax.plot(freqs, amp, color="#2563eb", linewidth=1.0)
    ax.axvspan(0.60, 3.15, color="#15803d", alpha=0.14, label="Walking Band (0.60–3.15 Hz)")
    ax.set_xlim(0, min(10.0, fs / 2.0))
    ax.set_xlabel("Frequency (Hz)")
    ax.set_ylabel("Amplitude (m/s²)")
    tag = " [SYNTHETIC]" if dataset.synthetic else ""
    ax.set_title(f"FFT Magnitude Spectrum — {dataset.recording_id}{tag}")
    ax.legend(loc="upper right", fontsize=8)
    ax.grid(True, alpha=0.3)
    fig.tight_layout()
    fig.savefig(out, dpi=120)
    plt.close(fig)
    return out
