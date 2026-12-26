"""Feature ablation runner for Phase 2.3 (evaluates strictly on dev datasets)."""

from __future__ import annotations

from typing import Any

from algorithms.sensor_fusion_v2 import EnhancedFusionConfig, EnhancedFusionDetector
from evaluation.optimizer import evaluate_config_on_datasets
from preprocessing.dataset import ResearchDataset

ABLATION_CONFIGS: dict[str, dict[str, Any]] = {
    "full_all_features": {
        "use_gyro": True,
        "use_multiaxis": True,
        "use_frequency": True,
        "use_periodicity": True,
        "use_jerk": True,
        "use_confidence_gating": True,
    },
    "accel_only_no_gyro": {
        "use_gyro": False,
        "use_multiaxis": True,
        "use_frequency": True,
        "use_periodicity": True,
        "use_jerk": True,
        "use_confidence_gating": True,
    },
    "no_multiaxis": {
        "use_gyro": True,
        "use_multiaxis": False,
        "use_frequency": True,
        "use_periodicity": True,
        "use_jerk": True,
        "use_confidence_gating": True,
    },
    "no_frequency": {
        "use_gyro": True,
        "use_multiaxis": True,
        "use_frequency": False,
        "use_periodicity": True,
        "use_jerk": True,
        "use_confidence_gating": True,
    },
    "no_periodicity": {
        "use_gyro": True,
        "use_multiaxis": True,
        "use_frequency": True,
        "use_periodicity": False,
        "use_jerk": True,
        "use_confidence_gating": True,
    },
    "no_jerk": {
        "use_gyro": True,
        "use_multiaxis": True,
        "use_frequency": True,
        "use_periodicity": True,
        "use_jerk": False,
        "use_confidence_gating": True,
    },
    "no_confidence_gating": {
        "use_gyro": True,
        "use_multiaxis": True,
        "use_frequency": True,
        "use_periodicity": True,
        "use_jerk": True,
        "use_confidence_gating": False,
    },
}


def run_feature_ablation(dev_datasets: list[ResearchDataset]) -> dict[str, Any]:
    """Runs ablation strictly on dev_datasets (never touches held-out validation)."""
    results: dict[str, Any] = {}
    for name, toggles in ABLATION_CONFIGS.items():
        results[name] = evaluate_config_on_datasets(
            factory=lambda p: EnhancedFusionDetector(EnhancedFusionConfig(**p)),
            params=toggles,
            datasets=dev_datasets,
        )
    return {
        "note": "Evaluated strictly on synthetic dev split; held-out val not touched during ablation.",
        "results": results,
    }
