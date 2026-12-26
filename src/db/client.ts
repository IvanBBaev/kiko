import Database from 'better-sqlite3';
import { migrateDatabase } from './migrate.js';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { config } from '../config.js';

mkdirSync(dirname(config.dbPath), { recursive: true });

const sqlite = new Database(config.dbPath);
// Production pragmas: WAL + NORMAL is the standard durability/speed balance
// (atomicity guaranteed; tiny window of data loss only on power failure).
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('synchronous = NORMAL');
sqlite.pragma('busy_timeout = 5000');
sqlite.pragma('cache_size = -20000'); // 20MB page cache
sqlite.pragma('foreign_keys = ON');

export const db = migrateDatabase(sqlite);

/**
 * Repair runs left 'running' by a crashed process (the concurrency guard is
 * in-memory, so a kill leaves the row stuck). **Server-boot only** — this must
 * NOT run at module load, because the backup/ingest CLIs also import this file
 * and would otherwise flip a live server's in-flight run to 'error'.
 */
export function sweepInterruptedRuns(): void {
  sqlite.exec(`UPDATE runs SET status = 'error', error = 'interrupted by restart', finished_at = datetime('now')
    WHERE status = 'running'`);
}

/** Rebuild the file only when at least this share of its pages is free. */
const VACUUM_MIN_FREE_RATIO = 0.25;

/**
 * Give the space freed by the retention sweeps back to the filesystem. VACUUM
 * rewrites the whole file and blocks the process meanwhile, so it runs only when
 * enough of the file is free pages. Returns whether it ran.
 */
export function vacuumIfFragmented(database = sqlite): boolean {
  const pages = database.pragma('page_count', { simple: true }) as number;
  const free = database.pragma('freelist_count', { simple: true }) as number;
  if (pages === 0 || free / pages < VACUUM_MIN_FREE_RATIO) return false;
  database.exec('VACUUM');
  return true;
}

export { sqlite };
