"""Count-level and event-level benchmarking metrics."""

from __future__ import annotations

from typing import Any


def compute_count_metrics(
    detected_steps: int | None,
    ground_truth_steps: int | None,
    processing_time_ms: float | None = None,
    duration_ms: float = 0.0,
    measured_sampling_hz: float = 0.0,
) -> dict[str, Any]:
    if detected_steps is None:
        return {
            "ground_truth_steps": ground_truth_steps,
            "detected_steps": None,
            "signed_error": None,
            "absolute_error": None,
            "absolute_percentage_error": None,
            "false_steps_on_zero_gt": None,
            "processing_time_ms": processing_time_ms,
            "duration_ms": round(duration_ms, 2),
            "measured_sampling_hz": round(measured_sampling_hz, 2),
        }

    signed_error = None
    abs_error = None
    ape = None
    false_steps_zero = None

    if ground_truth_steps is not None:
        signed_error = int(detected_steps - ground_truth_steps)
        abs_error = int(abs(signed_error))
        if ground_truth_steps > 0:
            ape = round((abs_error / ground_truth_steps) * 100.0, 2)
        else:
            false_steps_zero = int(detected_steps)

    return {
        "ground_truth_steps": ground_truth_steps,
        "detected_steps": int(detected_steps),
        "signed_error": signed_error,
        "absolute_error": abs_error,
        "absolute_percentage_error": ape,
        "false_steps_on_zero_gt": false_steps_zero,
        "processing_time_ms": processing_time_ms,
        "duration_ms": round(duration_ms, 2),
        "measured_sampling_hz": round(measured_sampling_hz, 2),
    }


def match_step_events(
    detected_ms: list[float],
    ground_truth_ms: list[float],
    tolerance_ms: float = 250.0,
) -> dict[str, Any]:
    """One-to-one greedy nearest-neighbor matching between detected and ground-truth timestamps.

    Strictly intended ONLY when genuine timestamped ground truth exists.
    """
    if not ground_truth_ms:
        raise ValueError(
            "Event-level precision/recall requires timestamped ground truth; "
            "cannot compute from count-only labels."
        )

    det_sorted = sorted(float(t) for t in detected_ms)
    gt_sorted = sorted(float(t) for t in ground_truth_ms)

    # Generate all candidate pairs within tolerance sorted by |error|
    pairs: list[tuple[float, int, int]] = []
    for di, dt in enumerate(det_sorted):
        for gi, gt in enumerate(gt_sorted):
            err = abs(dt - gt)
            if err <= tolerance_ms:
                pairs.append((err, di, gi))
    pairs.sort(key=lambda item: item[0])

    matched_det: set[int] = set()
    matched_gt: set[int] = set()
    timing_errors: list[float] = []

    for _, di, gi in pairs:
        if di in matched_det or gi in matched_gt:
            continue
        matched_det.add(di)
        matched_gt.add(gi)
        timing_errors.append(det_sorted[di] - gt_sorted[gi])

    tp = len(matched_det)
    fp = len(det_sorted) - tp
    fn = len(gt_sorted) - tp

    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    f1 = (2.0 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0

    abs_errs = [abs(e) for e in timing_errors]
    mean_signed = sum(timing_errors) / len(timing_errors) if timing_errors else None
    mean_abs = sum(abs_errs) / len(abs_errs) if abs_errs else None
    max_abs = max(abs_errs) if abs_errs else None

    return {
        "tolerance_ms": tolerance_ms,
        "true_positives": tp,
        "false_positives": fp,
        "false_negatives": fn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "mean_signed_timing_error_ms": round(mean_signed, 2) if mean_signed is not None else None,
        "mean_abs_timing_error_ms": round(mean_abs, 2) if mean_abs is not None else None,
        "max_abs_timing_error_ms": round(max_abs, 2) if max_abs is not None else None,
    }


def aggregate_benchmarks(results: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregates count-level metrics across multiple recordings."""
    with_gt = [r for r in results if r.get("ground_truth_steps") is not None and r.get("detected_steps") is not None]
    nonzero_gt = [r for r in with_gt if r["ground_truth_steps"] > 0]
    zero_gt = [r for r in with_gt if r["ground_truth_steps"] == 0]

    total_abs_err = sum(r["absolute_error"] for r in with_gt) if with_gt else None
    mean_abs_err = (total_abs_err / len(with_gt)) if with_gt else None
    mean_ape = (
        sum(r["absolute_percentage_error"] for r in nonzero_gt) / len(nonzero_gt)
        if nonzero_gt
        else None
    )
    total_false_zero = sum(r["false_steps_on_zero_gt"] for r in zero_gt) if zero_gt else None

    return {
        "recording_count": len(results),
        "with_ground_truth_count": len(with_gt),
        "nonzero_gt_count": len(nonzero_gt),
        "zero_gt_count": len(zero_gt),
        "total_absolute_error": total_abs_err,
        "mean_absolute_error": round(mean_abs_err, 2) if mean_abs_err is not None else None,
        "mean_absolute_percentage_error": round(mean_ape, 2) if mean_ape is not None else None,
        "total_false_steps_on_zero_gt": total_false_zero,
    }
