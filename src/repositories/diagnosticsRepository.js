import { DIAGNOSTICS_LIMITS } from '@/constants/tracking';

export async function recordDiagnosticEvent(db, { level = 'info', category = 'engine', message, metadata = null }) {
  const now = Date.now();
  const metadataJson = metadata ? safeStringify(metadata) : null;
  await db.runAsync(
    `INSERT INTO diagnostic_events (level, category, message, metadata_json, created_at_ms)
     VALUES (?, ?, ?, ?, ?);`,
    [level, category, String(message).slice(0, 500), metadataJson, now]
  );

  // Keep diagnostic log strictly bounded so storage never grows indefinitely
  await db.runAsync(
    `DELETE FROM diagnostic_events
     WHERE id NOT IN (
       SELECT id FROM diagnostic_events ORDER BY id DESC LIMIT ?
     );`,
    [DIAGNOSTICS_LIMITS.maxPersistedEvents]
  );
}

export async function getRecentDiagnosticEvents(db, limit = 80) {
  const rows = await db.getAllAsync(
    'SELECT id, level, category, message, metadata_json, created_at_ms FROM diagnostic_events ORDER BY id DESC LIMIT ?;',
    [limit]
  );
  return rows.map((r) => ({
    id: r.id,
    level: r.level,
    category: r.category,
    message: r.message,
    metadata: safeParse(r.metadata_json),
    createdAtMs: Number(r.created_at_ms),
  }));
}

export async function clearDiagnosticEvents(db) {
  await db.runAsync('DELETE FROM diagnostic_events;');
}

function safeStringify(value) {
  try {
    return JSON.stringify(value).slice(0, 2000);
  } catch {
    return null;
  }
}

function safeParse(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
