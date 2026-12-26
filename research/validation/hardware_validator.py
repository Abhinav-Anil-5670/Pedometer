"""Offline research simulator & contract for optional hardware step-counter validation.

IMPORTANT SAFETY & ARCHITECTURE CONTRACT:
- Never modifies production hardware step counts.
- Never subtracts hardware steps based on experimental shake suspicion.
- Never sums hardware and software step counts.
- Evaluates diagnostic suspicion flags ONLY (e.g. `hardware_spike_suspected`) so
  future phases can measure false-positive hardware counts without double counting
  or adding continuous production gyroscope drain.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class ValidationWindowAssessment:
    window_start_ms: float
    window_end_ms: float
    hardware_delta: int
    software_estimate: int
    motion_label: str
    walking_confidence: float
    shake_suspicion: float
    sensor_data_available: bool
    hardware_batched_delay_suspected: bool
    flag: str
    reasons: list[str] = field(default_factory=list)


def assess_hardware_delta_window(
    window_start_ms: float,
    window_end_ms: float,
    hardware_delta: int,
    software_estimate: int,
    motion_label: str,
    walking_confidence: float,
    shake_suspicion: float,
    sensor_data_available: bool = True,
    max_batch_ratio_flag: float = 2.0,
) -> ValidationWindowAssessment:
    """Produces a read-only diagnostic assessment of one hardware counter batch."""
    reasons: list[str] = []
    batched_delay = False
    flag = "consistent"

    if hardware_delta < 0:
        return ValidationWindowAssessment(
            window_start_ms=window_start_ms,
            window_end_ms=window_end_ms,
            hardware_delta=hardware_delta,
            software_estimate=software_estimate,
            motion_label=motion_label,
            walking_confidence=walking_confidence,
            shake_suspicion=shake_suspicion,
            sensor_data_available=sensor_data_available,
            hardware_batched_delay_suspected=False,
            flag="invalid_negative_delta",
            reasons=["negative_hardware_delta_requires_reboot_reconciliation"],
        )

    if not sensor_data_available:
        return ValidationWindowAssessment(
            window_start_ms=window_start_ms,
            window_end_ms=window_end_ms,
            hardware_delta=hardware_delta,
            software_estimate=software_estimate,
            motion_label=motion_label,
            walking_confidence=walking_confidence,
            shake_suspicion=shake_suspicion,
            sensor_data_available=False,
            hardware_batched_delay_suspected=False,
            flag="insufficient_sensor_evidence",
            reasons=["motion_sensors_unavailable_do_not_adjust_hw"],
        )

    if hardware_delta == 0 and software_estimate == 0:
        flag = "consistent_stationary"
        reasons.append("both_sources_zero")
    elif hardware_delta > 0 and shake_suspicion >= 0.52 and software_estimate <= max(1, hardware_delta // 3):
        flag = "hardware_shake_suspected"
        reasons.append(f"motion_label={motion_label}")
        reasons.append("high_shake_suspicion_with_low_sw_count")
    elif hardware_delta > 0 and software_estimate == 0 and (window_end_ms - window_start_ms) >= 5000:
        # Android TYPE_STEP_COUNTER can deliver delayed batches after a walk ends
        batched_delay = True
        flag = "possible_delayed_batch"
        reasons.append("hw_delta_without_current_window_sw_motion")
    elif hardware_delta > max(5, int(software_estimate * max_batch_ratio_flag)) and software_estimate > 0:
        batched_delay = True
        flag = "divergent_hw_higher"
        reasons.append("hw_exceeds_sw_ratio_threshold")
    elif software_estimate > max(5, int(hardware_delta * max_batch_ratio_flag)) and hardware_delta > 0:
        flag = "divergent_sw_higher"
        reasons.append("sw_exceeds_hw_ratio_threshold")
    else:
        reasons.append("within_expected_agreement_band")

    return ValidationWindowAssessment(
        window_start_ms=window_start_ms,
        window_end_ms=window_end_ms,
        hardware_delta=hardware_delta,
        software_estimate=software_estimate,
        motion_label=motion_label,
        walking_confidence=round(walking_confidence, 4),
        shake_suspicion=round(shake_suspicion, 4),
        sensor_data_available=sensor_data_available,
        hardware_batched_delay_suspected=batched_delay,
        flag=flag,
        reasons=reasons,
    )
