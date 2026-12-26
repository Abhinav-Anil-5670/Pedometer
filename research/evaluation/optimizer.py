"""Lightweight, reproducible parameter evaluation & optimization utility.

Supports:
- Grid search or controlled random search (seeded)
- Multi-objective scoring separating missed steps, walking false positives,
  zero-step false positives, and mean APE
- Explicit development vs held-out validation splits to detect overfitting

Zero large ML framework dependencies.
"""

from __future__ import annotations

import itertools
import random
from dataclasses import asdict
from typing import Any, Callable

from algorithms.base import StepAlgorithm
from evaluation.benchmark import compute_count_metrics, match_step_events
from preprocessing.dataset import ResearchDataset


def evaluate_config_on_datasets(
    factory: Callable[[dict[str, Any]], StepAlgorithm],
    params: dict[str, Any],
    datasets: list[ResearchDataset],
    weights: dict[str, float] | None = None,
    tolerance_ms: float = 250.0,
) -> dict[str, Any]:
    """Scores one parameter configuration across a list of datasets."""
    w = weights or {
        "missed_step": 1.0,
        "fp_walking": 1.0,
        "fp_zero_gt": 2.5,
        "mean_ape": 0.25,
    }
    missed_total = 0
    fp_walk_total = 0
    fp_zero_total = 0
    apes: list[float] = []
    abs_errors: list[int] = []

    for ds in datasets:
        algo = factory(params)
        res = algo.run(ds.accelerometer, ds.gyroscope, ds.metadata)
        gt_count = ds.ground_truth.get("manualStepCount")
        gt_ts = ds.ground_truth.get("stepTimestampsRelativeMs") or []
        cm = compute_count_metrics(
            detected_steps=res.step_count,
            ground_truth_steps=gt_count,
            processing_time_ms=res.processing_time_ms,
        )
        if gt_count is None:
            continue
        abs_errors.append(int(cm["absolute_error"]))
        if gt_count == 0:
            fp_zero_total += int(res.step_count)
        else:
            if cm["absolute_percentage_error"] is not None:
                apes.append(float(cm["absolute_percentage_error"]))
            if gt_ts:
                em = match_step_events(res.step_timestamps_ms, gt_ts, tolerance_ms=tolerance_ms)
                missed_total += int(em["false_negatives"])
                fp_walk_total += int(em["false_positives"])
            else:
                if res.step_count < gt_count:
                    missed_total += int(gt_count - res.step_count)
                elif res.step_count > gt_count:
                    fp_walk_total += int(res.step_count - gt_count)

    mean_ape = (sum(apes) / len(apes)) if apes else 0.0
    mean_abs_err = (sum(abs_errors) / len(abs_errors)) if abs_errors else 0.0
    score = (
        w["missed_step"] * missed_total
        + w["fp_walking"] * fp_walk_total
        + w["fp_zero_gt"] * fp_zero_total
        + w["mean_ape"] * mean_ape
    )
    return {
        "params": dict(params),
        "score": round(score, 3),
        "missed_steps": missed_total,
        "fp_walking": fp_walk_total,
        "fp_zero_gt": fp_zero_total,
        "mean_ape": round(mean_ape, 2),
        "mean_abs_error": round(mean_abs_err, 2),
    }


def search_parameters(
    factory: Callable[[dict[str, Any]], StepAlgorithm],
    param_grid: dict[str, list[Any]],
    dev_datasets: list[ResearchDataset],
    val_datasets: list[ResearchDataset] | None = None,
    strategy: str = "grid",
    max_trials: int = 20,
    seed: int = 20261226,
    weights: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Runs grid or seeded random search on dev_datasets and evaluates top config on val_datasets."""
    if strategy not in ("grid", "random"):
        raise ValueError("strategy must be 'grid' or 'random'")
    if not param_grid:
        raise ValueError("param_grid must not be empty")

    keys = list(param_grid.keys())
    all_combos = [dict(zip(keys, vals)) for vals in itertools.product(*(param_grid[k] for k in keys))]

    if strategy == "random" and len(all_combos) > max_trials:
        rng = random.Random(seed)
        selected = rng.sample(all_combos, max_trials)
    else:
        selected = all_combos[:max_trials] if strategy == "grid" and len(all_combos) > max_trials else all_combos

    trials = [
        evaluate_config_on_datasets(factory, combo, dev_datasets, weights=weights)
        for combo in selected
    ]
    trials.sort(key=lambda t: t["score"])
    best = trials[0]

    val_result = None
    if val_datasets:
        val_result = evaluate_config_on_datasets(factory, best["params"], val_datasets, weights=weights)

    return {
        "strategy": strategy,
        "seed": seed,
        "trials_evaluated": len(trials),
        "dev_dataset_count": len(dev_datasets),
        "val_dataset_count": len(val_datasets) if val_datasets else 0,
        "best_dev": best,
        "held_out_val": val_result,
        "generalization_gap": (
            round(val_result["score"] - best["score"], 3) if val_result is not None else None
        ),
        "top_5_trials": trials[:5],
        "warning": (
            "Synthetic-only optimization demonstrates framework behavior; "
            "do NOT deploy tuned parameters without real-world held-out device validation."
        ),
    }


def serialize_dataclass_config(cfg: Any) -> dict[str, Any]:
    return asdict(cfg)
