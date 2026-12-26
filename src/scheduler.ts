import { Cron } from 'croner';
import { config } from './config.js';
import { eventsRepo, newsRepo, pipeline } from './container.js';
import { vacuumIfFragmented } from './db/client.js';

/**
 * What the scheduler needs from the outside world — injectable so tests can
 * drive scenarios (disabled, invalid cron, run outcomes) without mutating the
 * config/pipeline singletons. Production boot uses the defaults.
 */
export interface SchedulerDeps {
  schedule: { cron: string; scheduleEnabled: boolean; timezone: string | null };
  pipeline: { isRunning(): boolean; run(): Promise<{ runId: number; status: string }> };
}

/** What the news-retention cron needs — injectable for the same reason. */
export interface NewsRetentionDeps {
  retentionDays: number;
  timezone: string | null;
  news: { deleteOlderThan(cutoffIso: string): Promise<number> };
  /** Compacts the database file when worthwhile; returns whether it did. */
  vacuum: () => boolean;
  isPipelineRunning: () => boolean;
  now?: () => number;
}

/** What the events-retention cron needs — injectable for the same reason. */
export interface RetentionDeps {
  retentionDays: number;
  timezone: string | null;
  events: { deleteOlderThan(cutoffIso: string): Promise<number> };
  /** Injected so tests control "now" without touching the clock. */
  now?: () => number;
}

let job: Cron | null = null;
let retentionJob: Cron | null = null;
let newsRetentionJob: Cron | null = null;

/** Next scheduled pipeline fire time, for /health introspection. */
export function nextScheduledRun(): string | null {
  return job?.nextRun()?.toISOString() ?? null;
}

export function startScheduler(
  log: {
    info: (msg: string) => void;
    error: (obj: unknown, msg: string) => void;
  },
  deps: SchedulerDeps = { schedule: config.pipeline, pipeline },
): Cron | null {
  const { schedule, pipeline: proc } = deps;
  // Reset first so a disabled/failed (re)start never leaves a stale job behind
  // for nextScheduledRun() to report.
  job?.stop();
  job = null;

  if (!schedule.scheduleEnabled) {
    log.info('Pipeline scheduler disabled (PIPELINE_SCHEDULE_ENABLED=false)');
    return null;
  }

  // An invalid PIPELINE_CRON makes croner throw synchronously. Degrade to a
  // disabled scheduler instead of crashing boot — the HTTP server (health,
  // reading posts, /feed.xml) must still come up.
  try {
    job = new Cron(
      schedule.cron,
      { protect: true, ...(schedule.timezone ? { timezone: schedule.timezone } : {}) },
      async () => {
        if (proc.isRunning()) return;
        try {
          const result = await proc.run();
          log.info(`Scheduled pipeline run #${result.runId} finished: ${result.status}`);
        } catch (err) {
          log.error(err, 'Scheduled pipeline run failed');
        }
      },
    );
  } catch (err) {
    log.error(err, `Invalid PIPELINE_CRON "${schedule.cron}" — scheduler disabled, server still starting`);
    return null;
  }

  log.info(`Pipeline scheduled: "${schedule.cron}" (next: ${job.nextRun()?.toISOString() ?? 'n/a'})`);
  return job;
}

/** ISO cutoff `retentionDays` before `now` — rows older than this are swept. */
export function retentionCutoff(now: number, retentionDays: number): string {
  return new Date(now - retentionDays * 24 * 60 * 60 * 1000).toISOString();
}

/** Delete post_events older than the retention window; returns rows removed. */
export async function sweepEventsOnce(deps: RetentionDeps): Promise<number> {
  const now = (deps.now ?? Date.now)();
  return deps.events.deleteOlderThan(retentionCutoff(now, deps.retentionDays));
}

