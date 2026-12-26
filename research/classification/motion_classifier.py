"""Lightweight, interpretable, confidence-based motion classifier (Phase 2.3).

Supports explicit motion states including `ambiguous_motion` and missing-sensor
honesty. Provides a `MotionClassifier` ABC contract so future classical ML
models (trained ONLY on real labelled device recordings) can plug in cleanly.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

from algorithms.common import clamp
from features.motion_features import MotionFeatureVector

MOTION_STATIONARY = "stationary"
MOTION_POSSIBLE_WALKING = "possible_walking"
MOTION_CONFIRMED_WALKING = "confirmed_walking"
MOTION_NON_WALKING_REPETITIVE = "non_walking_repetitive"
MOTION_PHONE_ROTATION = "phone_rotation"
MOTION_ISOLATED = "isolated_motion"
MOTION_AMBIGUOUS = "ambiguous_motion"


@dataclass
class ClassificationResult:
    label: str
    walking_confidence: float
    shake_suspicion: float
    rotation_confidence: float
    scores: dict[str, float] = field(default_factory=dict)
    reasons: list[str] = field(default_factory=list)
    gyro_available: bool = False


class MotionClassifier(ABC):
    """Contract for interpretable rule-based or future real-data ML classifiers."""

    classifier_id: str = "unnamed_classifier"

    @abstractmethod
    def classify(self, features: MotionFeatureVector) -> ClassificationResult:
        """Classifies a synchronized MotionFeatureVector."""


@dataclass(frozen=True)
class HeuristicClassifierConfig:
    stationary_rms_mps2: float = 0.22
    walk_low_hz: float = 0.58
    walk_high_hz: float = 3.25
    hf_energy_shake_ratio: float = 0.45
    zcr_shake_hz: float = 3.85
    rotation_gyro_rms_rads: float = 1.15
    rotation_max_accel_rms_mps2: float = 0.80
    extreme_gyro_rms_rads: float = 5.40
    # Soft penalty weights (avoid overly rigid single-feature vetoes)
    use_gyro: bool = True
    use_multiaxis: bool = True
    use_frequency: bool = True
    use_periodicity: bool = True
    use_jerk: bool = True
    walking_confirm_threshold: float = 0.58
    walking_possible_threshold: float = 0.34


class InterpretableMotionClassifier(MotionClassifier):
    """Transparent soft-scored feature classifier (NOT trained on synthetic data)."""

    classifier_id = "interpretable_heuristic_v1"

    def __init__(self, config: HeuristicClassifierConfig | None = None) -> None:
        self.config = config or HeuristicClassifierConfig()

    def classify(self, features: MotionFeatureVector) -> ClassificationResult:
        cfg = self.config
        reasons: list[str] = []

        t = features.time
        j = features.jerk
        f = features.frequency
        m = features.multiaxis
        g = features.fusion

        rms = t.get("rms", 0.0)
        zcr_hz = t.get("zcr_hz", 0.0)
        kurt = t.get("kurtosis", 0.0)

        # 1. Stationary check
        if rms < cfg.stationary_rms_mps2 and (
            not (cfg.use_gyro and features.gyro_available)
            or (g.get("gyro_rms") or 0.0) < 0.35
        ):
            return ClassificationResult(
                label=MOTION_STATIONARY,
                walking_confidence=0.0,
                shake_suspicion=0.0,
                rotation_confidence=0.0,
                scores={MOTION_STATIONARY: 0.95, MOTION_CONFIRMED_WALKING: 0.0},
                reasons=["low_linear_and_angular_energy"],
                gyro_available=features.gyro_available,
            )

        # 2. Walking evidence score (soft accumulation)
        walk_score = 0.45  # Neutral prior when motion energy exists
        shake_score = 0.0
        rot_score = 0.0

        if cfg.use_frequency and f:
            band_ratio = f.get("walk_band_ratio", 0.5)
            hf_ratio = f.get("hf_energy_ratio", 0.0)
            entropy = f.get("spectral_entropy", 0.5)
            dom_hz = f.get("dominant_hz", 0.0)

            if cfg.walk_low_hz <= dom_hz <= cfg.walk_high_hz:
                walk_score += 0.14
                reasons.append("dom_freq_in_walk_band")
            elif dom_hz > cfg.walk_high_hz:
                walk_score -= 0.28
                shake_score += 0.35
                reasons.append("dom_freq_above_walk_band")

            walk_score += 0.22 * (band_ratio - 0.5)
            if hf_ratio > cfg.hf_energy_shake_ratio:
                shake_score += 0.35
                walk_score -= 0.25
                reasons.append("high_freq_energy_dominant")
            if entropy > 0.85:
                walk_score -= 0.18
                reasons.append("flat_broadband_spectrum")

        if cfg.use_periodicity and f:
            ac = f.get("autocorr_peak", 0.0)
            walk_score += 0.26 * (ac - 0.35)
            if ac >= 0.48:
                reasons.append("strong_autocorr_rhythm")
            elif ac < 0.18 and rms > 0.35:
                walk_score -= 0.12
                reasons.append("weak_periodicity")

        if zcr_hz > cfg.zcr_shake_hz:
            shake_score += 0.32
            walk_score -= 0.22
            reasons.append("high_zcr_frequency")

        # 3. Jerk features (helps flag isolated harsh spikes & rapid wrist shakes)
        if cfg.use_jerk and j:
            j_ratio = j.get("ratio_to_rms", 0.0)
            j_kurt = j.get("kurtosis", 0.0)
            if j_kurt > 12.0 and rms < 1.2:
                walk_score -= 0.20
                reasons.append("impulsive_isolated_jerk")
            if j_ratio > 26.0:
                shake_score += 0.22
                walk_score -= 0.15
                reasons.append("excessive_jerk_ratio")

        # 4. Multi-axis features (pure single-axis shaking / horizontal-only shake cues)
        if cfg.use_multiaxis and m:
            hv_ratio = m.get("horiz_to_vert_ratio", 1.0)
            eig1 = m.get("eig_ratio_1", 0.5)
            if hv_ratio > 8.0 and rms > 0.8:
                shake_score += 0.18
                walk_score -= 0.14
                reasons.append("horizontal_dominant_energy")
            if eig1 > 0.96 and rms > 1.5 and (f.get("autocorr_peak", 0.0) > 0.5):
                # Very pure 1D linear oscillation can occur in mechanical shaking OR pocket gait;
                # apply only a mild suspicion bump (never a hard veto).
                shake_score += 0.10
                reasons.append("single_axis_oscillation_hint")

        # 5. Gyroscope fusion (soft confidence adjustment; never hard-fails without gyro)
        if cfg.use_gyro and features.gyro_available and g:
            g_rms = g.get("gyro_rms") or 0.0
            ratio = g.get("gyro_to_accel_ratio") or 0.0
            if g_rms >= cfg.rotation_gyro_rms_rads and rms <= cfg.rotation_max_accel_rms_mps2:
                rot_score = clamp(0.65 + 0.15 * (g_rms - cfg.rotation_gyro_rms_rads), 0.0, 1.0)
                walk_score -= 0.45
                reasons.append("pure_rotation_signature")
            elif g_rms >= cfg.extreme_gyro_rms_rads:
                shake_score += 0.55
                walk_score -= 0.50
                reasons.append("extreme_angular_velocity")
            elif ratio > 3.6 and g_rms > 1.8:
                # Substantial rotation relative to linear acceleration (e.g. twisting phone)
                rot_score += 0.35
                shake_score += 0.15
                walk_score -= 0.25
                reasons.append("rotation_dominant_ratio")
            elif 0.08 <= g_rms <= 2.4 and rms >= 0.4:
                walk_score += 0.08
                reasons.append("plausible_walk_gyro_range")
        elif cfg.use_gyro and not features.gyro_available:
            reasons.append("gyro_unavailable_accel_only")

        walk_conf = clamp(walk_score, 0.0, 1.0)
        shake_susp = clamp(shake_score, 0.0, 1.0)
        rot_conf = clamp(rot_score, 0.0, 1.0)

        # Isolated transient detection
        if kurt > 10.0 and rms < 1.2 and f.get("autocorr_peak", 0.0) < 0.25:
            label = MOTION_ISOLATED
            reasons.append("isolated_kurtosis_spike")
        elif rot_conf >= 0.60:
            label = MOTION_PHONE_ROTATION
        elif shake_susp >= 0.52:
            label = MOTION_NON_WALKING_REPETITIVE
        elif walk_conf >= cfg.walking_confirm_threshold and shake_susp < 0.45:
            label = MOTION_CONFIRMED_WALKING
        elif walk_conf >= cfg.walking_possible_threshold and shake_susp < 0.52:
            label = MOTION_POSSIBLE_WALKING
        else:
            label = MOTION_AMBIGUOUS

        return ClassificationResult(
            label=label,
            walking_confidence=round(walk_conf, 4),
            shake_suspicion=round(shake_susp, 4),
            rotation_confidence=round(rot_conf, 4),
            scores={
                MOTION_CONFIRMED_WALKING: round(walk_conf, 4),
                MOTION_NON_WALKING_REPETITIVE: round(shake_susp, 4),
                MOTION_PHONE_ROTATION: round(rot_conf, 4),
            },
            reasons=reasons,
            gyro_available=features.gyro_available,
        )
