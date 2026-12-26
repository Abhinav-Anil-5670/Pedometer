import { CONVERSIONS, UNIT_SYSTEMS } from '@/constants/units';

export function formatSteps(steps) {
  if (typeof steps !== 'number' || !Number.isFinite(steps)) return '0';
  return Math.max(0, Math.round(steps)).toLocaleString();
}

export function formatDistance(meters, unitSystem = UNIT_SYSTEMS.METRIC) {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) {
    return '—';
  }
  if (unitSystem === UNIT_SYSTEMS.IMPERIAL) {
    const miles = meters / CONVERSIONS.METERS_PER_MILE;
    return `${miles.toFixed(miles >= 10 ? 1 : 2)} mi`;
  }
  const km = meters / CONVERSIONS.METERS_PER_KM;
  return `${km.toFixed(km >= 10 ? 1 : 2)} km`;
}

export function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const totalMinutes = Math.round(seconds / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export function formatCalories(kcal) {
  if (typeof kcal !== 'number' || !Number.isFinite(kcal) || kcal < 0) {
    return '—';
  }
  return `${Math.round(kcal)} kcal`;
}

export function formatHeight(heightCm, unitSystem = UNIT_SYSTEMS.METRIC) {
  if (typeof heightCm !== 'number' || !Number.isFinite(heightCm)) return 'Not set';
  if (unitSystem === UNIT_SYSTEMS.IMPERIAL) {
    const totalInches = heightCm / CONVERSIONS.CM_PER_INCH;
    const feet = Math.floor(totalInches / 12);
    const inches = Math.round(totalInches % 12);
    return `${feet}' ${inches}"`;
  }
  return `${Math.round(heightCm)} cm`;
}

export function formatWeight(weightKg, unitSystem = UNIT_SYSTEMS.METRIC) {
  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg)) return 'Not set';
  if (unitSystem === UNIT_SYSTEMS.IMPERIAL) {
    const lbs = weightKg / CONVERSIONS.KG_PER_LB;
    return `${lbs.toFixed(1)} lb`;
  }
  return `${weightKg.toFixed(1)} kg`;
}

export function formatStepLength(meters, unitSystem = UNIT_SYSTEMS.METRIC) {
  if (typeof meters !== 'number' || !Number.isFinite(meters)) return 'Not set';
  if (unitSystem === UNIT_SYSTEMS.IMPERIAL) {
    const inches = (meters * CONVERSIONS.CM_PER_METER) / CONVERSIONS.CM_PER_INCH;
    return `${inches.toFixed(1)} in`;
  }
  return `${Math.round(meters * CONVERSIONS.CM_PER_METER)} cm`;
}

export function formatTimestamp(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
    return 'Never';
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}
