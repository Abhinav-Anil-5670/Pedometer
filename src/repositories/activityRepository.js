/**
 * Repository for sensor checkpoints, idempotent reconciliation ledger,
 * daily activity summaries, and hourly activity buckets.
 *
 * All accepted step mutations execute inside a single SQLite transaction so
 * checkpoints and daily totals cannot drift apart on interruption or crash.
 */

function mapCheckpointRow(row) {
  if (!row) return null;
  return {
    providerId: row.provider_id,
    sessionId: row.session_id || null,
    lastCumulativeValue:
      row.last_cumulative_value === null || row.last_cumulative_value === undefined
        ? null
        : Number(row.last_cumulative_value),
    lastSensorTimestampMs:
      row.last_sensor_timestamp_ms === null || row.last_sensor_timestamp_ms === undefined
        ? null
        : Number(row.last_sensor_timestamp_ms),
    lastWallClockMs:
      row.last_wall_clock_ms === null || row.last_wall_clock_ms === undefined
        ? null
        : Number(row.last_wall_clock_ms),
    lastElapsedRealtimeMs:
      row.last_elapsed_realtime_ms === null || row.last_elapsed_realtime_ms === undefined
        ? null
        : Number(row.last_elapsed_realtime_ms),
    bootGeneration:
      row.boot_generation === null || row.boot_generation === undefined
        ? null
        : Number(row.boot_generation),
    lastRangeEndWallMs:
      row.last_range_end_wall_ms === null || row.last_range_end_wall_ms === undefined
        ? null
        : Number(row.last_range_end_wall_ms),
    lastDayKey: row.last_day_key || null,
    updatedAtMs: Number(row.updated_at_ms || 0),
  };
}

function mapDailyRow(row) {
  if (!row) return null;
  return {
    dayKey: row.day_key,
    timezoneId: row.timezone_id,
    utcOffsetMinutes: Number(row.utc_offset_minutes || 0),
    steps: Number(row.steps || 0),
    goalSnapshot: Number(row.goal_snapshot || 10000),
    estimatedDistanceM:
      row.estimated_distance_m === null || row.estimated_distance_m === undefined
        ? null
        : Number(row.estimated_distance_m),
    estimatedActiveSeconds:
      row.estimated_active_seconds === null || row.estimated_active_seconds === undefined
        ? null
        : Number(row.estimated_active_seconds),
    estimatedActiveCaloriesKcal:
      row.estimated_active_calories_kcal === null ||
      row.estimated_active_calories_kcal === undefined
        ? null
        : Number(row.estimated_active_calories_kcal),
    stepLengthMUsed:
      row.step_length_m_used === null || row.step_length_m_used === undefined
        ? null
        : Number(row.step_length_m_used),
    stepLengthSourceUsed: row.step_length_source_used || null,
    weightKgUsed:
      row.weight_kg_used === null || row.weight_kg_used === undefined
        ? null
        : Number(row.weight_kg_used),
    dataQuality: row.data_quality || 'hardware_measured',
    attributionNotes: row.attribution_notes || null,
    lastEventWallMs:
      row.last_event_wall_ms === null || row.last_event_wall_ms === undefined
        ? null
        : Number(row.last_event_wall_ms),
    updatedAtMs: Number(row.updated_at_ms || 0),
  };
}

export async function getCheckpoint(db, providerId) {
  const row = await db.getFirstAsync(
    'SELECT * FROM sensor_checkpoints WHERE provider_id = ?;',
    [providerId]
  );
  return mapCheckpointRow(row);
}

export async function getAllCheckpoints(db) {
  const rows = await db.getAllAsync('SELECT * FROM sensor_checkpoints ORDER BY updated_at_ms DESC;');
  return rows.map(mapCheckpointRow);
}

export async function getDailyActivity(db, dayKey) {
  const row = await db.getFirstAsync('SELECT * FROM daily_activity WHERE day_key = ?;', [dayKey]);
  return mapDailyRow(row);
}

