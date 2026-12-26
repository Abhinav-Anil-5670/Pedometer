"""Phase 2.3 benchmark comparing EMA, A, B-causal, C, D, E, D2, and E2 + feature ablation."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

RESEARCH_ROOT = Path(__file__).resolve().parent.parent
if str(RESEARCH_ROOT) not in sys.path:
    sys.path.insert(0, str(RESEARCH_ROOT))

from algorithms.adaptive_peak import AdaptivePeakDetector
from algorithms.bandpass_dsp import BandpassDspConfig, BandpassDspDetector
from algorithms.baseline_ema import BaselineEmaStepDetector
from algorithms.hybrid_dsp import HybridAdaptiveDspEngine
from algorithms.hybrid_dsp_v2 import ImprovedHybridDspEngine
from algorithms.periodicity import PeriodicityWalkingDetector
from algorithms.sensor_fusion import AccelGyroFusionDetector
from algorithms.sensor_fusion_v2 import EnhancedFusionDetector
from evaluation.ablation import run_feature_ablation
from evaluation.benchmark import aggregate_benchmarks, compute_count_metrics, match_step_events
from preprocessing.dataset import load_dataset
from scripts.generate_adversarial import ADV_DEV_DIR, ADV_VAL_DIR, generate_adversarial_splits
from scripts.generate_synthetic import DEV_DIR, VAL_DIR, generate_phase22_splits


def build_phase23_algorithms() -> list[Any]:
    return [
        BaselineEmaStepDetector(),
        AdaptivePeakDetector(),
        BandpassDspDetector(BandpassDspConfig(mode="causal")),
        PeriodicityWalkingDetector(),
        AccelGyroFusionDetector(),
        HybridAdaptiveDspEngine(),
        EnhancedFusionDetector(),
        ImprovedHybridDspEngine(),
    ]


def evaluate_split(dataset_dir: Path, label: str) -> dict[str, Any]:
    datasets = [load_dataset(p) for p in sorted(dataset_dir.glob("*.zip"))]
    algos = build_phase23_algorithms()
    per_algo: dict[str, list[dict[str, Any]]] = {a.algorithm_id: [] for a in algos}
    missed_steps: dict[str, int] = {a.algorithm_id: 0 for a in algos}
    meta: dict[str, dict[str, Any]] = {}
    details: list[dict[str, Any]] = []

    for ds in datasets:
        gt = ds.ground_truth.get("manualStepCount")
        gt_ts = ds.ground_truth.get("stepTimestampsRelativeMs") or []
        accel_q = ds.quality["accelerometer"]
        row: dict[str, Any] = {"recording_id": ds.recording_id, "ground_truth": gt, "results": {}}
        for algo in algos:
            res = algo.run(ds.accelerometer, ds.gyroscope, ds.metadata)
            cm = compute_count_metrics(
                detected_steps=res.step_count,
                ground_truth_steps=gt,
                processing_time_ms=res.processing_time_ms,
                duration_ms=accel_q["duration_ms"],
                measured_sampling_hz=accel_q["measured_sampling_hz"],
            )
            em = match_step_events(res.step_timestamps_ms, gt_ts, tolerance_ms=250.0) if gt_ts else None
            if em is not None:
                missed_steps[algo.algorithm_id] += int(em["false_negatives"])
            elif gt is not None and gt > 0 and res.step_count < gt:
                missed_steps[algo.algorithm_id] += int(gt - res.step_count)
            entry = {
                **cm,
                "event_level": em,
                "mean_detection_latency_ms": res.mean_detection_latency_ms,
                "estimated_state_bytes": res.estimated_state_bytes,
                "streaming_compatible": res.streaming_compatible,
            }
            per_algo[algo.algorithm_id].append(entry)
            row["results"][algo.algorithm_id] = entry
            meta[algo.algorithm_id] = {
                "streaming_compatible": res.streaming_compatible,
                "estimated_state_bytes": res.estimated_state_bytes,
            }
        details.append(row)

    aggregates = {aid: aggregate_benchmarks(m) for aid, m in per_algo.items()}
    avg_proc = {
        aid: round(sum(x["processing_time_ms"] or 0.0 for x in m) / max(1, len(m)), 3)
        for aid, m in per_algo.items()
    }
    avg_lat = {
        aid: (
            round(
                sum(x["mean_detection_latency_ms"] for x in m if x["mean_detection_latency_ms"] is not None)
                / max(1, sum(1 for x in m if x["mean_detection_latency_ms"] is not None)),
                2,
            )
            if any(x["mean_detection_latency_ms"] is not None for x in m)
            else None
        )
        for aid, m in per_algo.items()
    }
    return {
        "split": label,
        "synthetic_only": all(d.synthetic for d in datasets),
        "dataset_count": len(datasets),
        "aggregates": aggregates,
        "missed_genuine_steps": missed_steps,
        "avg_processing_time_ms": avg_proc,
        "avg_detection_latency_ms": avg_lat,
        "algorithm_meta": meta,
        "details": details,
    }


def main() -> None:
    if not VAL_DIR.exists() or not DEV_DIR.exists():
        generate_phase22_splits()
    if not ADV_DEV_DIR.exists() or not ADV_VAL_DIR.exists():
        generate_adversarial_splits()

    p22_val = evaluate_split(VAL_DIR, "synthetic_val_phase22")
    p23_val = evaluate_split(ADV_VAL_DIR, "synthetic_adv_val_phase23")

    # Feature ablation STRICTLY on dev splits (never on held-out val)
    dev_all = [load_dataset(p) for p in sorted(DEV_DIR.glob("*.zip"))] + [
        load_dataset(p) for p in sorted(ADV_DEV_DIR.glob("*.zip"))
    ]
    ablation = run_feature_ablation(dev_all)

    out_path = RESEARCH_ROOT / "outputs" / "phase23_benchmark_report.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(
            {
                "disclaimer": "SYNTHETIC BENCHMARK ONLY — NOT REAL-WORLD ACCURACY.",
                "phase22_held_out_val": p22_val,
                "phase23_adversarial_held_out_val": p23_val,
                "feature_ablation_dev_only": ablation,
            },
            indent=2,
        )
    )

    for summary in (p22_val, p23_val):
        print(f"\n=== {summary['split']} ({summary['dataset_count']} synthetic bundles) ===")
        for aid, agg in summary["aggregates"].items():
            print(
                f"  {aid:26s} | MAE={agg['mean_absolute_error']} | "
                f"MAPE={agg['mean_absolute_percentage_error']}% | "
                f"ZeroFP={agg['total_false_steps_on_zero_gt']} | "
                f"Missed={summary['missed_genuine_steps'][aid]} | "
                f"ProcMs={summary['avg_processing_time_ms'][aid]} | "
                f"LatMs={summary['avg_detection_latency_ms'][aid]} | "
                f"MemB={summary['algorithm_meta'][aid]['estimated_state_bytes']}"
            )

    print("\n=== FEATURE ABLATION (SYNTHETIC DEV ONLY) ===")
    for name, res in ablation["results"].items():
        print(
            f"  {name:24s} | score={res['score']} | missed={res['missed_steps']} | "
            f"fp_walk={res['fp_walking']} | fp_zero={res['fp_zero_gt']} | mean_ape={res['mean_ape']}%"
        )
    print(f"\nReport saved: {out_path}")


if __name__ == "__main__":
    main()
