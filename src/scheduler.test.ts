// The default SchedulerDeps pull in container.js → the real DB client.
process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Cron } from 'croner';
import type { PipelineResult } from './pipeline/pipeline.js';

const { startScheduler, nextScheduledRun, startEventsRetention, startNewsRetention, retentionCutoff, sweepEventsOnce } =
  await import('./scheduler.js');
type SchedulerDeps = NonNullable<Parameters<typeof startScheduler>[1]>;
type NewsRetentionDeps = NonNullable<Parameters<typeof startNewsRetention>[1]>;
type RetentionDeps = NonNullable<Parameters<typeof startEventsRetention>[1]>;

const okResult: PipelineResult = { runId: 42, status: 'ok', itemsFetched: 0, itemsNew: 0, postsCreated: 0 };

/** Injected deps per scenario — no config/pipeline singleton mutation needed. */
function makeDeps(over: {
  cron?: string;
  enabled?: boolean;
  timezone?: string | null;
  isRunning?: () => boolean;
  run?: () => Promise<PipelineResult>;
}): SchedulerDeps {
  return {
    schedule: {
      // Jan 1 — far enough out not to fire mid-test.
      cron: over.cron ?? '0 0 1 1 *',
      scheduleEnabled: over.enabled ?? true,
      timezone: over.timezone ?? null,
    },
    pipeline: {
      isRunning: over.isRunning ?? (() => false),
      run: over.run ?? (async () => okResult),
    },
  };
}

function makeLog() {
  const infos: string[] = [];
  const errors: { obj: unknown; msg: string }[] = [];
  return {
    info: (msg: string) => infos.push(msg),
    error: (obj: unknown, msg: string) => errors.push({ obj, msg }),
    infos,
    errors,
  };
}

let job: Cron | null = null;
let retentionJob: Cron | null = null;
afterEach(() => {
  job?.stop();
  job = null;
  retentionJob?.stop();
  retentionJob = null;
});

/** In-memory events store that records the cutoff it was swept with. */
function makeEventsStore(rows: Array<{ createdAt: string }>) {
  return {
    rows,
    async deleteOlderThan(cutoffIso: string): Promise<number> {
      const before = this.rows.length;
      this.rows = this.rows.filter((r) => r.createdAt >= cutoffIso);
      return before - this.rows.length;
    },
  };
}

function makeRetentionDeps(over: Partial<RetentionDeps> = {}): RetentionDeps {
  return {
    retentionDays: over.retentionDays ?? 90,
    timezone: over.timezone ?? null,
    events: over.events ?? makeEventsStore([]),
    now: over.now,
  };
}

describe('startScheduler', () => {
  it('degrades to a disabled scheduler on an invalid cron instead of throwing', () => {
    const log = makeLog();
    job = startScheduler(log, makeDeps({ cron: '99 not a valid cron' }));
    assert.equal(job, null, 'returns null rather than crashing the server boot');
    assert.equal(nextScheduledRun(), null);
    assert.ok(
      log.errors.some((e) => e.msg.includes('Invalid PIPELINE_CRON')),
      'logs the invalid-cron error',
    );
  });

  it('does nothing when scheduling is disabled', () => {
    const log = makeLog();
    job = startScheduler(log, makeDeps({ enabled: false }));
    assert.equal(job, null);
    assert.ok(log.infos.some((m) => m.includes('scheduler disabled')));
  });

  it('schedules the pipeline on a valid cron and reports the next run', () => {
    const log = makeLog();
    job = startScheduler(log, makeDeps({ timezone: 'UTC' }));
    assert.ok(job, 'returns the scheduled job');
    assert.match(nextScheduledRun() ?? '', /^\d{4}-\d{2}-\d{2}T/, 'exposes the next run as ISO');
    assert.ok(log.infos.some((m) => m.includes('Pipeline scheduled')));
  });

  it('clears a previously scheduled job when a restart disables or breaks the schedule', () => {
    job = startScheduler(makeLog(), makeDeps({}));
    assert.ok(nextScheduledRun(), 'first start schedules a job');
    job = startScheduler(makeLog(), makeDeps({ enabled: false }));
    assert.equal(nextScheduledRun(), null, 'stale job is not reported after a disabled restart');
  });

  it('runs the pipeline when the schedule fires and no run is in progress', async () => {
    let ran = 0;
    const log = makeLog();
    job = startScheduler(
      log,
      makeDeps({
        run: async () => {
          ran += 1;
          return okResult;
        },
      }),
    );
    await job!.trigger();
    assert.equal(ran, 1, 'invoked the pipeline once');
    assert.ok(log.infos.some((m) => m.includes('#42') && m.includes('ok')));
  });

  it('skips the run when a pipeline run is already in progress', async () => {
    let ran = 0;
    job = startScheduler(
      makeLog(),
      makeDeps({
        isRunning: () => true,
        run: async () => {
          ran += 1;
          return okResult;
        },
      }),
    );
    await job!.trigger();
    assert.equal(ran, 0, 'did not start an overlapping run');
  });

  it('logs an error when a scheduled run fails, without throwing', async () => {
    const log = makeLog();
    job = startScheduler(
      log,
      makeDeps({
        run: async () => {
          throw new Error('boom');
        },
      }),
    );
    await job!.trigger();
    assert.ok(log.errors.some((e) => e.msg.includes('Scheduled pipeline run failed')));
  });
});