/**
 * Daily cron that prunes `post_events` past the retention window, bounding the
 * public write endpoint's growth. Separate from the pipeline job (independent
 * cadence, own singleton). Degrades to disabled — never throws at boot — for the
 * same reason the pipeline scheduler does: the HTTP server must still come up.
 * `retentionDays <= 0` disables the sweep entirely (keep everything).
 */
export function startEventsRetention(
  log: {
    info: (msg: string) => void;
    error: (obj: unknown, msg: string) => void;
  },
  deps: RetentionDeps = {
    retentionDays: config.events.retentionDays,
    timezone: config.pipeline.timezone,
    events: eventsRepo,
  },
): Cron | null {
  // Reset first so a disabled/failed (re)start never leaves a stale job behind.
  retentionJob?.stop();
  retentionJob = null;

  if (deps.retentionDays <= 0) {
    log.info('post_events retention disabled (EVENTS_RETENTION_DAYS=0)');
    return null;
  }

  // 03:30 daily — off-peak, and clear of the 07:00 pipeline default.
  try {
    retentionJob = new Cron(
      '30 3 * * *',
      { protect: true, ...(deps.timezone ? { timezone: deps.timezone } : {}) },
      async () => {
        try {
          const removed = await sweepEventsOnce(deps);
          if (removed > 0) log.info(`post_events retention: removed ${removed} rows older than ${deps.retentionDays}d`);
        } catch (err) {
          log.error(err, 'post_events retention sweep failed');
        }
      },
    );
  } catch (err) {
    log.error(err, 'Failed to schedule post_events retention — disabled, server still starting');
    return null;
  }

  log.info(
    `post_events retention scheduled (window ${deps.retentionDays}d, next: ${retentionJob.nextRun()?.toISOString() ?? 'n/a'})`,
  );
  return retentionJob;
}

/**
 * Daily cron that prunes `news_items` past the retention window, then compacts
 * the database file if the sweeps (this one and the events one, which runs
 * earlier) left enough free pages. Skips a night when a pipeline run is in
 * flight, because VACUUM blocks the process. Off unless NEWS_RETENTION_DAYS is
 * set. Never throws at boot, like the other jobs here.
 */
export function startNewsRetention(
  log: {
    info: (msg: string) => void;
    error: (obj: unknown, msg: string) => void;
  },
  deps: NewsRetentionDeps = {
    retentionDays: config.news.retentionDays,
    timezone: config.pipeline.timezone,
    news: newsRepo,
    vacuum: vacuumIfFragmented,
    isPipelineRunning: () => pipeline.isRunning(),
  },
): Cron | null {
  newsRetentionJob?.stop();
  newsRetentionJob = null;

  if (deps.retentionDays <= 0) {
    log.info('news_items retention disabled (NEWS_RETENTION_DAYS=0)');
    return null;
  }

  // 03:45 daily — after the 03:30 events sweep, so one VACUUM covers both.
  try {
    newsRetentionJob = new Cron(
      '45 3 * * *',
      { protect: true, ...(deps.timezone ? { timezone: deps.timezone } : {}) },
      async () => {
        if (deps.isPipelineRunning()) {
          log.info('news_items retention skipped — a pipeline run is in progress');
          return;
        }
        try {
          const cutoff = retentionCutoff((deps.now ?? Date.now)(), deps.retentionDays);
          const removed = await deps.news.deleteOlderThan(cutoff);
          if (removed > 0) log.info(`news_items retention: removed ${removed} rows older than ${deps.retentionDays}d`);
          if (deps.vacuum()) log.info('database compacted (VACUUM)');
        } catch (err) {
          log.error(err, 'news_items retention sweep failed');
        }
      },
    );
  } catch (err) {
    log.error(err, 'Failed to schedule news_items retention — disabled, server still starting');
    return null;
  }

  log.info(
    `news_items retention scheduled (window ${deps.retentionDays}d, next: ${newsRetentionJob.nextRun()?.toISOString() ?? 'n/a'})`,
  );
  return newsRetentionJob;
}