export async function getDailyHistory(db, limit = 60, offset = 0) {
  const rows = await db.getAllAsync(
    'SELECT * FROM daily_activity ORDER BY day_key DESC LIMIT ? OFFSET ?;',
    [limit, offset]
  );
  return rows.map(mapDailyRow);
}

export async function getHourlyActivity(db, dayKey) {
  const rows = await db.getAllAsync(
    'SELECT hour, steps, attributed_reliable, updated_at_ms FROM hourly_activity WHERE day_key = ? ORDER BY hour ASC;',
    [dayKey]
  );
  return rows.map((row) => ({
    hour: Number(row.hour),
    steps: Number(row.steps || 0),
    attributedReliable: Boolean(row.attributed_reliable),
    updatedAtMs: Number(row.updated_at_ms || 0),
  }));
}

export async function hasLedgerEvent(db, eventId) {
  const row = await db.getFirstAsync(
    'SELECT event_id FROM activity_ledger WHERE event_id = ? LIMIT 1;',
    [eventId]
  );
  return Boolean(row);
}

export async function getRecentLedgerEvents(db, limit = 40) {
  const rows = await db.getAllAsync(
    'SELECT * FROM activity_ledger ORDER BY created_at_ms DESC LIMIT ?;',
    [limit]
  );
  return rows.map((row) => ({
    eventId: row.event_id,
    providerId: row.provider_id,
    sessionId: row.session_id,
    dayKey: row.day_key,
    hour: row.hour === null || row.hour === undefined ? null : Number(row.hour),
    sourceClassification: row.source_classification,
    status: row.status,
    cumulativeValue:
      row.cumulative_value === null || row.cumulative_value === undefined
        ? null
        : Number(row.cumulative_value),
    stepDelta:
      row.step_delta === null || row.step_delta === undefined ? null : Number(row.step_delta),
    sensorTimestampMs:
      row.sensor_timestamp_ms === null || row.sensor_timestamp_ms === undefined
        ? null
        : Number(row.sensor_timestamp_ms),
    wallClockMs: Number(row.wall_clock_ms),
    elapsedRealtimeMs:
      row.elapsed_realtime_ms === null || row.elapsed_realtime_ms === undefined
        ? null
        : Number(row.elapsed_realtime_ms),
    bootGeneration:
      row.boot_generation === null || row.boot_generation === undefined
        ? null
        : Number(row.boot_generation),
    reason: row.reason || null,
    qualityFlag: row.quality_flag || null,
    createdAtMs: Number(row.created_at_ms),
  }));
}

/**
 * Updates today's goal snapshot without modifying historical days or totals.
 */
export async function updateTodayGoalSnapshot(db, dayKey, goalSnapshot) {
  const existing = await getDailyActivity(db, dayKey);
  if (!existing) return null;
  const now = Date.now();
  await db.runAsync(
    'UPDATE daily_activity SET goal_snapshot = ?, updated_at_ms = ? WHERE day_key = ?;',
    [goalSnapshot, now, dayKey]
  );
  return { ...existing, goalSnapshot, updatedAtMs: now };
}

/**
 * Atomically persists a reconciliation decision:
 * 1. Inserts ledger record with event_id uniqueness check (idempotency).
 * 2. Updates sensor checkpoint if provided.
 * 3. Upserts daily_activity summary if acceptedDelta > 0 or createDailyRowIfMissing.
 * 4. Upserts hourly_activity bucket if acceptedDelta > 0 and hour is valid.
 *
 * Returns { applied: boolean, duplicate: boolean, dailyTotal: number | null }.
 */