describe('retentionCutoff', () => {
  it('is exactly retentionDays before now, as an ISO string', () => {
    const now = Date.parse('2026-06-30T00:00:00.000Z');
    assert.equal(retentionCutoff(now, 90), '2026-04-01T00:00:00.000Z');
    assert.equal(retentionCutoff(now, 0), '2026-06-30T00:00:00.000Z', 'a zero window cuts off at now');
  });
});

describe('sweepEventsOnce', () => {
  it('deletes only events older than the window and keeps newer ones', async () => {
    const store = makeEventsStore([
      { createdAt: '2026-01-01T00:00:00.000Z' }, // ~180d old → removed
      { createdAt: '2026-05-01T00:00:00.000Z' }, // ~60d old → kept
      { createdAt: '2026-06-29T00:00:00.000Z' }, // 1d old → kept
    ]);
    const removed = await sweepEventsOnce(
      makeRetentionDeps({ retentionDays: 90, events: store, now: () => Date.parse('2026-06-30T00:00:00.000Z') }),
    );
    assert.equal(removed, 1, 'only the row past the 90d window is swept');
    assert.deepEqual(
      store.rows.map((r) => r.createdAt),
      ['2026-05-01T00:00:00.000Z', '2026-06-29T00:00:00.000Z'],
      'rows inside the window survive',
    );
  });
});

describe('startEventsRetention', () => {
  it('disables the sweep when the window is <= 0 and schedules nothing', () => {
    const log = makeLog();
    retentionJob = startEventsRetention(log, makeRetentionDeps({ retentionDays: 0 }));
    assert.equal(retentionJob, null);
    assert.ok(log.infos.some((m) => m.includes('retention disabled')));
  });

  it('schedules a daily sweep for a positive window', () => {
    const log = makeLog();
    retentionJob = startEventsRetention(log, makeRetentionDeps({ retentionDays: 30, timezone: 'UTC' }));
    assert.ok(retentionJob, 'returns the scheduled retention job');
    assert.match(retentionJob.nextRun()?.toISOString() ?? '', /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(log.infos.some((m) => m.includes('retention scheduled')));
  });

  it('sweeps and logs when the cron fires', async () => {
    const log = makeLog();
    const store = makeEventsStore([{ createdAt: '2020-01-01T00:00:00.000Z' }]);
    retentionJob = startEventsRetention(log, makeRetentionDeps({ retentionDays: 30, events: store }));
    await retentionJob!.trigger();
    assert.equal(store.rows.length, 0, 'the ancient row is swept');
    assert.ok(log.infos.some((m) => m.includes('retention: removed')));
  });

  it('logs an error when a sweep throws, without crashing', async () => {
    const log = makeLog();
    retentionJob = startEventsRetention(
      log,
      makeRetentionDeps({
        retentionDays: 30,
        events: {
          async deleteOlderThan(): Promise<number> {
            throw new Error('db down');
          },
        },
      }),
    );
    await retentionJob!.trigger();
    assert.ok(log.errors.some((e) => e.msg.includes('retention sweep failed')));
  });
});

describe('startNewsRetention', () => {
  function makeNewsDeps(over: Partial<NewsRetentionDeps> = {}) {
    const calls: string[] = [];
    const deps: NewsRetentionDeps = {
      retentionDays: 180,
      timezone: 'UTC',
      news: {
        async deleteOlderThan(cutoffIso: string): Promise<number> {
          calls.push(`delete ${cutoffIso}`);
          return 3;
        },
      },
      vacuum: () => {
        calls.push('vacuum');
        return true;
      },
      isPipelineRunning: () => false,
      now: () => Date.parse('2026-06-30T00:00:00.000Z'),
      ...over,
    };
    return { calls, deps };
  }

  it('schedules nothing when the window is 0', () => {
    const log = makeLog();
    retentionJob = startNewsRetention(log, makeNewsDeps({ retentionDays: 0 }).deps);
    assert.equal(retentionJob, null);
    assert.ok(log.infos.some((m) => m.includes('retention disabled')));
  });

  it('deletes past the window first, then compacts', async () => {
    const log = makeLog();
    const { calls, deps } = makeNewsDeps({ retentionDays: 90 });
    retentionJob = startNewsRetention(log, deps);
    await retentionJob!.trigger();
    assert.deepEqual(calls, ['delete 2026-04-01T00:00:00.000Z', 'vacuum']);
    assert.ok(log.infos.some((m) => m.includes('removed 3 rows older than 90d')));
    assert.ok(log.infos.some((m) => m.includes('compacted')));
  });

  it('touches nothing while a pipeline run is in progress', async () => {
    const { calls, deps } = makeNewsDeps({ isPipelineRunning: () => true });
    retentionJob = startNewsRetention(makeLog(), deps);
    await retentionJob!.trigger();
    assert.deepEqual(calls, []);
  });

  it('logs a failed sweep without crashing', async () => {
    const log = makeLog();
    const { deps } = makeNewsDeps({
      vacuum: () => {
        throw new Error('disk full');
      },
    });
    retentionJob = startNewsRetention(log, deps);
    await retentionJob!.trigger();
    assert.ok(log.errors.some((e) => e.msg.includes('retention sweep failed')));
  });

  it('degrades to disabled on an invalid timezone instead of throwing', () => {
    const log = makeLog();
    retentionJob = startNewsRetention(log, makeNewsDeps({ timezone: 'Not/AZone' }).deps);
    assert.equal(retentionJob, null);
    assert.ok(log.errors.some((e) => e.msg.includes('Failed to schedule news_items retention')));
  });
});
