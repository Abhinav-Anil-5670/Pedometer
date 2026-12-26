"""Multi-algorithm benchmark & parameter optimization runner for Phase 2.2."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

RESEARCH_ROOT = Path(__file__).resolve().parent.parent
if str(RESEARCH_ROOT) not in sys.path:
    sys.path.insert(0, str(RESEARCH_ROOT))

from algorithms.adaptive_peak import AdaptivePeakConfig, AdaptivePeakDetector
from algorithms.bandpass_dsp import BandpassDspConfig, BandpassDspDetector
from algorithms.baseline_ema import BaselineEmaStepDetector
from algorithms.hybrid_dsp import HybridAdaptiveDspEngine, HybridDspConfig
from algorithms.periodicity import PeriodicityWalkingDetector
from algorithms.sensor_fusion import AccelGyroFusionDetector
from evaluation.benchmark import aggregate_benchmarks, compute_count_metrics, match_step_events
from evaluation.optimizer import search_parameters
from preprocessing.dataset import load_dataset
from scripts.generate_synthetic import DEV_DIR, VAL_DIR, generate_phase22_splits
from visualization.plots import (
    plot_algorithm_comparison,
    plot_frequency_spectrum,
    plot_recording_analysis,
)


def build_algorithms() -> list[Any]:
    return [
        BaselineEmaStepDetector(),
        AdaptivePeakDetector(),
        BandpassDspDetector(BandpassDspConfig(mode="causal")),
        BandpassDspDetector(BandpassDspConfig(mode="zero_phase")),
        PeriodicityWalkingDetector(),
        AccelGyroFusionDetector(),
        HybridAdaptiveDspEngine(),
    ]


def run_benchmark(dataset_dir: Path, label: str) -> dict[str, Any]:
    paths = sorted(dataset_dir.glob("*.zip"))
    datasets = [load_dataset(p) for p in paths]
    algos = build_algorithms()

    per_algo_metrics: dict[str, list[dict[str, Any]]] = {a.algorithm_id: [] for a in algos}
    meta_info: dict[str, dict[str, Any]] = {}
    detail_rows: list[dict[str, Any]] = []

    for ds in datasets:
        gt_count = ds.ground_truth.get("manualStepCount")
        gt_ts = ds.ground_truth.get("stepTimestampsRelativeMs") or []
        accel_q = ds.quality["accelerometer"]
        row: dict[str, Any] = {
            "recording_id": ds.recording_id,
            "activity": ds.ground_truth.get("activity"),
            "synthetic": ds.synthetic,
            "ground_truth": gt_count,
            "results": {},
        }
        for algo in algos:
            res = algo.run(ds.accelerometer, ds.gyroscope, ds.metadata)
            cm = compute_count_metrics(
                detected_steps=res.step_count,
                ground_truth_steps=gt_count,
                processing_time_ms=res.processing_time_ms,
                duration_ms=accel_q["duration_ms"],
                measured_sampling_hz=accel_q["measured_sampling_hz"],
            )
            em = None
            if gt_ts:
                em = match_step_events(res.step_timestamps_ms, gt_ts, tolerance_ms=250.0)
            entry = {
                **cm,
                "event_level": em,
                "mean_detection_latency_ms": res.mean_detection_latency_ms,
                "estimated_state_bytes": res.estimated_state_bytes,
                "streaming_compatible": res.streaming_compatible,
            }
            per_algo_metrics[algo.algorithm_id].append(entry)
            row["results"][algo.algorithm_id] = entry
            meta_info[algo.algorithm_id] = {
                "streaming_compatible": res.streaming_compatible,
                "estimated_state_bytes": res.estimated_state_bytes,
            }
        detail_rows.append(row)

    aggregates = {aid: aggregate_benchmarks(metrics) for aid, metrics in per_algo_metrics.items()}
    avg_proc = {
        aid: round(
            sum(m["processing_time_ms"] or 0.0 for m in metrics) / max(1, len(metrics)), 3
        )
        for aid, metrics in per_algo_metrics.items()
    }
    avg_lat = {
        aid: (
            round(
                sum(m["mean_detection_latency_ms"] for m in metrics if m["mean_detection_latency_ms"] is not None)
                / max(1, sum(1 for m in metrics if m["mean_detection_latency_ms"] is not None)),
                2,
            )
            if any(m["mean_detection_latency_ms"] is not None for m in metrics)
            else None
        )
        for aid, metrics in per_algo_metrics.items()
    }

    return {
        "split": label,
        "synthetic_only": all(d.synthetic for d in datasets),
        "dataset_count": len(datasets),
        "algorithm_meta": meta_info,
        "aggregates": aggregates,
        "avg_processing_time_ms": avg_proc,
        "avg_detection_latency_ms": avg_lat,
        "details": detail_rows,
    }


def main() -> None:
    if not DEV_DIR.exists() or not VAL_DIR.exists():
        generate_phase22_splits()

    outputs = RESEARCH_ROOT / "outputs"
    outputs.mkdir(parents=True, exist_ok=True)

    dev_summary = run_benchmark(DEV_DIR, "synthetic_dev")
    val_summary = run_benchmark(VAL_DIR, "synthetic_val")

    # Demonstrate reproducible parameter optimization (dev -> held-out val)
    dev_datasets = [load_dataset(p) for p in sorted(DEV_DIR.glob("*.zip"))]
    val_datasets = [load_dataset(p) for p in sorted(VAL_DIR.glob("*.zip"))]
    opt_result = search_parameters(
        factory=lambda p: HybridAdaptiveDspEngine(HybridDspConfig(**p)),
        param_grid={
            "mad_multiplier": [1.35, 1.55, 1.80],
            "min_threshold_mps2": [0.45, 0.55, 0.70],
            "min_confidence_accept": [0.32, 0.38, 0.45],
        },
        dev_datasets=dev_datasets,
        val_datasets=val_datasets,
        strategy="random",
        max_trials=12,
        seed=20261226,
    )

    combined = {
        "disclaimer": "SYNTHETIC BENCHMARK ONLY — NOT EVIDENCE OF REAL-WORLD ACCURACY.",
        "dev_benchmark": dev_summary,
        "val_benchmark": val_summary,
        "optimizer_demo": opt_result,
    }
    report_path = outputs / "phase22_benchmark_report.json"
    report_path.write_text(json.dumps(combined, indent=2))

    # Visualizations
    cmp_png = plot_algorithm_comparison(val_summary, outputs / "phase22_algorithm_comparison.png")
    hybrid = HybridAdaptiveDspEngine()
    val_map = {d.recording_id: d for d in val_datasets}
    for rec_key in ("synthetic_changing_cadence", "synthetic_walking_freq_shaking", "synthetic_very_slow_walking"):
        if rec_key in val_map:
            ds = val_map[rec_key]
            res = hybrid.run(ds.accelerometer, ds.gyroscope, ds.metadata)
            plot_recording_analysis(ds, res, outputs / f"phase22_{rec_key}.png")
            plot_frequency_spectrum(ds, outputs / f"phase22_{rec_key}_fft.png")

    print(f"Saved report: {report_path}")
    print(f"Saved comparison plot: {cmp_png}")
    print("\n=== HELD-OUT SYNTHETIC VAL AGGREGATES ===")
    for aid, agg in val_summary["aggregates"].items():
        print(
            f"  {aid:28s} | MAE={agg['mean_absolute_error']} | "
            f"MAPE={agg['mean_absolute_percentage_error']}% | "
            f"ZeroFP={agg['total_false_steps_on_zero_gt']} | "
            f"ProcMs={val_summary['avg_processing_time_ms'][aid]} | "
            f"LatMs={val_summary['avg_detection_latency_ms'][aid]} | "
            f"Stream={val_summary['algorithm_meta'][aid]['streaming_compatible']}"
        )

    print("\n=== OPTIMIZER DEMO (SYNTHETIC DEV -> VAL) ===")
    print("  Best dev params:", opt_result["best_dev"]["params"])
    print("  Dev score:", opt_result["best_dev"]["score"], "| Val score:", opt_result["held_out_val"]["score"])


if __name__ == "__main__":
    main()
