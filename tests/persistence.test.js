import { createInMemorySqliteDatabase } from './helpers/inMemorySqlite';
import { CURRENT_SCHEMA_VERSION, getSchemaVersion, runMigrations } from '@/database/schema';
import { getPreferences, updatePreferences } from '@/repositories/preferencesRepository';
import {
  applyReconciliationAtomically,
  getCheckpoint,
  getDailyActivity,
  getDailyHistory,
  getHourlyActivity,
} from '@/repositories/activityRepository';
import { createTrackingSession, getRecentSessions } from '@/repositories/sessionRepository';
import {
  getRecentDiagnosticEvents,
  recordDiagnosticEvent,
} from '@/repositories/diagnosticsRepository';

describe('SQLite Persistence & Migrations (Real node:sqlite)', () => {
  let db;

  beforeEach(async () => {
    db = createInMemorySqliteDatabase();
    await runMigrations(db);
  });

  afterEach(async () => {
    await db.closeAsync();
  });

  test('applies all schema migrations idempotently', async () => {
    expect(await getSchemaVersion(db)).toBe(CURRENT_SCHEMA_VERSION);
    const secondRun = await runMigrations(db);
    expect(secondRun.appliedNow).toEqual([]);
    expect(secondRun.currentVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  test('persists and updates user preferences', async () => {
    const defaults = await getPreferences(db);
    expect(defaults.dailyStepGoal).toBe(10000);
    expect(defaults.onboardingCompleted).toBe(false);

    const updated = await updatePreferences(db, {
      dailyStepGoal: 8500,
      heightCm: 178,
      weightKg: 72.5,
      unitSystem: 'imperial',
      themeMode: 'dark',
      onboardingCompleted: true,
    });
    expect(updated.dailyStepGoal).toBe(8500);

    const reloaded = await getPreferences(db);
    expect(reloaded.heightCm).toBe(178);
    expect(reloaded.weightKg).toBe(72.5);
    expect(reloaded.unitSystem).toBe('imperial');
    expect(reloaded.themeMode).toBe('dark');
    expect(reloaded.onboardingCompleted).toBe(true);
  });

  test('commits ledger, checkpoint, daily summary, and hourly bucket atomically and prevents duplicate replay', async () => {
    await createTrackingSession(db, {
      sessionId: 'sess_1',
      providerId: 'android_step_counter',
      startedAtWallMs: 1000,
    });

    const args = {
      ledgerEvent: {
        eventId: 'evt:test:1',
        providerId: 'android_step_counter',
        sessionId: 'sess_1',
        dayKey: '2026-12-25',
        hour: 9,
        sourceClassification: 'hardware_cumulative',
        status: 'accepted',
        cumulativeValue: 1200,
        stepDelta: 200,
        sensorTimestampMs: 50000,
        wallClockMs: Date.UTC(2026, 11, 25, 9, 15, 0),
        elapsedRealtimeMs: 50000,
        bootGeneration: 1,
        reason: 'cumulative_delta_accepted',
        qualityFlag: 'hardware_measured',
      },
      nextCheckpoint: {
        providerId: 'android_step_counter',
        sessionId: 'sess_1',
        lastCumulativeValue: 1200,
        lastSensorTimestampMs: 50000,
        lastWallClockMs: Date.UTC(2026, 11, 25, 9, 15, 0),
        lastElapsedRealtimeMs: 50000,
        bootGeneration: 1,
        lastDayKey: '2026-12-25',
      },
      acceptedDelta: 200,
      dayKey: '2026-12-25',
      hour: 9,
      attributedReliable: true,
      timezoneId: 'UTC',
      utcOffsetMinutes: 0,
      goalSnapshot: 10000,
      metricsCalculator: (steps) => ({
        estimatedDistanceM: steps * 0.72,
        estimatedActiveSeconds: null,
        estimatedActiveCaloriesKcal: null,
        stepLengthMUsed: 0.72,
        stepLengthSourceUsed: 'default_estimate',
        weightKgUsed: null,
      }),
    };

    const first = await applyReconciliationAtomically(db, args);
    expect(first.applied).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(first.dailyTotal).toBe(200);

    // Exact replay must be ignored idempotently
    const replay = await applyReconciliationAtomically(db, args);
    expect(replay.applied).toBe(false);
    expect(replay.duplicate).toBe(true);

    const day = await getDailyActivity(db, '2026-12-25');
    expect(day.steps).toBe(200);
    expect(day.estimatedDistanceM).toBeCloseTo(144, 1);

    const hourly = await getHourlyActivity(db, '2026-12-25');
    expect(hourly).toHaveLength(1);
    expect(hourly[0].hour).toBe(9);
    expect(hourly[0].steps).toBe(200);

    const cp = await getCheckpoint(db, 'android_step_counter');
    expect(cp.lastCumulativeValue).toBe(1200);

    const sessions = await getRecentSessions(db);
    expect(sessions[0].totalAcceptedSteps).toBe(200);

    const history = await getDailyHistory(db);
    expect(history).toHaveLength(1);
  });

  test('rolls back entire transaction when write fails mid-way', async () => {
    await expect(
      applyReconciliationAtomically(db, {
        ledgerEvent: {
          eventId: 'evt:bad:1',
          providerId: 'android_step_counter',
          dayKey: '2026-12-25',
          hour: 99, // Invalid CHECK constraint in hourly_activity (0..23)
          sourceClassification: 'hardware_cumulative',
          status: 'accepted',
          cumulativeValue: 500,
          stepDelta: 100,
          wallClockMs: Date.now(),
        },
        nextCheckpoint: {
          providerId: 'android_step_counter',
          lastCumulativeValue: 500,
          lastDayKey: '2026-12-25',
        },
        acceptedDelta: 100,
        dayKey: '2026-12-25',
        hour: 99,
        timezoneId: 'UTC',
      })
    ).rejects.toThrow();

    expect(await getDailyActivity(db, '2026-12-25')).toBeNull();
    expect(await getCheckpoint(db, 'android_step_counter')).toBeNull();
  });

  test('keeps diagnostic_events bounded', async () => {
    for (let i = 0; i < 515; i += 1) {
      await recordDiagnosticEvent(db, {
        level: 'info',
        category: 'test',
        message: `Event ${i}`,
      });
    }
    const events = await getRecentDiagnosticEvents(db, 600);
    expect(events.length).toBeLessThanOrEqual(500);
  });
});
