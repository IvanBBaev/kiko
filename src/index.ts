import { config } from './config.js';
import { pipeline, runsRepo } from './container.js';
import { sqlite, sweepInterruptedRuns } from './db/client.js';
import { hasAnthropicCredentials } from './llm/client.js';
import { ogLanguageWarnings } from './og/language-coverage.js';
import { SatoriOgRenderer } from './og/satori-renderer.js';
import { runOgSmokeRender } from './og/smoke.js';
import { shouldCatchUp } from './pipeline/catch-up.js';
import { assertAuthConfig, buildApp } from './server/app.js';
import { startEventsRetention, startNewsRetention, startScheduler } from './scheduler.js';

// The bind host for the HTTP listener. Kept as a variable (not inlined into
// listen) so the fail-closed auth check below sees exactly what we bind to.
// HOST=127.0.0.1 binds loopback only — the supported token-less local mode.
const HOST = config.host;

// Fail closed BEFORE anything is scheduled or a socket is opened: a public bind
// without API_TOKEN would leave mutating endpoints unauthenticated.
assertAuthConfig({ host: HOST, token: config.apiToken });

const app = await buildApp();
// Boot-time OG smoke render: surfaces a native binary/libc mismatch as a nonfatal warning.
await runOgSmokeRender(new SatoriOgRenderer(), (message) => app.log.warn(message));
for (const message of ogLanguageWarnings(config.languages)) app.log.warn(message);

// Server boot: repair any run a crashed process left 'running'. Done here (not
// at db module load) so CLIs that share the database don't touch a live run.
sweepInterruptedRuns();

// Single-instance is a hard constraint, not a recommendation: the pipeline run
// lock is in-process (in-memory) and SQLite is single-writer, so a second
// replica has no shared lock and would corrupt/serialize writes. Surface it at
// boot so an accidental scale-out is visible in the logs. See docs/DEPLOY_RAILWAY.md.
app.log.info(
  'kiko must run as a SINGLE INSTANCE (single writer) — the run lock is in-process and SQLite is single-writer; do not scale horizontally. See docs/DEPLOY_RAILWAY.md',
);

const job = startScheduler(app.log);
const retentionJob = startEventsRetention(app.log);
const newsRetentionJob = startNewsRetention(app.log);

// Only the anthropic synthesis mode needs API credentials; `none` (ingest only)
// does not.
const synthesisNeedsCreds = config.pipeline.synthesisMode === 'anthropic';
if (config.pipeline.scheduleEnabled && synthesisNeedsCreds && !hasAnthropicCredentials()) {
  app.log.warn(
    'Scheduler is enabled but no ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN is set — scheduled runs will fail at synthesis',
  );
}

// Mutating endpoints (publish/unpublish, draft edit, regenerate, pipeline run)
// are unauthenticated unless API_TOKEN is set. A public bind without a token is
// already refused above (assertAuthConfig), so reaching here token-less means a
// local bind — still worth a warning for the operator running it.
if (!config.apiToken) {
  app.log.warn(
    'API_TOKEN is not set — publish/unpublish/edit/regenerate/pipeline endpoints are UNAUTHENTICATED. Set API_TOKEN before exposing kiko publicly.',
  );
}

// Catch-up: if the server was down (or crashed) when cron should have fired, run
// now instead of waiting up to a full day. Fire when the latest run is overdue
// OR errored — a recent crashed run (just swept above) still owes us a digest.
// Dedupe + the min-stories guard make a redundant catch-up cost zero tokens.
// `none` mode catches up without credentials (it only ingests); `anthropic`
// needs a key.
const canRunCatchUp =
  config.pipeline.synthesisMode === 'none' ||
  (config.pipeline.synthesisMode === 'anthropic' && hasAnthropicCredentials());
if (config.pipeline.scheduleEnabled && canRunCatchUp) {
  const latest = await runsRepo.latest();
  if (shouldCatchUp(latest, config.pipeline.catchUpHours, Date.now())) {
    app.log.info({ lastRunStatus: latest?.status ?? null }, 'starting catch-up pipeline run');
    void pipeline
      .trigger((err) => app.log.error({ err }, 'catch-up pipeline run failed'))
      .then((runId) => app.log.info({ runId }, 'catch-up pipeline run started'))
      .catch((err) => app.log.error({ err }, 'catch-up pipeline run could not start'));
  }
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info(`${signal} received — shutting down`);
  job?.stop();
  retentionJob?.stop();
  newsRetentionJob?.stop();
  await app.close();

  // Give an in-flight pipeline run a grace window to finish persisting
  // (LLM calls themselves can be abandoned, but DB writes should land).
  const deadline = Date.now() + 30_000;
  while (pipeline.isRunning() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  // Only checkpoint+close the DB if no run is mid-write — closing under an
  // in-flight write would fail that write. If still running past the deadline,
  // leave the DB open and let the process exit; the run is swept next boot.
  if (pipeline.isRunning()) {
    app.log.warn('Pipeline still running at shutdown deadline — leaving DB open, exiting (run swept next boot)');
  } else {
    sqlite.close(); // clean WAL checkpoint
  }
  process.exit(0);
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: config.port, host: HOST });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
