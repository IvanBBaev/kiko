process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import Database from 'better-sqlite3';

const { db, sweepInterruptedRuns, vacuumIfFragmented } = await import('./client.js');
const { runs } = await import('./schema.js');

describe('sweepInterruptedRuns', () => {
  it('flips orphaned running rows to error and leaves finished rows untouched', async () => {
    await db.delete(runs);
    await db.insert(runs).values([
      { startedAt: new Date().toISOString(), status: 'running' },
      { startedAt: new Date().toISOString(), status: 'ok' },
    ]);

    sweepInterruptedRuns();

    const rows = await db.select().from(runs);
    assert.deepEqual(rows.map((r) => r.status).sort(), ['error', 'ok']);
    const errored = rows.find((r) => r.status === 'error');
    assert.match(errored!.error ?? '', /interrupted by restart/);
    assert.ok(errored!.finishedAt, 'sets finished_at on the swept run');
  });
});

describe('vacuumIfFragmented', () => {
  it('shrinks the file only when enough of it is free', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kiko-vacuum-'));
    const file = join(dir, 'test.db');
    const database = new Database(file);
    try {
      database.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)');
      const insert = database.prepare('INSERT INTO t (body) VALUES (?)');
      for (let i = 0; i < 400; i++) insert.run('x'.repeat(4000));
      const full = statSync(file).size;
      assert.equal(vacuumIfFragmented(database), false, 'a full file is left alone');

      database.exec('DELETE FROM t WHERE id > 40');
      assert.equal(vacuumIfFragmented(database), true);
      assert.ok(statSync(file).size < full / 4, 'freed pages go back to the filesystem');
      assert.deepEqual(database.prepare('SELECT count(*) AS c FROM t').get(), { c: 40 });
    } finally {
      database.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
