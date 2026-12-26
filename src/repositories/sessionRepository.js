export async function createTrackingSession(db, session) {
  const now = Date.now();
  await db.runAsync(
    `INSERT INTO tracking_sessions (
      session_id, provider_id, started_at_wall_ms, ended_at_wall_ms,
      start_elapsed_ms, end_elapsed_ms, status, end_reason,
      total_accepted_steps, created_at_ms
    ) VALUES (?, ?, ?, NULL, ?, NULL, 'active', NULL, 0, ?);`,
    [
      session.sessionId,
      session.providerId,
      session.startedAtWallMs || now,
      session.startElapsedMs ?? null,
      now,
    ]
  );
  return session;
}

export async function endTrackingSession(db, sessionId, { endReason = 'stopped', endElapsedMs = null } = {}) {
  const now = Date.now();
  await db.runAsync(
    `UPDATE tracking_sessions
     SET ended_at_wall_ms = ?, end_elapsed_ms = ?, status = 'ended', end_reason = ?
     WHERE session_id = ?;`,
    [now, endElapsedMs, endReason, sessionId]
  );
}

export async function getRecentSessions(db, limit = 20) {
  const rows = await db.getAllAsync(
    'SELECT * FROM tracking_sessions ORDER BY started_at_wall_ms DESC LIMIT ?;',
    [limit]
  );
  return rows.map((r) => ({
    sessionId: r.session_id,
    providerId: r.provider_id,
    startedAtWallMs: Number(r.started_at_wall_ms),
    endedAtWallMs: r.ended_at_wall_ms ? Number(r.ended_at_wall_ms) : null,
    status: r.status,
    endReason: r.end_reason || null,
    totalAcceptedSteps: Number(r.total_accepted_steps || 0),
  }));
}
