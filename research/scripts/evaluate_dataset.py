"""CLI to import, validate, replay, benchmark, and plot research datasets."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

RESEARCH_ROOT = Path(__file__).resolve().parent.parent
if str(RESEARCH_ROOT) not in sys.path:
    sys.path.insert(0, str(RESEARCH_ROOT))

from algorithms.baseline_ema import BaselineEmaStepDetector
from algorithms.hardware_counter import evaluate_hardware_counter
from evaluation.benchmark import aggregate_benchmarks, compute_count_metrics, match_step_events
from preprocessing.dataset import load_dataset
from visualization.plots import plot_recording_analysis


def evaluate_path(
    target: Path,
    generate_plots: bool = False,
    tolerance_ms: float = 250.0,
) -> list[dict]:
    files: list[Path]
    if target.is_dir() and (target / "metadata.json").exists():
        files = [target]
    elif target.is_dir():
        files = sorted(target.glob("*.zip"))
    else:
        files = [target]

    outputs_dir = RESEARCH_ROOT / "outputs"
    outputs_dir.mkdir(parents=True, exist_ok=True)
    detector = BaselineEmaStepDetector()
    reports: list[dict] = []

    for f in files:
        ds = load_dataset(f)
        algo_res = detector.run(ds.accelerometer, ds.gyroscope, ds.metadata)
        hw_res = evaluate_hardware_counter(ds.hardware_step_counter)
        gt_count = ds.ground_truth.get("manualStepCount")
        gt_ts = ds.ground_truth.get("stepTimestampsRelativeMs") or []
        accel_q = ds.quality["accelerometer"]

        sw_metrics = compute_count_metrics(
            detected_steps=algo_res.step_count,
            ground_truth_steps=gt_count,
            processing_time_ms=algo_res.processing_time_ms,
            duration_ms=accel_q["duration_ms"],
            measured_sampling_hz=accel_q["measured_sampling_hz"],
        )
        hw_metrics = compute_count_metrics(
            detected_steps=hw_res["step_delta"],
            ground_truth_steps=gt_count,
            processing_time_ms=None,
            duration_ms=accel_q["duration_ms"],
            measured_sampling_hz=accel_q["measured_sampling_hz"],
        )

        event_metrics = None
        if gt_ts:
            event_metrics = match_step_events(
                algo_res.step_timestamps_ms, gt_ts, tolerance_ms=tolerance_ms
            )

        plot_path = None
        if generate_plots:
            plot_path = str(
                plot_recording_analysis(ds, algo_res, outputs_dir / f"{ds.recording_id}.png")
            )

        report = {
            "recording_id": ds.recording_id,
            "synthetic": ds.synthetic,
            "activity": ds.ground_truth.get("activity"),
            "placement": ds.ground_truth.get("placement"),
            "quality": ds.quality,
            "software_baseline": sw_metrics,
            "hardware_counter": hw_metrics,
            "event_level_software": event_metrics,
            "plot_path": plot_path,
        }
        reports.append(report)

    summary = {
        "datasets_evaluated": len(reports),
        "software_aggregate": aggregate_benchmarks([r["software_baseline"] for r in reports]),
        "hardware_aggregate": aggregate_benchmarks([r["hardware_counter"] for r in reports]),
        "reports": reports,
    }
    report_file = outputs_dir / "benchmark_report.json"
    report_file.write_text(json.dumps(summary, indent=2))

    print(f"Evaluated {len(reports)} dataset(s). Report saved to {report_file}")
    for r in reports:
        tag = " [SYNTHETIC]" if r["synthetic"] else ""
        sw = r["software_baseline"]
        hw = r["hardware_counter"]
        print(
            f"  {r['recording_id']}{tag}: GT={sw['ground_truth_steps']} | "
            f"SW={sw['detected_steps']} (err={sw['signed_error']}) | "
            f"HW={hw['detected_steps']} | "
            f"Hz={sw['measured_sampling_hz']:.1f}"
        )
    return reports


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate Pedometer research datasets.")
    parser.add_argument("target", type=Path, help="ZIP bundle, extracted dir, or folder of ZIPs.")
    parser.add_argument("--plots", action="store_true", help="Generate PNG plots in research/outputs/.")
    parser.add_argument("--tolerance-ms", type=float, default=250.0, help="Event match tolerance (ms).")
    args = parser.parse_args()
    evaluate_path(args.target, generate_plots=args.plots, tolerance_ms=args.tolerance_ms)


if __name__ == "__main__":
    main()
