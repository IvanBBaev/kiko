// Online backup of the SQLite database (uses SQLite's backup API — safe while
// the DB is in use). Run from cron for a basic backup strategy; for continuous
// replication graduate to Litestream.
// The stamp/dest-path derivation is the pure core in format.ts (unit-tested).
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../config.js';
import { sqlite } from '../db/client.js';
import { backupDestPath, backupStamp } from './format.js';

const dest = backupDestPath(config.dbPath, backupStamp(new Date()));
mkdirSync(dirname(dest), { recursive: true });

try {
  await sqlite.backup(dest);
  console.log(`Backup written: ${dest}`);
  process.exit(0);
} catch (err) {
  console.error('Backup failed:', err);
  process.exit(1);
}
