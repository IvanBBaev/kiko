import type Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle/', import.meta.url));

// Only pre-journal databases can lack these historical additions. Keep this
// bridge frozen. New schema changes belong in generated migrations.
function upgradeLegacyTables(sqlite: Database.Database): void {
  if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'").get()) return;
  const extend = (table: string, names: string[], definition: string) => {
    const columns = sqlite.pragma(`table_info(${table})`) as { name: string }[];
    if (columns.length === 0) return;
    for (const name of names) {
      if (!columns.some((column) => column.name === name)) {
        sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
      }
    }
  };
  extend(
    'runs',
    ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens'],
    'INTEGER NOT NULL DEFAULT 0',
  );
  extend('posts', ['sources', 'prompt_version', 'topics'], 'TEXT');
}

export function migrateDatabase(sqlite: Database.Database) {
  sqlite.transaction(upgradeLegacyTables).immediate(sqlite);
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return db;
}
