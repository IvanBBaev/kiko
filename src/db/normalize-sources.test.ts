import assert from 'node:assert/strict';
import { it } from 'node:test';
import Database from 'better-sqlite3';
import { migrateDatabase } from './migrate.js';
import { normalizeSources } from './normalize-sources.js';

function registry() {
  const sqlite = new Database(':memory:');
  migrateDatabase(sqlite);
  sqlite.exec(`
    INSERT INTO sources (name, url, enabled, error_count, created_at) VALUES
      ('Oldest', 'HTTPS://FEED.EXAMPLE:443/news/#top', 0, 7, '2026-01-01'),
      ('Canonical', 'https://feed.example/news', 1, 0, '2026-01-02'),
      ('Variant', 'https://feed.example/news//', 1, 0, '2026-01-03'),
      ('Other', 'https://feed.example/news/?a=2&b=1', 1, 0, '2026-01-04'),
      ('Distinct', 'https://feed.example/news?b=1&a=2', 1, 0, '2026-01-05');
    INSERT INTO feed_validators (feed_url, etag, updated_at)
      VALUES ('https://feed.example/news//', 'v1', '2026-01-03');
  `);
  return sqlite;
}

it('previews without writes and keeps the oldest row even when a newer row owns the target URL', () => {
  const sqlite = registry();
  try {
    const summary = { scanned: 5, renamed: 2, merged: 2 };
    sqlite.pragma('query_only = ON');
    assert.deepEqual(normalizeSources(sqlite), summary);
    sqlite.pragma('query_only = OFF');
    assert.deepEqual(normalizeSources(sqlite, true), summary);
    assert.deepEqual(sqlite.prepare('SELECT id, name, url, enabled, error_count FROM sources ORDER BY id').all(), [
      { id: 1, name: 'Oldest', url: 'https://feed.example/news', enabled: 0, error_count: 7 },
      { id: 4, name: 'Other', url: 'https://feed.example/news?a=2&b=1', enabled: 1, error_count: 0 },
      { id: 5, name: 'Distinct', url: 'https://feed.example/news?b=1&a=2', enabled: 1, error_count: 0 },
    ]);
    assert.deepEqual(sqlite.prepare('SELECT feed_url, etag FROM feed_validators').all(), [
      { feed_url: 'https://feed.example/news//', etag: 'v1' },
    ]);
    assert.deepEqual(normalizeSources(sqlite, true), { scanned: 3, renamed: 0, merged: 0 });
  } finally {
    sqlite.close();
  }
});

it('rolls back duplicate removal and previous renames if a later update fails', () => {
  const sqlite = registry();
  try {
    const rows = () => sqlite.prepare('SELECT * FROM sources ORDER BY id').all();
    const before = rows();
    sqlite.exec(`CREATE TRIGGER reject_update BEFORE UPDATE OF url ON sources
      WHEN OLD.id = 4 BEGIN SELECT RAISE(ABORT, 'rejected'); END;`);
    assert.throws(() => normalizeSources(sqlite, true), /rejected/);
    assert.deepEqual(rows(), before);
  } finally {
    sqlite.close();
  }
});
