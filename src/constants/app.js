/**
 * Centralized application branding and metadata.
 * Update this single file to rename or rebrand the application.
 */
export const APP_BRAND = Object.freeze({
  name: 'Pedometer',
  slug: 'pedometer',
  version: '0.1.0',
  phase: 'Phase 1 — Foundation & Native Engine',
  tagline: 'Offline-first daily step tracking built for accuracy and low battery impact.',
  databaseName: 'pedometer.db',
  supportNote: 'All activity data and body profile metrics stay strictly on your device.',
  backupNote:
    'Android cloud backup is disabled (android:allowBackup=false). On iOS, the local SQLite database resides in the app Documents/SQLite directory and may be included in iCloud/device backups unless excluded in a future release.',
});
