# Architecture

kiko is a single Node.js service built as ports & adapters: every replaceable
capability sits behind an interface in [src/core/ports.ts](../src/core/ports.ts),
and concrete implementations are wired in exactly one place —
[src/container.ts](../src/container.ts).

## Pipeline flow

```mermaid
flowchart LR
    subgraph sources ["sources registry (DB-backed)"]
        RSS1[RssSource xN feeds]
    end
    subgraph pipeline [Pipeline]
        ING[ingest: fetch + dedupe] --> CLU[cluster same-story]
        CLU --> SYN[DigestSynthesizer: Claude]
        SYN --> GEN[PostGenerator registry]
    end
    subgraph generators [Output channels]
        SITE[SitePostGenerator]
        LI[LinkedInPostGenerator: Claude]
    end
    RSS1 --> ING
    GEN --> SITE
    GEN --> LI
    SITE --> DB[(SQLite)]
    LI --> DB
    DB --> API[Fastify REST API]
    API --> CONSUMER[site / manual LinkedIn publishing]
    CRON[croner schedule] --> pipeline
```

Sources are resolved from the `sources` table at run time; each fetch outcome
is reported back to the registry for health tracking and auto-disable (see
[Source registry health](#source-registry-health)).

Run semantics: the synthesis call is the expensive artifact. After the first
post is persisted, items are marked `digested` — a later generator failure
yields a `partial` run instead of paying for synthesis twice. Generators run
independently; one failing doesn't stop the rest.

`SYNTHESIS_MODE=none` stops the run after ingest (status `skipped`, no LLM
call — items stay `new` and are served raw via `/api/news`); `anthropic` (the
default) runs the live synthesis. Before synthesis, the pipeline selects a candidate
pool of `CANDIDATE_POOL_MULTIPLIER × MAX_ITEMS_PER_DIGEST` pending items,
clusters them and caps the digest at `MAX_ITEMS_PER_DIGEST` stories; runs with
fewer than `MIN_ITEMS_PER_DIGEST` stories are skipped, and stories cut by the
cap stay `new` and roll over to the next run. Operational events (`run.error`,
`run.partial`, `post.published`) go out via a fire-and-forget webhook
([src/notify.ts](../src/notify.ts)) — a no-op unless `WEBHOOK_URL` is set; a
dead webhook is logged, never thrown.

## Modules

| Module         | Role                                                                                        | Depends on          |
| -------------- | ------------------------------------------------------------------------------------------- | ------------------- |
| `core/`        | Domain types, ports, pure logic (dedupe, clustering, citations, URL normalization)          | nothing             |
| `sources/`     | `NewsSource` implementations (RSS with conditional GET)                                     | core                |
| `llm/`         | Anthropic client factory + `ClaudeSynthesizer`                                              | core                |
| `generators/`  | One `PostGenerator` per output channel                                                      | core, llm           |
| `og/`          | `OgImageRenderer` — Satori + resvg OG-card PNGs served at `/og/posts/:id.png`               | core                |
| `eval/`        | Golden-set synthesis scorer + fixtures (`npm run eval`)                                     | core, db types      |
| `db/`          | Drizzle schema, bootstrap DDL + mini-migrations, repositories                               | core                |
| `pipeline/`    | `Pipeline` class — orchestration only, all deps injected                                    | core (+ repo types) |
| `server/`      | Fastify app: routes, schemas, auth, OpenAPI                                                 | container           |
| `cli/`         | One-off entry points: run-pipeline, ingest, sources (seed/import/list/enable), eval, backup | container           |
| `container.ts` | Composition root — the only file that knows concrete classes                                | everything          |

## Module contract: adding / removing capabilities

**Add a news feed** — no code: the source set is data-driven. Feeds live in
the `sources` table and are resolved at run time, so imports and
enable/disable take effect on the next run without a redeploy.
`npm run sources:seed` loads the curated set from
[src/sources/index.ts](../src/sources/index.ts); `npm run sources -- import <file>`
accepts an OPML export or a `Name | url` line list — the format is
content-sniffed, never judged by the file extension.

**Add a source kind** (non-RSS) — implement `NewsSource` (`name` +
`fetch(options)`) and map the new kind to it where registry rows become
instances, in [src/container.ts](../src/container.ts). A throwing `fetch()`
skips the source for that run; it never kills the pipeline.

**Add an output channel** (X, newsletter, …) — implement `PostGenerator`
(`kind` + `generate(synthesis, clusters)`), register in
[src/generators/index.ts](../src/generators/index.ts). The pipeline persists
whatever the generator returns and attributes its token usage per post.

**Swap the synthesizer** — implement `DigestSynthesizer` and wire it in the
container (e.g. a different model or a non-LLM summarizer for tests).

## Source registry health

Every fetch outcome is reported back to the registry: a success clears the
failure state; a failure bumps a consecutive-error counter, and the source is
auto-disabled once it reaches `SOURCE_DISABLE_THRESHOLD` (default 10) — a
permanently dead feed stops wasting a fetch slot without manual intervention.
Auto-disable has no automatic recovery by design: `npm run sources -- list`
shows what was taken out (with each source's last error), and
`npm run sources -- enable <id|all>` is the manual path back — for a fixed
feed, or a transient outage that tripped many sources at once. An empty
enabled set is logged as a warning at ingest so it is never mistaken for a
quiet news day.

Source identity is the normalized URL ([src/core/url.ts](../src/core/url.ts)):
scheme and host lowercased, default ports and the fragment dropped, trailing
slashes stripped from non-root paths, query kept verbatim — so trivial
spelling variants of the same feed collapse to one row under the
`sources.url` unique constraint on seed/import. Normalization applies to new
writes only: rows created before the policy keep their verbatim spelling, so
re-seeding a pre-existing database can duplicate feeds until the one-time
migration lands (tracked in [../TODO.md](../TODO.md), ARCH-2).

## Scheduling & boot

[src/scheduler.ts](../src/scheduler.ts) wraps croner behind an injectable
`SchedulerDeps` seam (schedule config + a minimal pipeline handle), so tests
can drive disabled/invalid-cron/run-outcome scenarios without touching the
singletons; production boot uses the defaults. An invalid `PIPELINE_CRON`
degrades to a disabled scheduler with a logged error instead of crashing
boot — the HTTP server (health, reading posts) must still come up.
`nextScheduledRun()` exposes the next fire time via `/health`. Overlapping
runs are double-guarded: croner's `protect` plus the pipeline's own running
flag. At server boot, runs left `running` by a crashed process are swept to
`error` ([src/db/client.ts](../src/db/client.ts) `sweepInterruptedRuns` —
server boot only, so CLIs sharing the database never touch a live run), and a
catch-up run fires when the latest run is overdue or errored
(`CATCH_UP_HOURS`).

## Data model

Six tables (SQLite, WAL): `news_items` (deduped raw items),
`posts` (generated posts incl. `sources` citation map and `prompt_version`),
`runs` (pipeline run log with token totals), `feed_validators`
(conditional-GET state), `sources` (the news-source registry incl. per-source
health and auto-disable state, URL-normalized unique), and `post_events`
(per-post engagement events reported by the consuming site, cascade-deleted
with the post). `posts_fts` is an FTS5 index maintained by triggers.
Schema evolution: `CREATE TABLE IF NOT EXISTS` bootstrap + idempotent
`ensureColumn` mini-migrations in [src/db/client.ts](../src/db/client.ts).

## Database choice

SQLite now; the analysis and the triggers for moving to Postgres or Turso are
documented in [db-analysis.md](db-analysis.md).
