import Database from 'better-sqlite3';
import { config } from '../config.js';
import { normalizeSources } from '../db/normalize-sources.js';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--apply')) {
  console.error('Usage: npm run sources:normalize [-- --apply]');
  process.exitCode = 1;
} else {
  const apply = args[0] === '--apply';
  // Bypass the application client: a preview must never run schema migrations.
  const sqlite = new Database(config.dbPath, { readonly: !apply, fileMustExist: true });
  try {
    const { scanned, renamed, merged } = normalizeSources(sqlite, apply);
    console.log(`${apply ? 'Applied' : 'Preview'}: sources=${scanned}, URL changes=${renamed}, duplicates=${merged}`);
  } finally {
    sqlite.close();
  }
}
