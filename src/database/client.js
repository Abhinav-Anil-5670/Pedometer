import * as SQLite from 'expo-sqlite';
import { APP_BRAND } from '@/constants/app';
import { runMigrations, getSchemaVersion } from '@/database/schema';

let dbInstance = null;
let initPromise = null;
let lastInitError = null;

/**
 * Opens the local SQLite database, configures WAL and foreign keys, and runs
 * non-destructive migrations. Never deletes the database if initialization fails.
 */
export async function getDatabase() {
  if (dbInstance) return dbInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const db = await SQLite.openDatabaseAsync(APP_BRAND.databaseName);
      await db.execAsync('PRAGMA journal_mode = WAL;');
      await db.execAsync('PRAGMA foreign_keys = ON;');
      await db.execAsync('PRAGMA busy_timeout = 5000;');
      await runMigrations(db);
      dbInstance = db;
      lastInitError = null;
      return db;
    } catch (error) {
      lastInitError = error ? String(error.message || error) : 'Unknown database initialization error';
      initPromise = null;
      throw error;
    }
  })();

  return initPromise;
}

export function getLastDatabaseError() {
  return lastInitError;
}

export async function getCurrentDatabaseSchemaVersion() {
  const db = await getDatabase();
  return getSchemaVersion(db);
}

/**
 * Allows tests to inject an in-memory SQLite-compatible adapter.
 */
export function __setDatabaseForTesting(testDb) {
  dbInstance = testDb;
  initPromise = testDb ? Promise.resolve(testDb) : null;
  lastInitError = null;
}
