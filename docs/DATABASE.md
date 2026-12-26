# Database Schema & Persistence

SQLite database: `pedometer.db` (WAL mode, `foreign_keys = ON`, `busy_timeout = 5000`).

## Non-Destructive Migrations

- Managed by [`src/database/schema.js`](../src/database/schema.js) via `schema_migrations`.
- Current schema version: **`v2`**.
- Each migration runs inside a transaction (`withTransactionAsync`).
- Initialization or migration failures never wipe the database; `app/_layout.js` shows a recoverable error screen with Retry.

## Tables

| Table | Primary Key | Purpose |
|---|---|---|
| `schema_migrations` | `version` | Tracks applied migration versions and timestamps. |
| `user_preferences` | `id` (`= 1`) | Daily step goal, optional height/weight/manual stride, unit system, theme mode, onboarding flag, FGS toggle. |
| `daily_activity` | `day_key` (`YYYY-MM-DD`) | Persisted daily totals, timezone/offset metadata, goal snapshot, estimated metrics + parameter snapshots, data quality, attribution notes. |
| `hourly_activity` | `(day_key, hour)` | Local hour buckets (0–23) with `attributed_reliable` flag. |
| `sensor_checkpoints` | `provider_id` | Last cumulative value, sensor timestamp, wall clock, monotonic uptime, boot generation, range high-water mark, last day key. |
| `activity_ledger` | `event_id` | Durable idempotent log of raw-to-accepted/rejected/duplicate/reset decisions. Indexed by `(day_key, wall_clock_ms)` and `(provider_id, created_at_ms DESC)`. |
| `tracking_sessions` | `session_id` | Start/end lifecycle metadata and accepted step sum per tracking session. |
| `diagnostic_events` | `id` (auto) | Bounded developer log (pruned to max 500 rows). |
| `workout_sessions_reserved` | `workout_id` | Schema placeholder reserved for Phase 4 dedicated walking workouts (unused in Phase 1). |

## Storage & Backup Behavior

- **Bounded diagnostics:** `diagnostic_events` is auto-pruned to ≤ 500 rows; accelerometer diagnostic sample buffer stays in memory only when explicitly enabled and caps at 1,000 samples.
- **Android backups:** `android:allowBackup` is set to `false` in `app.json` so local fitness records are excluded from cloud backup by default.
- **iOS backups:** Expo SQLite stores `pedometer.db` under the app's Documents/SQLite path, which iOS may include in device/iCloud backups unless explicitly excluded via `NSURLIsExcludedFromBackupKey` in a future phase.
- **Tests:** Automated persistence tests run against real SQLite (`node:sqlite` `DatabaseSync` in Node 24) rather than mock arrays.
