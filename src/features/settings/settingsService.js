import {
  MAX_DAILY_STEP_GOAL,
  MIN_DAILY_STEP_GOAL,
} from '@/constants/tracking';
import { PROFILE_BOUNDS, UNIT_SYSTEMS } from '@/constants/units';
import { getDatabase } from '@/database/client';
import { getPreferences, updatePreferences } from '@/repositories/preferencesRepository';
import { updateTodayGoalSnapshot } from '@/repositories/activityRepository';
import { getLocalDayKey } from '@/utils/calendar';

export function validateStepGoal(goal) {
  const n = Number(goal);
  if (!Number.isFinite(n)) return { valid: false, error: 'Enter a valid number of steps.' };
  const rounded = Math.round(n);
  if (rounded < MIN_DAILY_STEP_GOAL || rounded > MAX_DAILY_STEP_GOAL) {
    return {
      valid: false,
      error: `Goal must be between ${MIN_DAILY_STEP_GOAL.toLocaleString()} and ${MAX_DAILY_STEP_GOAL.toLocaleString()} steps.`,
    };
  }
  return { valid: true, value: rounded };
}

export function validateHeightCm(heightCm) {
  if (heightCm === null || heightCm === '' || heightCm === undefined) {
    return { valid: true, value: null };
  }
  const n = Number(heightCm);
  if (!Number.isFinite(n) || n < PROFILE_BOUNDS.minHeightCm || n > PROFILE_BOUNDS.maxHeightCm) {
    return {
      valid: false,
      error: `Height must be between ${PROFILE_BOUNDS.minHeightCm} and ${PROFILE_BOUNDS.maxHeightCm} cm.`,
    };
  }
  return { valid: true, value: Number(n.toFixed(1)) };
}

export function validateWeightKg(weightKg) {
  if (weightKg === null || weightKg === '' || weightKg === undefined) {
    return { valid: true, value: null };
  }
  const n = Number(weightKg);
  if (!Number.isFinite(n) || n < PROFILE_BOUNDS.minWeightKg || n > PROFILE_BOUNDS.maxWeightKg) {
    return {
      valid: false,
      error: `Weight must be between ${PROFILE_BOUNDS.minWeightKg} and ${PROFILE_BOUNDS.maxWeightKg} kg.`,
    };
  }
  return { valid: true, value: Number(n.toFixed(1)) };
}

export function validateStepLengthM(stepLengthM) {
  if (stepLengthM === null || stepLengthM === '' || stepLengthM === undefined) {
    return { valid: true, value: null };
  }
  const n = Number(stepLengthM);
  if (
    !Number.isFinite(n) ||
    n < PROFILE_BOUNDS.minStepLengthM ||
    n > PROFILE_BOUNDS.maxStepLengthM
  ) {
    return {
      valid: false,
      error: `Step length must be between ${Math.round(
        PROFILE_BOUNDS.minStepLengthM * 100
      )} and ${Math.round(PROFILE_BOUNDS.maxStepLengthM * 100)} cm.`,
    };
  }
  return { valid: true, value: Number(n.toFixed(4)) };
}

export async function loadSettings() {
  const db = await getDatabase();
  return getPreferences(db);
}

export async function saveSettings(partial) {
  const db = await getDb();
  const next = await updatePreferences(db, partial);
  if (partial.dailyStepGoal !== undefined) {
    const todayKey = getLocalDayKey(Date.now());
    await updateTodayGoalSnapshot(db, todayKey, next.dailyStepGoal);
  }
  return next;
}

async function getDb() {
  return getDatabase();
}

export function normalizeUnitSystem(unit) {
  return unit === UNIT_SYSTEMS.IMPERIAL ? UNIT_SYSTEMS.IMPERIAL : UNIT_SYSTEMS.METRIC;
}