export async function applyReconciliationAtomically(
  db,
  {
    ledgerEvent,
    nextCheckpoint,
    acceptedDelta = 0,
    dayKey,
    hour,
    attributedReliable = true,
    timezoneId,
    utcOffsetMinutes = 0,
    goalSnapshot = 10000,
    metricsCalculator = null,
    dataQuality = 'hardware_measured',
    attributionNotes = null,
  }
) {
  const now = Date.now();
  let duplicate = false;
  let newDailyTotal = null;

  await db.withTransactionAsync(async () => {
    const existingEvent = await db.getFirstAsync(
      'SELECT event_id FROM activity_ledger WHERE event_id = ? LIMIT 1;',
      [ledgerEvent.eventId]
    );
    if (existingEvent) {
      duplicate = true;
      return;
    }

    await db.runAsync(
      `INSERT INTO activity_ledger (
        event_id, provider_id, session_id, day_key, hour, source_classification,
        status, cumulative_value, step_delta, sensor_timestamp_ms, wall_clock_ms,
        elapsed_realtime_ms, boot_generation, reason, quality_flag, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        ledgerEvent.eventId,
        ledgerEvent.providerId,
        ledgerEvent.sessionId || null,
        ledgerEvent.dayKey || dayKey,
        ledgerEvent.hour !== undefined && ledgerEvent.hour !== null ? ledgerEvent.hour : null,
        ledgerEvent.sourceClassification,
        ledgerEvent.status,
        ledgerEvent.cumulativeValue !== undefined ? ledgerEvent.cumulativeValue : null,
        ledgerEvent.stepDelta !== undefined ? ledgerEvent.stepDelta : null,
        ledgerEvent.sensorTimestampMs !== undefined ? ledgerEvent.sensorTimestampMs : null,
        ledgerEvent.wallClockMs,
        ledgerEvent.elapsedRealtimeMs !== undefined ? ledgerEvent.elapsedRealtimeMs : null,
        ledgerEvent.bootGeneration !== undefined ? ledgerEvent.bootGeneration : null,
        ledgerEvent.reason || null,
        ledgerEvent.qualityFlag || null,
        now,
      ]
    );

    if (nextCheckpoint) {
      await db.runAsync(
        `INSERT INTO sensor_checkpoints (
          provider_id, session_id, last_cumulative_value, last_sensor_timestamp_ms,
          last_wall_clock_ms, last_elapsed_realtime_ms, boot_generation,
          last_range_end_wall_ms, last_day_key, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider_id) DO UPDATE SET
          session_id = excluded.session_id,
          last_cumulative_value = excluded.last_cumulative_value,
          last_sensor_timestamp_ms = excluded.last_sensor_timestamp_ms,
          last_wall_clock_ms = excluded.last_wall_clock_ms,
          last_elapsed_realtime_ms = excluded.last_elapsed_realtime_ms,
          boot_generation = excluded.boot_generation,
          last_range_end_wall_ms = excluded.last_range_end_wall_ms,
          last_day_key = excluded.last_day_key,
          updated_at_ms = excluded.updated_at_ms;`,
        [
          nextCheckpoint.providerId,
          nextCheckpoint.sessionId || null,
          nextCheckpoint.lastCumulativeValue !== undefined
            ? nextCheckpoint.lastCumulativeValue
            : null,
          nextCheckpoint.lastSensorTimestampMs !== undefined
            ? nextCheckpoint.lastSensorTimestampMs
            : null,
          nextCheckpoint.lastWallClockMs !== undefined ? nextCheckpoint.lastWallClockMs : null,
          nextCheckpoint.lastElapsedRealtimeMs !== undefined
            ? nextCheckpoint.lastElapsedRealtimeMs
            : null,
          nextCheckpoint.bootGeneration !== undefined ? nextCheckpoint.bootGeneration : null,
          nextCheckpoint.lastRangeEndWallMs !== undefined
            ? nextCheckpoint.lastRangeEndWallMs
            : null,
          nextCheckpoint.lastDayKey || dayKey,
          now,
        ]
      );
    }

    if (acceptedDelta > 0 && dayKey) {
      const existingDay = await db.getFirstAsync(
        'SELECT * FROM daily_activity WHERE day_key = ?;',
        [dayKey]
      );
      const prevSteps = existingDay ? Number(existingDay.steps || 0) : 0;
      const nextSteps = prevSteps + acceptedDelta;
      newDailyTotal = nextSteps;

      const derived = metricsCalculator
        ? metricsCalculator(nextSteps, existingDay ? mapDailyRow(existingDay) : null)
        : {};

      const mergedNotes = attributionNotes
        ? existingDay?.attribution_notes
          ? existingDay.attribution_notes.includes(attributionNotes)
            ? existingDay.attribution_notes
            : `${existingDay.attribution_notes}; ${attributionNotes}`
          : attributionNotes
        : existingDay?.attribution_notes || null;

      await db.runAsync(
        `INSERT INTO daily_activity (
          day_key, timezone_id, utc_offset_minutes, steps, goal_snapshot,
          estimated_distance_m, estimated_active_seconds, estimated_active_calories_kcal,
          step_length_m_used, step_length_source_used, weight_kg_used,
          data_quality, attribution_notes, last_event_wall_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(day_key) DO UPDATE SET
          steps = excluded.steps,
          estimated_distance_m = excluded.estimated_distance_m,
          estimated_active_seconds = excluded.estimated_active_seconds,
          estimated_active_calories_kcal = excluded.estimated_active_calories_kcal,
          step_length_m_used = excluded.step_length_m_used,
          step_length_source_used = excluded.step_length_source_used,
          weight_kg_used = excluded.weight_kg_used,
          data_quality = excluded.data_quality,
          attribution_notes = excluded.attribution_notes,
          last_event_wall_ms = excluded.last_event_wall_ms,
          updated_at_ms = excluded.updated_at_ms;`,
        [
          dayKey,
          existingDay?.timezone_id || timezoneId || 'UTC',
          existingDay?.utc_offset_minutes ?? utcOffsetMinutes,
          nextSteps,
          existingDay?.goal_snapshot ?? goalSnapshot,
          derived.estimatedDistanceM ?? existingDay?.estimated_distance_m ?? null,
          derived.estimatedActiveSeconds ?? existingDay?.estimated_active_seconds ?? null,
          derived.estimatedActiveCaloriesKcal ??
            existingDay?.estimated_active_calories_kcal ??
            null,
          derived.stepLengthMUsed ?? existingDay?.step_length_m_used ?? null,
          derived.stepLengthSourceUsed ?? existingDay?.step_length_source_used ?? null,
          derived.weightKgUsed ?? existingDay?.weight_kg_used ?? null,
          dataQuality || existingDay?.data_quality || 'hardware_measured',
          mergedNotes,
          ledgerEvent.wallClockMs,
          now,
        ]
      );

      if (typeof hour === 'number') {
        const existingHour = await db.getFirstAsync(
          'SELECT steps, attributed_reliable FROM hourly_activity WHERE day_key = ? AND hour = ?;',
          [dayKey, hour]
        );
        const nextHourSteps = (existingHour ? Number(existingHour.steps || 0) : 0) + acceptedDelta;
        const reliableFlag =
          existingHour && !existingHour.attributed_reliable ? 0 : attributedReliable ? 1 : 0;
        await db.runAsync(
          `INSERT INTO hourly_activity (day_key, hour, steps, attributed_reliable, updated_at_ms)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(day_key, hour) DO UPDATE SET
             steps = excluded.steps,
             attributed_reliable = excluded.attributed_reliable,
             updated_at_ms = excluded.updated_at_ms;`,
          [dayKey, hour, nextHourSteps, reliableFlag, now]
        );
      }

      if (ledgerEvent.sessionId) {
        await db.runAsync(
          'UPDATE tracking_sessions SET total_accepted_steps = total_accepted_steps + ? WHERE session_id = ?;',
          [acceptedDelta, ledgerEvent.sessionId]
        );
      }
    }
  });

  return {
    applied: !duplicate,
    duplicate,
    dailyTotal: newDailyTotal,
  };
}
