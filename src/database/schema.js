/**
 * Versioned, non-destructive SQLite schema migrations.
 *
 * Rules:
 * - Never drop user activity tables during migration.
 * - Track applied versions in schema_migrations.
 * - Fail loudly with a recoverable error state rather than wiping data.
 */

export const CURRENT_SCHEMA_VERSION = 2;

export const MIGRATIONS = [
  {
    version: 1,
    description: 'Initial core schema for preferences, daily/hourly activity, checkpoints, reconciliation ledger, sessions, and diagnostics.',
    statements: [
      `CREATE TABLE IF NOT EXISTS user_preferences (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        daily_step_goal INTEGER NOT NULL DEFAULT 10000,
        height_cm REAL,
        weight_kg REAL,
        unit_system TEXT NOT NULL DEFAULT 'metric',
        manual_step_length_m REAL,
        theme_mode TEXT NOT NULL DEFAULT 'system',
        onboarding_completed INTEGER NOT NULL DEFAULT 0,
        foreground_service_enabled INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS daily_activity (
        day_key TEXT PRIMARY KEY,
        timezone_id TEXT NOT NULL,
        utc_offset_minutes INTEGER NOT NULL DEFAULT 0,
        steps INTEGER NOT NULL DEFAULT 0 CHECK (steps >= 0),
        goal_snapshot INTEGER NOT NULL DEFAULT 10000,
        estimated_distance_m REAL,
        estimated_active_seconds REAL,
        estimated_active_calories_kcal REAL,
        step_length_m_used REAL,
        step_length_source_used TEXT,
        weight_kg_used REAL,
        data_quality TEXT NOT NULL DEFAULT 'hardware_measured',
        attribution_notes TEXT,
        last_event_wall_ms INTEGER,
        updated_at_ms INTEGER NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS hourly_activity (
        day_key TEXT NOT NULL,
        hour INTEGER NOT NULL CHECK (hour >= 0 AND hour <= 23),
        steps INTEGER NOT NULL DEFAULT 0 CHECK (steps >= 0),
        attributed_reliable INTEGER NOT NULL DEFAULT 1,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (day_key, hour)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_hourly_day ON hourly_activity (day_key);`,
      `CREATE TABLE IF NOT EXISTS sensor_checkpoints (
        provider_id TEXT PRIMARY KEY,
        session_id TEXT,
        last_cumulative_value INTEGER,
        last_sensor_timestamp_ms INTEGER,
        last_wall_clock_ms INTEGER,
        last_elapsed_realtime_ms INTEGER,
        boot_generation INTEGER,
        last_range_end_wall_ms INTEGER,
        last_day_key TEXT,
        updated_at_ms INTEGER NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS activity_ledger (
        event_id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        session_id TEXT,
        day_key TEXT NOT NULL,
        hour INTEGER,
        source_classification TEXT NOT NULL,
        status TEXT NOT NULL,
        cumulative_value INTEGER,
        step_delta INTEGER,
        sensor_timestamp_ms INTEGER,
        wall_clock_ms INTEGER NOT NULL,
        elapsed_realtime_ms INTEGER,
        boot_generation INTEGER,
        reason TEXT,
        quality_flag TEXT,
        created_at_ms INTEGER NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_ledger_day_time ON activity_ledger (day_key, wall_clock_ms);`,
      `CREATE INDEX IF NOT EXISTS idx_ledger_provider_created ON activity_ledger (provider_id, created_at_ms DESC);`,
      `CREATE TABLE IF NOT EXISTS tracking_sessions (
        session_id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        started_at_wall_ms INTEGER NOT NULL,
        ended_at_wall_ms INTEGER,
        start_elapsed_ms INTEGER,
        end_elapsed_ms INTEGER,
        status TEXT NOT NULL,
        end_reason TEXT,
        total_accepted_steps INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_started ON tracking_sessions (started_at_wall_ms DESC);`,
      `CREATE TABLE IF NOT EXISTS diagnostic_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        category TEXT NOT NULL,
        message TEXT NOT NULL,
        metadata_json TEXT,
        created_at_ms INTEGER NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_diagnostics_created ON diagnostic_events (created_at_ms DESC);`,
    ],
  },
  {
    version: 2,
    description: 'Reserve future walking workout summary table without enabling workout logic in Phase 1.',
    statements: [
      `CREATE TABLE IF NOT EXISTS workout_sessions_reserved (
        workout_id TEXT PRIMARY KEY,
        activity_type TEXT NOT NULL,
        started_at_wall_ms INTEGER NOT NULL,
        ended_at_wall_ms INTEGER,
        timezone_id TEXT NOT NULL,
        steps INTEGER NOT NULL DEFAULT 0 CHECK (steps >= 0),
        estimated_distance_m REAL,
        active_duration_seconds REAL,
        status TEXT NOT NULL,
        metadata_json TEXT,
        created_at_ms INTEGER NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_workouts_reserved_started ON workout_sessions_reserved (started_at_wall_ms DESC);`,
    ],
  },
];

/**
 * Applies pending migrations inside transactions.
 * Compatible with expo-sqlite async API and our in-memory test adapter.
 */
export async function runMigrations(db) {
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at_ms INTEGER NOT NULL
    );
  `);

  const rows = await db.getAllAsync('SELECT version FROM schema_migrations ORDER BY version ASC;');
  const applied = new Set(rows.map((r) => r.version));

  const appliedNow = [];
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    await db.withTransactionAsync(async () => {
      for (const stmt of migration.statements) {
        await db.execAsync(stmt);
      }
      await db.runAsync(
        'INSERT INTO schema_migrations (version, description, applied_at_ms) VALUES (?, ?, ?);',
        [migration.version, migration.description, Date.now()]
      );
    });
    appliedNow.push(migration.version);
  }

  return {
    currentVersion: await getSchemaVersion(db),
    appliedNow,
  };
}

export async function getSchemaVersion(db) {
  const row = await db.getFirstAsync('SELECT MAX(version) AS version FROM schema_migrations;');
  return row && typeof row.version === 'number' ? row.version : 0;
}
