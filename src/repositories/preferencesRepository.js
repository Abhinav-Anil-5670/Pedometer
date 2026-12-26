import { DEFAULT_DAILY_STEP_GOAL } from '@/constants/tracking';
import { UNIT_SYSTEMS } from '@/constants/units';

export const DEFAULT_PREFERENCES = Object.freeze({
  dailyStepGoal: DEFAULT_DAILY_STEP_GOAL,
  heightCm: null,
  weightKg: null,
  unitSystem: UNIT_SYSTEMS.METRIC,
  manualStepLengthM: null,
  themeMode: 'system',
  onboardingCompleted: false,
  foregroundServiceEnabled: false,
  updatedAtMs: 0,
});

function mapRow(row) {
  if (!row) return { ...DEFAULT_PREFERENCES };
  return {
    dailyStepGoal: Number(row.daily_step_goal ?? DEFAULT_DAILY_STEP_GOAL),
    heightCm: row.height_cm === null || row.height_cm === undefined ? null : Number(row.height_cm),
    weightKg: row.weight_kg === null || row.weight_kg === undefined ? null : Number(row.weight_kg),
    unitSystem: row.unit_system || UNIT_SYSTEMS.METRIC,
    manualStepLengthM:
      row.manual_step_length_m === null || row.manual_step_length_m === undefined
        ? null
        : Number(row.manual_step_length_m),
    themeMode: row.theme_mode || 'system',
    onboardingCompleted: Boolean(row.onboarding_completed),
    foregroundServiceEnabled: Boolean(row.foreground_service_enabled),
    updatedAtMs: Number(row.updated_at_ms || 0),
  };
}

export async function getPreferences(db) {
  const row = await db.getFirstAsync('SELECT * FROM user_preferences WHERE id = 1;');
  if (!row) {
    const now = Date.now();
    await db.runAsync(
      `INSERT OR IGNORE INTO user_preferences (
        id, daily_step_goal, height_cm, weight_kg, unit_system,
        manual_step_length_m, theme_mode, onboarding_completed,
        foreground_service_enabled, updated_at_ms
      ) VALUES (1, ?, NULL, NULL, ?, NULL, 'system', 0, 0, ?);`,
      [DEFAULT_DAILY_STEP_GOAL, UNIT_SYSTEMS.METRIC, now]
    );
    return { ...DEFAULT_PREFERENCES, updatedAtMs: now };
  }
  return mapRow(row);
}

export async function updatePreferences(db, partial) {
  const current = await getPreferences(db);
  const next = {
    dailyStepGoal:
      partial.dailyStepGoal !== undefined ? partial.dailyStepGoal : current.dailyStepGoal,
    heightCm: partial.heightCm !== undefined ? partial.heightCm : current.heightCm,
    weightKg: partial.weightKg !== undefined ? partial.weightKg : current.weightKg,
    unitSystem: partial.unitSystem !== undefined ? partial.unitSystem : current.unitSystem,
    manualStepLengthM:
      partial.manualStepLengthM !== undefined
        ? partial.manualStepLengthM
        : current.manualStepLengthM,
    themeMode: partial.themeMode !== undefined ? partial.themeMode : current.themeMode,
    onboardingCompleted:
      partial.onboardingCompleted !== undefined
        ? Boolean(partial.onboardingCompleted)
        : current.onboardingCompleted,
    foregroundServiceEnabled:
      partial.foregroundServiceEnabled !== undefined
        ? Boolean(partial.foregroundServiceEnabled)
        : current.foregroundServiceEnabled,
    updatedAtMs: Date.now(),
  };

  await db.runAsync(
    `INSERT INTO user_preferences (
      id, daily_step_goal, height_cm, weight_kg, unit_system,
      manual_step_length_m, theme_mode, onboarding_completed,
      foreground_service_enabled, updated_at_ms
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      daily_step_goal = excluded.daily_step_goal,
      height_cm = excluded.height_cm,
      weight_kg = excluded.weight_kg,
      unit_system = excluded.unit_system,
      manual_step_length_m = excluded.manual_step_length_m,
      theme_mode = excluded.theme_mode,
      onboarding_completed = excluded.onboarding_completed,
      foreground_service_enabled = excluded.foreground_service_enabled,
      updated_at_ms = excluded.updated_at_ms;`,
    [
      next.dailyStepGoal,
      next.heightCm,
      next.weightKg,
      next.unitSystem,
      next.manualStepLengthM,
      next.themeMode,
      next.onboardingCompleted ? 1 : 0,
      next.foregroundServiceEnabled ? 1 : 0,
      next.updatedAtMs,
    ]
  );

  return next;
}
