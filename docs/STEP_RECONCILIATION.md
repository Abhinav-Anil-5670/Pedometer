# Step Reconciliation Engine

Located in [`src/engine/reconciliation/stepReconciler.js`](../src/engine/reconciliation/stepReconciler.js). Pure, deterministic, side-effect-free, and independently unit tested.

## Invariants

1. Never count the same observation twice (`event_id` PK + monotonic timestamp / range checks).
2. Never emit a negative step delta.
3. Never add the raw cumulative hardware counter value on first read or after app restart.
4. Never erase previously recorded daily activity when a sensor counter resets or the device reboots.
5. Never sum overlapping historical and live `CMPedometer` intervals.
6. Never dump an unobserved multi-day cumulative delta into the current local day.
7. Prefer monotonic timestamps (`elapsedRealtimeMs`, `sensorTimestampMs`) over wall-clock time for ordering and rate sanity checks.

## Decision Rules

### Android Hardware Cumulative (`TYPE_STEP_COUNTER`)

| Condition | Action |
|---|---|
| No prior checkpoint | Store `reset_marker`, save baseline, add `0` steps. |
| `bootGeneration` increased or monotonic uptime dropped (> 5 s tolerance) | Store `reset_marker` (`reboot_detected_*`), preserve prior DB totals, re-baseline. |
| `sensorTimestampMs` or `elapsedRealtimeMs` moved backward | Reject as `out_of_order_*`, keep existing checkpoint. |
| `cumulativeValue < lastCumulativeValue` (no reboot flag) | Store `reset_marker` (`sensor_counter_reset`), preserve prior DB totals, re-baseline. |
| `delta === 0` | Record `duplicate` (`unchanged_cumulative_value`), add `0`. |
| `delta > 250,000` or sustained rate `> 5.5 steps/s` (over ≥ 10 s) | Reject as implausible anomaly, preserve checkpoint. |
| Cross-day gap `> 1 day` or `> 1 hour` spanning midnight | Store `reset_marker` (`unattributed_day_boundary_gap`), re-baseline cleanly without attributing unknown multi-day steps to today. |
| Cross-day gap `≤ 1 hour` spanning single midnight | Accept with `partial_attribution` quality flag and explicit note. |
| Same-day gap `> 1 hour` | Accept daily total, flag hourly bucket `attributedReliable = false`. |
| Normal same-day positive delta | Accept, update checkpoint & hourly bucket atomically. |

### iOS Range Pedometer (`CMPedometer` live + historical)

Tracks `checkpoint.lastRangeEndWallMs` as a high-water mark:
- `rangeEndWallMs <= lastRangeEndWallMs` → rejected as `duplicate` (`range_already_reconciled`).
- Historical query starting before `lastRangeEndWallMs - 1000 ms` → rejected as `overlapping_historical_range` with `suggestedQueryStartMs: checkpoint.lastRangeEndWallMs` so callers can re-query strictly from the high-water mark.
- Cross-midnight historical backfill splits `[lastRangeEndWallMs, nowMs]` by local calendar days via `splitRangeByLocalDays()` so multi-day intervals are attributed per local day.
- After foreground historical backfill advances `lastRangeEndWallMs`, `trackingEngine.js` cleanly stops and re-anchors the live `CMPedometer` stream so subsequent live callbacks do not collide with the historical window.
- Live stream with matching `sessionId` advances via `cumulativeValue - lastCumulativeValue`.
- New live anchor starting before `lastRangeEndWallMs - 1000 ms` → rejected as `overlapping_live_anchor` with `suggestedQueryStartMs: checkpoint.lastRangeEndWallMs`.

### Transient Write Recovery

`trackingEngine.js` adds `observation.eventId` to the in-memory `seenEventIds` set **only after** `applyReconciliationAtomically()` commits successfully, so a transient SQLite failure never permanently poisons retries of valid observations.

### Discrete Events (`TYPE_STEP_DETECTOR`, Accelerometer Fallback)

Accepts strictly positive integer deltas with monotonic sensor timestamps and unique deterministic `event_id`.

## Atomicity & Crash Safety

`activityRepository.applyReconciliationAtomically` runs inside `db.withTransactionAsync`:
1. Check `activity_ledger` for `event_id`.
2. Insert ledger entry.
3. Upsert `sensor_checkpoints`.
4. Upsert `daily_activity` and `hourly_activity` (when `acceptedDelta > 0`).
5. Increment `tracking_sessions.total_accepted_steps`.

If any step throws, SQLite rolls back the entire transaction so checkpoints and daily totals never drift.
