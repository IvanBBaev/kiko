# Product state

Snapshot date: **2026-12-27**.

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
  selects `none` (ingest only, zero LLM) or `anthropic` (live).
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

## Metrics snapshot (2026-12-27)

| Metric                   | Value                                                  |
| ------------------------ | ------------------------------------------------------ |
| Tests                    | 364 passing / 0 failing (node:test)                    |
| Coverage                 | 97.14% statements/lines, 90.62% branches, 99.03% funcs |
| Coverage gates (ratchet) | ≥91% stmts/lines, ≥87% branches, ≥96% functions        |
| Lint                     | 0 errors, 0 warnings (type-checked ESLint)             |
| Unified gate             | `npm run check` green on Node 22                       |

Coverage is measured over every source file (`c8 --all`), so an untested file
counts against the figure; only operational entry scripts (`src/cli/**`,
`src/index.ts`) and type-only declarations (`src/core/ports.ts`) are excluded
from the denominator.

## Known gaps

1. **No live LLM run yet** — the synthesis path is covered by unit tests with
   a mocked client, but has never executed against the real Anthropic API
   (needs `ANTHROPIC_API_KEY` in `.env`, then `npm run pipeline`). This is the
   main milestone; the P0 items from the [gap analysis](GAP_ANALYSIS.md) gate
   this first paid run.
2. **No external uptime monitoring** on `/health` — Railway's deploy
   healthcheck gates rollouts on it, but nothing watches the endpoint
   continuously in production.

## Database and deployment checks

Drizzle Kit generates versioned SQLite migrations. Before re-seeding an older
registry, preview legacy URL changes with `npm run sources:normalize` and
resolve any collisions. See the [README](../README.md) for the apply step.
The Docker Compose smoke test passed on Linux arm64 (see [DONE.md](../DONE.md)).

Active work and backlog: [TODO.md](../TODO.md). Completed history: [DONE.md](../DONE.md).
