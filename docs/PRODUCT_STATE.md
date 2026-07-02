# Product state

Snapshot date: **2026-07-02**.

## What works today

- **Ingestion** (verified against live feeds): enabled sources from a
  **data-driven registry** (`sources` table, ~38 curated seed feeds, grows via
  `sources import` — content-sniffed OPML or plain `Name | url` line list) are
  fetched with bounded concurrency and conditional GET; registry URLs are
  normalized on write, so seeds and re-imports dedupe across trivial spelling
  variants; dedupe holds end-to-end (second run on the same day ingests 0 new
  items); same-story clustering merges multi-outlet coverage; per-source health
  auto-disables a feed after repeated failures, with `sources enable <id|all>`
  as the manual recovery path.
- **Synthesis + LinkedIn generation** (verified with mocked client only —
  see gaps): structured outputs, grounding rules, citation map per post,
  prompt versioning, token accounting per post and per run. `SYNTHESIS_MODE`
  selects `none` (ingest only, zero LLM), `anthropic` (live), or `local`
  (reserved, fails fast).
- **REST API**: full surface (posts list/search/detail, publish workflow,
  regenerate, runs, usage, analytics, deep health, own RSS feed, OG card
  images, OpenAPI spec) behind helmet + rate limit + optional timing-safe
  bearer auth; JSON schema validation on all inputs.
- **Scheduling & reliability**: daily cron with timezone support, boot
  catch-up run, stale-run sweep, graceful shutdown with run drain, webhook
  notifications on failures and publishes; an invalid `PIPELINE_CRON` degrades
  to a disabled scheduler instead of crashing boot, and `/health` reports the
  next scheduled fire time.
- **Quality tooling**: golden-set synthesis eval (`npm run eval`) scores
  citation validity, source coverage, length and topics so prompt changes are
  falsifiable (the live LLM call still needs the API key).
- **Ops**: Dockerfile + compose; CI builds and Trivy-scans the image on every
  push, online SQLite backup CLI, CI on ubuntu + macos, Dependabot grouped
  monthly; Railway deployment wired — `railway.json` pins the Dockerfile
  builder, the `/health` healthcheck and a single replica (SQLite is
  single-writer), full walkthrough in [DEPLOY_RAILWAY.md](DEPLOY_RAILWAY.md).

## Metrics snapshot (2026-07-02)

| Metric                   | Value                                                  |
| ------------------------ | ------------------------------------------------------ |
| Tests                    | 188 passing / 0 failing (node:test)                    |
| Coverage                 | 97.25% statements/lines, 88.22% branches, 97.84% funcs |
| Coverage gates (ratchet) | ≥85% stmts/lines, ≥80% branches, ≥88% functions        |
| Lint                     | 0 errors, 0 warnings (type-checked ESLint)             |
| Unified gate             | `npm run check` green on Node 22                       |

Coverage is measured over files imported by tests (c8 without `--all`);
entry-point glue (`src/cli/sources.ts`, `src/index.ts`) is not counted — see
gap 7 and the [gap analysis](GAP_ANALYSIS.md) (T1).

## Known gaps

1. **No live LLM run yet** — the synthesis path is covered by unit tests with
   a mocked client, but has never executed against the real Anthropic API
   (needs `ANTHROPIC_API_KEY` in `.env`, then `npm run pipeline`). This is the
   main milestone; the P0 items from the [gap analysis](GAP_ANALYSIS.md) gate
   this first paid run.
2. **Docker image not run end-to-end locally** — CI builds and Trivy-scans the
   image on every push, so the build is covered; only the local
   `docker compose up --build` runtime smoke is outstanding (needs a running
   Docker daemon).
3. **No external uptime monitoring** on `/health` — Railway's deploy
   healthcheck gates rollouts on it, but nothing watches the endpoint
   continuously in production.
4. **Schema defined twice** — drizzle `schema.ts` plus the bootstrap DDL in
   `client.ts`; a schema-drift test guards against divergence, but the real fix
   is drizzle-kit migrations (tracked in the backlog).
5. **URL normalization applies to new writes only** — registry URLs are
   canonicalized in `add()`, but rows created before the policy keep their
   verbatim spelling, so re-running the seed/import on a pre-existing database
   can duplicate feeds (e.g. a stored trailing-slash URL no longer conflicts
   with its normalized form). Safe on fresh databases; do not re-seed an
   existing production DB until the one-time normalization migration lands
   (alongside drizzle-kit migrations, gap 4).
6. **No per-feed ingest bound** — ingest accumulates all fetched items in
   memory with no per-feed cap, so a single broken or hostile feed from an
   imported OPML can inflate the run unboundedly. Matters at the
   many-hundreds-of-sources target, not at the ~38-feed seed.
7. **Coverage blind spot for CLI entry points** — the gate runs c8 without
   `--all`, so files no test imports (`src/cli/sources.ts`, `src/index.ts`)
   are invisible to both the coverage figure and the ratchet; a regression
   there keeps the gate green.

Active work and backlog: [TODO.md](../TODO.md). Completed history: [DONE.md](../DONE.md).
