import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import Database from 'better-sqlite3';
import { migrateDatabase } from './migrate.js';

it('adopts populated pre-journal tables, restores old columns and indexes existing posts once', () => {
  const sqlite = new Database(':memory:');
  try {
    sqlite.exec(readFileSync(new URL('../../drizzle/0000_baseline.sql', import.meta.url), 'utf8'));
    sqlite.exec(`
      ALTER TABLE posts DROP COLUMN sources;
      ALTER TABLE posts DROP COLUMN topics;
      ALTER TABLE posts DROP COLUMN prompt_version;
      ALTER TABLE runs DROP COLUMN input_tokens;
      ALTER TABLE runs DROP COLUMN output_tokens;
      ALTER TABLE runs DROP COLUMN cache_read_tokens;
      ALTER TABLE runs DROP COLUMN cache_write_tokens;
      INSERT INTO runs (started_at) VALUES ('2026-01-01');
      INSERT INTO posts (kind, body, item_ids, model, created_at)
        VALUES ('site', 'unindexed', '[]', 'test', '2026-01-01');
    `);

    migrateDatabase(sqlite);
    assert.deepEqual(sqlite.prepare('SELECT sources, topics, prompt_version FROM posts').get(), {
      sources: null,
      topics: null,
      prompt_version: null,
    });
    assert.deepEqual(
      sqlite.prepare('SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens FROM runs').get(),
      {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
      },
    );
    const matches = (word: string) =>
      sqlite.prepare('SELECT rowid FROM posts_fts WHERE posts_fts MATCH ?').pluck().all(word);
    assert.deepEqual(matches('unindexed'), [1]);
    const journal = () => sqlite.prepare('SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at').all();
    const before = journal();
    assert.ok(before.length >= 2);
    const totalChanges = () => sqlite.prepare('SELECT total_changes()').pluck().get();
    const changes = totalChanges();
    migrateDatabase(sqlite);
    assert.deepEqual(journal(), before);
    assert.equal(totalChanges(), changes);

    sqlite.exec("UPDATE posts SET body = 'revised' WHERE id = 1");
    assert.deepEqual(matches('unindexed'), []);
    assert.deepEqual(matches('revised'), [1]);
    sqlite.exec('DELETE FROM posts WHERE id = 1');
    assert.deepEqual(matches('revised'), []);
  } finally {
    sqlite.close();
  }
});

it('rolls back the migration batch on an incompatible legacy table', () => {
  const sqlite = new Database(':memory:');
  try {
    sqlite.exec('CREATE TABLE news_items (id INTEGER PRIMARY KEY); INSERT INTO news_items VALUES (42)');
    assert.throws(() => migrateDatabase(sqlite), /news_items_url_unique/);
    assert.deepEqual(sqlite.prepare('SELECT id FROM news_items').pluck().all(), [42]);
    assert.deepEqual(sqlite.prepare('SELECT * FROM __drizzle_migrations').all(), []);
    assert.equal(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name='feed_validators'").get(), undefined);
  } finally {
    sqlite.close();
  }
});
