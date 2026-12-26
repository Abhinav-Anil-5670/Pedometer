const { DatabaseSync } = require('node:sqlite');

/**
 * Wraps Node 24's real built-in SQLite engine (`node:sqlite`) behind the
 * exact async API surface exposed by `expo-sqlite`.
 *
 * Tests therefore execute genuine SQLite DDL, indexes, CHECK constraints,
 * UNIQUE primary keys, ON CONFLICT upserts, and transactional rollbacks.
 */
function createInMemorySqliteDatabase() {
  const raw = new DatabaseSync(':memory:');
  let inTransaction = false;

  const adapter = {
    async execAsync(sql) {
      raw.exec(sql);
    },
    async runAsync(sql, params = []) {
      const stmt = raw.prepare(sql);
      const result = stmt.run(...params);
      return {
        changes: result.changes,
        lastInsertRowId: Number(result.lastInsertRowid ?? 0),
      };
    },
    async getFirstAsync(sql, params = []) {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...params);
      return row ? { ...row } : null;
    },
    async getAllAsync(sql, params = []) {
      const stmt = raw.prepare(sql);
      return stmt.all(...params).map((r) => ({ ...r }));
    },
    async withTransactionAsync(fn) {
      if (inTransaction) {
        return fn();
      }
      inTransaction = true;
      raw.exec('BEGIN IMMEDIATE;');
      try {
        const res = await fn();
        raw.exec('COMMIT;');
        return res;
      } catch (error) {
        raw.exec('ROLLBACK;');
        throw error;
      } finally {
        inTransaction = false;
      }
    },
    async closeAsync() {
      raw.close();
    },
    __raw: raw,
  };

  return adapter;
}

module.exports = { createInMemorySqliteDatabase };
