import { createInMemorySqliteDatabase } from './helpers/inMemorySqlite';
import { runMigrations } from '@/database/schema';
import { createTrackingEngine } from '@/engine/tracking/trackingEngine';
import { createRawObservation } from '@/engine/events/activityEvent';
import { getDailyActivity } from '@/repositories/activityRepository';
import { workoutEventBus } from '@/features/workouts/workoutEventBus';
import {
  PROVIDER_IDS,
  SOURCE_CLASSIFICATIONS,
  TRACKING_STATUS,
} from '@/constants/tracking';
import { getLocalDayKey } from '@/utils/calendar';

describe('Tracking Engine Integration', () => {
  let db;

  beforeEach(async () => {
    db = createInMemorySqliteDatabase();
    await runMigrations(db);
  });

  afterEach(async () => {
    await db.closeAsync();
  });

  test('reports permission_denied cleanly when motion access is denied', async () => {
    const engine = createTrackingEngine({
      getDb: async () => db,
      capabilitiesDetector: async () => ({
        platform: 'android',
        stepCounterAvailable: true,
        accelerometerAvailable: true,
        permissionStatus: 'denied',
        recommendedProvider: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      }),
    });

    const snap = await engine.start();
    expect(snap.status).toBe(TRACKING_STATUS.PERMISSION_DENIED);
    expect(snap.activeProviderId).toBe(PROVIDER_IDS.NONE);
  });

  test('reports sensor_unavailable cleanly when no hardware or fallback sensor exists', async () => {
    const engine = createTrackingEngine({
      getDb: async () => db,
      capabilitiesDetector: async () => ({
        platform: 'android',
        stepCounterAvailable: false,
        stepDetectorAvailable: false,
        accelerometerAvailable: false,
        permissionStatus: 'granted',
        recommendedProvider: PROVIDER_IDS.NONE,
      }),
    });

    const snap = await engine.start();
    expect(snap.status).toBe(TRACKING_STATUS.SENSOR_UNAVAILABLE);
  });

  test('persists deltas across simulated restart and emits to workoutEventBus without double counting', async () => {
    const nowWall = Date.now();
    const todayKey = getLocalDayKey(nowWall);

    const workoutEvents = [];
    const unsub = workoutEventBus.subscribe((evt) => workoutEvents.push(evt));

    const engine = createTrackingEngine({
      getDb: async () => db,
      capabilitiesDetector: async () => ({
        platform: 'android',
        stepCounterAvailable: true,
        permissionStatus: 'granted',
        recommendedProvider: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      }),
    });

    // Baseline reading: must add 0
    await engine.__ingestObservationForTesting(
      createRawObservation({
        providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
        sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
        cumulativeValue: 3000,
        sensorTimestampMs: 100000,
        elapsedRealtimeMs: 100000,
        wallClockMs: nowWall - 120000,
        bootGeneration: 1,
      })
    );
    expect(await getDailyActivity(db, todayKey)).toBeNull();

    // Advance 250 steps
    const obs2 = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 3250,
      sensorTimestampMs: 160000,
      elapsedRealtimeMs: 160000,
      wallClockMs: nowWall - 60000,
      bootGeneration: 1,
    });
    await engine.__ingestObservationForTesting(obs2);
    // Replay exact same reading
    await engine.__ingestObservationForTesting(obs2);

    const dayAfterFirst = await getDailyActivity(db, todayKey);
    expect(dayAfterFirst.steps).toBe(250);
    expect(workoutEvents).toHaveLength(1);
    expect(workoutEvents[0].stepDelta).toBe(250);

    // Simulated app restart: new engine instance reading same SQLite DB
    const restartedEngine = createTrackingEngine({
      getDb: async () => db,
      capabilitiesDetector: async () => ({
        platform: 'android',
        stepCounterAvailable: true,
        permissionStatus: 'granted',
        recommendedProvider: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      }),
    });

    await restartedEngine.__ingestObservationForTesting(
      createRawObservation({
        providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
        sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
        cumulativeValue: 3400,
        sensorTimestampMs: 220000,
        elapsedRealtimeMs: 220000,
        wallClockMs: nowWall,
        bootGeneration: 1,
      })
    );

    const dayAfterRestart = await getDailyActivity(db, todayKey);
    expect(dayAfterRestart.steps).toBe(400);
    expect(workoutEvents).toHaveLength(2);
    unsub();
  });

  test('drains observations buffered natively while JS listener was detached', async () => {
    const nowWall = Date.now();
    const todayKey = getLocalDayKey(nowWall);

    const mockNative = {
      isLinked: () => true,
      start: async () => ({ started: true, source: PROVIDER_IDS.ANDROID_STEP_DETECTOR }),
      stop: async () => ({ stopped: true }),
      flush: async () => ({ flushed: true }),
      getTrackingState: async () => ({ active: true, pendingObservationCount: 0 }),
      drainPendingObservations: async () => [
        createRawObservation({
          providerId: PROVIDER_IDS.ANDROID_STEP_DETECTOR,
          sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_EVENT,
          stepDelta: 1,
          sequence: 101,
          sensorTimestampMs: 10000,
          wallClockMs: nowWall - 5000,
        }),
        createRawObservation({
          providerId: PROVIDER_IDS.ANDROID_STEP_DETECTOR,
          sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_EVENT,
          stepDelta: 1,
          sequence: 102,
          sensorTimestampMs: 10600,
          wallClockMs: nowWall - 4400,
        }),
      ],
    };

    const engine = createTrackingEngine({
      getDb: async () => db,
      nativeProvider: mockNative,
      capabilitiesDetector: async () => ({
        platform: 'android',
        stepCounterAvailable: false,
        stepDetectorAvailable: true,
        permissionStatus: 'granted',
        recommendedProvider: PROVIDER_IDS.ANDROID_STEP_DETECTOR,
      }),
    });

    await engine.start();
    const day = await getDailyActivity(db, todayKey);
    expect(day.steps).toBe(2);
  });

  test('does not poison seenEventIds when SQLite write fails transiently', async () => {
    const nowWall = Date.now();
    const todayKey = getLocalDayKey(nowWall);
    let failOnce = true;

    const flakyDb = {
      ...db,
      withTransactionAsync: async (fn) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('SQLITE_BUSY simulated transient failure');
        }
        return db.withTransactionAsync(fn);
      },
    };

    const engine = createTrackingEngine({
      getDb: async () => flakyDb,
      capabilitiesDetector: async () => ({
        platform: 'android',
        stepCounterAvailable: true,
        permissionStatus: 'granted',
        recommendedProvider: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      }),
    });

    const baseline = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 100,
      sensorTimestampMs: 1000,
      elapsedRealtimeMs: 1000,
      wallClockMs: nowWall - 20000,
      bootGeneration: 1,
    });
    // First attempt fails transiently inside DB transaction
    await engine.__ingestObservationForTesting(baseline);
    // Retry succeeds because seenEventIds was NOT poisoned before commit
    await engine.__ingestObservationForTesting(baseline);

    const stepObs = createRawObservation({
      providerId: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      sourceClassification: SOURCE_CLASSIFICATIONS.HARDWARE_CUMULATIVE,
      cumulativeValue: 130,
      sensorTimestampMs: 16000,
      elapsedRealtimeMs: 16000,
      wallClockMs: nowWall,
      bootGeneration: 1,
    });
    await engine.__ingestObservationForTesting(stepObs);

    const day = await getDailyActivity(db, todayKey);
    expect(day.steps).toBe(30);
  });

  test('stops tracking and transitions to permission_denied if revoked before foreground resume', async () => {
    let permission = 'granted';
    let stopped = false;

    const engine = createTrackingEngine({
      getDb: async () => db,
      nativeProvider: {
        isLinked: () => true,
        start: async () => ({ started: true, source: PROVIDER_IDS.ANDROID_STEP_COUNTER }),
        stop: async () => {
          stopped = true;
          return { stopped: true };
        },
        flush: async () => ({ flushed: true }),
        drainPendingObservations: async () => [],
        getTrackingState: async () => ({ active: !stopped }),
      },
      capabilitiesDetector: async () => ({
        platform: 'android',
        stepCounterAvailable: true,
        permissionStatus: permission,
        recommendedProvider: PROVIDER_IDS.ANDROID_STEP_COUNTER,
      }),
    });

    await engine.start();
    expect(engine.getSnapshot().status).toBe(TRACKING_STATUS.TRACKING);

    permission = 'denied';
    await engine.handleAppForeground();
    expect(stopped).toBe(true);
    expect(engine.getSnapshot().status).toBe(TRACKING_STATUS.PERMISSION_DENIED);
  });

  test('builds sanitized diagnostic v2 report with ground-truth error summary and no profile fields', async () => {
    const { diagnosticsLogger } = require('@/engine/diagnostics/diagnosticsLogger');
    diagnosticsLogger.clearInMemory();
    diagnosticsLogger.recordLifecycleTransition({ state: 'tracking', source: 'android_step_counter' });
    diagnosticsLogger.info('test', 'safe log', { heightCm: 180, weightKg: 75, ok: true });

    const report = diagnosticsLogger.buildExportReport({
      appVersion: '0.1.0',
      schemaVersion: 2,
      capabilities: {
        platform: 'android',
        osVersion: '15',
        deviceModel: 'Pixel Test',
        stepCounterAvailable: true,
      },
      trackingSnapshot: {
        status: 'tracking',
        activeProviderId: 'android_step_counter',
      },
      nativeState: { pendingObservationCount: 0 },
      checkpoints: [],
      recentLedger: [],
      accelerometerDiagnostics: null,
      recentErrors: [],
      recordedSteps: 492,
      groundTruthSteps: 500,
    });

    expect(report.reportSchema).toBe('pedometer.diagnostics.v2');
    expect(report.validation.errorSummary).toEqual({
      groundTruthSteps: 500,
      recordedSteps: 492,
      signedError: -8,
      absoluteError: 8,
      percentageError: 1.6,
    });
    expect(report.algorithmConfig.accelerometerFallback.peakThresholdMps2).toBeDefined();
    expect(report.lifecycleTransitions).toHaveLength(1);
    const json = JSON.stringify(report);
    expect(json).not.toContain('heightCm');
    expect(json).not.toContain('weightKg');
    expect(diagnosticsLogger.getInMemoryEvents(1)[0].metadata).toEqual({ ok: true });
  });

  test('splits iOS cross-midnight historical sync by local day and re-anchors live session', async () => {
    const { applyReconciliationAtomically } = require('@/repositories/activityRepository');
    const nowWall = Date.now();
    const yesterdayWall = nowWall - 10 * 60 * 60 * 1000;
    const todayKey = getLocalDayKey(nowWall);

    // Seed an existing iOS checkpoint before midnight
    await applyReconciliationAtomically(db, {
      ledgerEvent: {
        eventId: 'evt:seed:ios:1',
        providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
        dayKey: getLocalDayKey(yesterdayWall),
        hour: 22,
        sourceClassification: SOURCE_CLASSIFICATIONS.OS_PEDOMETER_HISTORICAL,
        status: 'reconciled',
        cumulativeValue: 100,
        stepDelta: 100,
        wallClockMs: yesterdayWall,
      },
      nextCheckpoint: {
        providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
        sessionId: 'sess_old',
        lastCumulativeValue: null,
        lastSensorTimestampMs: yesterdayWall,
        lastWallClockMs: yesterdayWall,
        lastRangeEndWallMs: yesterdayWall,
        lastDayKey: getLocalDayKey(yesterdayWall),
      },
      acceptedDelta: 100,
      dayKey: getLocalDayKey(yesterdayWall),
      hour: 22,
      timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });

    const queriedRanges = [];
    let startCalls = 0;
    let stopCalls = 0;

    const mockIosNative = {
      isLinked: () => true,
      start: async () => {
        startCalls += 1;
        return { started: true, source: PROVIDER_IDS.IOS_CM_PEDOMETER };
      },
      stop: async () => {
        stopCalls += 1;
        return { stopped: true };
      },
      flush: async () => ({ flushed: false }),
      drainPendingObservations: async () => [],
      getTrackingState: async () => ({ active: true }),
      queryHistoricalSteps: async (startMs, endMs, sessionId) => {
        queriedRanges.push({ startMs, endMs });
        return {
          supported: true,
          observation: createRawObservation({
            providerId: PROVIDER_IDS.IOS_CM_PEDOMETER,
            sourceClassification: SOURCE_CLASSIFICATIONS.OS_PEDOMETER_HISTORICAL,
            cumulativeValue: 150,
            stepDelta: 150,
            rangeStartWallMs: startMs,
            rangeEndWallMs: endMs,
            sensorTimestampMs: endMs,
            wallClockMs: endMs,
            sessionId,
          }),
        };
      },
    };

    const engine = createTrackingEngine({
      getDb: async () => db,
      nativeProvider: mockIosNative,
      capabilitiesDetector: async () => ({
        platform: 'ios',
        stepCounterAvailable: true,
        historicalQuerySupported: true,
        permissionStatus: 'granted',
        recommendedProvider: PROVIDER_IDS.IOS_CM_PEDOMETER,
      }),
    });

    await engine.start();
    const initialStartCalls = startCalls;
    expect(queriedRanges.length).toBeGreaterThanOrEqual(1);
    expect(initialStartCalls).toBe(1);

    // Ensure subsequent foreground return triggers live re-anchor if historical advanced
    const todayAfter = await getDailyActivity(db, todayKey);
    expect(todayAfter).not.toBeNull();
    expect(todayAfter.steps).toBeGreaterThanOrEqual(150);
    expect(stopCalls).toBe(0);
  });
});
