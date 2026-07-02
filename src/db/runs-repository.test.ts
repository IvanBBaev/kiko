process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { db } = await import('./client.js');
const { runs } = await import('./schema.js');
const { RunsRepository } = await import('./runs-repository.js');

async function resetRuns() {
  await db.delete(runs);
}

describe('RunsRepository', () => {
  it('start records a running row, finish stamps the outcome, latest returns the newest', async () => {
    await resetRuns();
    const repo = new RunsRepository();
    const id = await repo.start();
    assert.ok(id > 0);

    await repo.finish(id, { status: 'ok', inputTokens: 10, outputTokens: 5 });
    const latest = await repo.latest();
    assert.equal(latest!.id, id);
    assert.equal(latest!.status, 'ok');
    assert.ok(latest!.finishedAt, 'finishedAt stamped on finish');
  });

  it('finish persists cache read/write tokens (round-trip via latest)', async () => {
    await resetRuns();
    const repo = new RunsRepository();
    const id = await repo.start();

    await repo.finish(id, {
      status: 'ok',
      inputTokens: 100,
      outputTokens: 40,
      cacheReadTokens: 700,
      cacheWriteTokens: 300,
    });

    const latest = await repo.latest();
    assert.equal(latest!.id, id);
    assert.equal(latest!.cacheReadTokens, 700, 'cache read tokens persisted on the run');
    assert.equal(latest!.cacheWriteTokens, 300, 'cache write tokens persisted on the run');
  });

  it('latest returns null when there are no runs', async () => {
    await resetRuns();
    assert.equal(await new RunsRepository().latest(), null);
  });

  describe('tokensUsedSince', () => {
    it('sums input + output tokens only for runs started at or after the cutoff', async () => {
      await resetRuns();
      const repo = new RunsRepository();
      // Seed rows with explicit startedAt so the window is deterministic.
      await db.insert(runs).values([
        { startedAt: '2026-06-01T00:00:00.000Z', status: 'ok', inputTokens: 1000, outputTokens: 200 }, // before
        { startedAt: '2026-06-10T00:00:00.000Z', status: 'ok', inputTokens: 300, outputTokens: 50 }, // in window
        { startedAt: '2026-06-11T00:00:00.000Z', status: 'partial', inputTokens: 400, outputTokens: 100 }, // in window
      ]);

      const total = await repo.tokensUsedSince('2026-06-05T00:00:00.000Z');
      assert.equal(total, 300 + 50 + 400 + 100, 'only the two runs on/after the cutoff are summed');
    });

    it('returns 0 when no runs fall in the window', async () => {
      await resetRuns();
      await db.insert(runs).values({
        startedAt: '2026-06-01T00:00:00.000Z',
        status: 'ok',
        inputTokens: 999,
        outputTokens: 999,
      });
      const total = await new RunsRepository().tokensUsedSince('2026-07-01T00:00:00.000Z');
      assert.equal(total, 0);
    });

    it('returns 0 on an empty table', async () => {
      await resetRuns();
      assert.equal(await new RunsRepository().tokensUsedSince('2026-01-01T00:00:00.000Z'), 0);
    });
  });
});
