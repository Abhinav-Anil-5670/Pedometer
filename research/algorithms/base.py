"""Plugin interface contract for experimental and baseline step detection algorithms."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

import pandas as pd


@dataclass
class AlgorithmResult:
    algorithm_id: str
    step_count: int
    step_timestamps_ms: list[float]
    processing_time_ms: float
    trace: pd.DataFrame | None = None
    diagnostics: dict[str, Any] = field(default_factory=dict)
    candidates: list[dict[str, Any]] = field(default_factory=list)
    streaming_compatible: bool = True
    estimated_state_bytes: int = 0
    mean_detection_latency_ms: float | None = None


class StepAlgorithm(ABC):
    """Base contract for any step-detection algorithm evaluated in the lab.

    Implementations must be deterministic, side-effect free with respect to raw
    dataset files, and return timestamps on the dataset's relative monotonic ms clock.
    Core algorithm modules must not depend on plotting or dataset-loading utilities.
    """

    algorithm_id: str = "unnamed_algorithm"
    streaming_compatible: bool = True

    @abstractmethod
    def run(
        self,
        accelerometer: pd.DataFrame,
        gyroscope: pd.DataFrame | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> AlgorithmResult:
        """Executes the algorithm over recorded sensor frames."""
