# kiko

<!-- badges:start -->

| [![node](https://img.shields.io/badge/node-%3E%3D20.12-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org) | [![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE) | [![last commit](https://img.shields.io/github/last-commit/IvanBBaev/kiko?style=flat-square&logo=git&logoColor=white&label=last%20commit)](https://github.com/IvanBBaev/kiko/commits/main) | [![built with TypeScript](https://img.shields.io/badge/built%20with-TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org) |
| :----------------------------------------------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------------------------------------------: |

<!-- badges:end -->

Backend service that collects AI news from curated sources, synthesizes the latest
developments with Claude into **site digest posts** and **LinkedIn-ready posts**, and
serves them over a REST API (the site consuming it is a separate, future project).

## Contents

- [Architecture](#architecture)
- [API](#api)
- [Running](#running)
- [Requirements](#requirements)
- [Token-spend design](#token-spend-design-why-its-built-this-way)
- [Documentation](#documentation)
- [Support](#support)
- [License](#license)

## Architecture

```
 RSS feeds ──▶ sources/ ──▶ pipeline/ ──▶ generators/ ──▶ SQLite ──▶ REST API ──▶ site / LinkedIn
 (DB registry) RssSource     ingest → dedupe →  site post              (drizzle)
   ~38 seed    cond. GET     cluster → Claude   linkedin post                ▲
   (grows)     concurrency   synthesis          (second Claude call)    cron (croner)
```

Full module map, mermaid flow and the plug-in contract:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Module structure (ports & adapters)

Everything pluggable sits behind an interface in [src/core/ports.ts](src/core/ports.ts);
concrete implementations are wired in exactly one place — [src/container.ts](src/container.ts).

| Module                         | Role                                                     | Plug-in point                                                          |
| ------------------------------ | -------------------------------------------------------- | ---------------------------------------------------------------------- |
| `core/`                        | Domain types, ports, pure logic (dedupe, clustering)     | —                                                                      |
| `sources/`                     | `NewsSource` impls (RSS) + curated seed list             | **DB `sources` registry** — `npm run sources:seed` / `import`          |
| `llm/`                         | Anthropic client + `DigestSynthesizer`                   | swap in container                                                      |
| `generators/`                  | `PostGenerator` per output channel (site, LinkedIn)      | **[generators/index.ts](src/generators/index.ts)** — add/remove a line |
| `db/`                          | Drizzle schema + repository classes                      | —                                                                      |
| `pipeline/`                    | `Pipeline` class — orchestration only, all deps injected | —                                                                      |
| `server/`, `cli/`, `scheduler` | Delivery mechanisms over the same container              | —                                                                      |

To add an output channel (e.g. X/Twitter): implement `PostGenerator` in
`src/generators/x.ts`, add it to the registry array — done. Generators run
independently; one failing marks the run `partial`, the rest still publish.

**Pipeline** (cron, default 07:00 daily; also triggerable via API):

1. **Ingest** — fetch the enabled sources from the registry with bounded
   concurrency (`FETCH_CONCURRENCY`), drop items older than `MAX_ITEM_AGE_DAYS`,
   strip HTML, trim summaries to `ITEM_SUMMARY_MAX_CHARS`. Each source's outcome
   updates its health; a feed that fails `SOURCE_DISABLE_THRESHOLD` times in a row
   is auto-disabled.
2. **Dedupe** — content hash over normalized title + canonical URL (tracking params
   stripped); unique URL constraint as second line of defense. Nothing already seen
   re-enters the pipeline.
3. **Cluster** — clustering runs over a candidate pool of `MAX_ITEMS_PER_DIGEST ×
CANDIDATE_POOL_MULTIPLIER` pending items; greedy Jaccard similarity (≥ 0.4) over
   title tokens groups the same story covered by multiple feeds into one entry
   ("also covered by: …"). The digest takes at most `MAX_ITEMS_PER_DIGEST` stories;
   the rest stay `new` and roll over to the next run.
4. **Synthesize** — one Claude call (structured output, adaptive thinking) produces the
   site digest post with inline `[n]` source citations. Grounding rules forbid facts
   not present in the inputs.
5. **LinkedIn** — a second, cheap Claude call derives the LinkedIn post **from the
   digest** (not from the raw items), with platform-specific formatting rules.
6. Items are marked `digested`; the run and per-post token usage are recorded.

If fewer than `MIN_ITEMS_PER_DIGEST` new stories exist, the run is skipped — no LLM
call, no tokens.

## API

| Method | Path                        | Description                                                               |
| ------ | --------------------------- | ------------------------------------------------------------------------- |
| GET    | `/health`                   | Liveness; anon gets `{status}`, 🔒 adds DB check + run/cron introspection |
| GET    | `/api/posts`                | List posts (`?kind&status&topic&limit&offset`), pagination                |
| GET    | `/api/posts/search`         | FTS5 full-text search (`?q=&limit=`)                                      |
| GET    | `/api/posts/:id`            | Single post (sources resolve `[n]` citations to URLs)                     |
| PATCH  | `/api/posts/:id`            | Edit a draft/post (title/summary/body/topics/hashtags) 🔒                 |
| GET    | `/og/posts/:id.png`         | Open Graph card image (1200×630 PNG) for link previews                    |
| POST   | `/api/posts/:id/publish`    | Mark a post as published 🔒 (fires `post.published` webhook)              |
| POST   | `/api/posts/:id/unpublish`  | Back to draft 🔒                                                          |
| POST   | `/api/posts/:id/regenerate` | New channel post from an existing digest (`?kind=linkedin`) 🔒            |
| POST   | `/api/posts/:id/events`     | Record an engagement event (`{type, source?}`) from the site              |
| GET    | `/feed.xml`                 | RSS feed of published site posts (`?topic=` filter)                       |
| GET    | `/api/news`                 | Raw news items (`?status=new\|digested`)                                  |
| POST   | `/api/pipeline/run`         | Trigger a pipeline run (202, background) 🔒                               |
| GET    | `/api/runs`                 | Last 20 pipeline runs (incl. token spend per run) 🔒                      |
| GET    | `/api/runs/:id`             | A single pipeline run by id — poll the trigger 202's `runId` here 🔒      |
| GET    | `/api/usage`                | Aggregate token spend across all posts 🔒                                 |
| GET    | `/api/analytics`            | Engagement funnel + CTR, top posts ranked by engagement 🔒                |

🔒 — when `API_TOKEN` is set, these require `Authorization: Bearer <token>`.
Posts are created as `draft`; the site should query `?status=published`.
Errors are uniformly `{ "error": string, "statusCode": number }`.
When `WEBHOOK_URL` is set, `run.error` / `run.partial` / `post.published`
events are POSTed there as JSON.

**Analytics feedback loop.** The consuming site reports engagement by POSTing
`{ type, source? }` (`type` ∈ `view`/`click`/`impression`/`share`) to
`/api/posts/:id/events` — public and unauthenticated (the frontend has no
token), accepted only for posts the caller can see, and storing **no PII** (just
type + optional channel + timestamp). This is the only unauthenticated write, so
it carries a tighter per-IP cap than the global limiter (`EVENTS_RATE_LIMIT_MAX`,
default 30/min), and a daily cron prunes rows past `EVENTS_RETENTION_DAYS`
(default 90) so the table stays bounded. `/api/analytics` (and `/api/runs`,
`/api/usage`) are operator endpoints — gated behind `API_TOKEN`; when it is unset
the process refuses to start on a public bind (see below). The analytics
aggregations (totals, by type, by source, top posts) cover **published posts
only** — a draft's title never leaks — and `/api/runs` strips the raw
`runs.error` column (driver/stack detail stays in the logs). The OG render route
(`/og/posts/:id.png`) is CPU-heavy, so it renders each unchanged post once
(`OG_CACHE_SIZE`), bounds concurrent renders (`OG_RENDER_CONCURRENCY`), and is
per-IP rate-limited (`OG_RATE_LIMIT_MAX`, default 60/min).

**News retention.** Set `NEWS_RETENTION_DAYS` to delete `news_items` older than
that many days in a nightly job, which also compacts the database file once a
quarter of it is free. It is off by default (`0`) and must exceed
`MAX_ITEM_AGE_DAYS`. Items without a date are kept, because a feed could bring
them back as new. Posts keep their own copy of the source links.

**Public-bind safety.** Binding kiko to a non-loopback host (the default
`0.0.0.0` in Docker) **without `API_TOKEN`** would leave the mutating and
operator endpoints open, so the process **fails closed and refuses to start**.
Bind to localhost for token-less local use, or set `API_TOKEN` before exposing
it.

**News sources.** Sources live in a data-driven `sources` table (not a code
array), so the set grows to hundreds/thousands and is managed at runtime without
a redeploy. Seed the curated ~38-feed starter set with `npm run sources:seed`,
then grow it with `npm run sources -- import <feeds.opml|list.txt>` (OPML export
from any feed reader, or a `Name | url` / bare-url list — the format is detected
from the file's content, not its extension). Source URLs are normalized on
insert (lowercased scheme/host; default ports, trailing slashes and fragments
dropped; query kept verbatim), so trivial spelling variants of the same feed
collapse to one registry row and seed/import re-runs stay idempotent on any
database created after this policy. For older databases, [normalize existing
feeds](#database-migrations) before re-seeding or importing. Ingestion fetches
the enabled sources with bounded concurrency and
**auto-disables** a feed after `SOURCE_DISABLE_THRESHOLD` consecutive failures,
so dead feeds drop out on their own. Auto-disable has no automatic recovery by
design: `npm run sources -- list` shows every disabled feed with its last error,
and `npm run sources -- enable <id|all>` re-enables one (or all, after a
transient mass outage) with a clean error counter. The seed favors signal over
count (research labs, reputable media, high-signal practitioners);
arXiv/aggregator firehoses are left out until relevance ranking lands.

**Synthesis mode** (`SYNTHESIS_MODE`, default `anthropic`). `none` runs ingest
only — the site gets raw merged items via `/api/news`, zero LLM, zero cost (the
run records as `skipped`, items stay `new`). `anthropic` synthesizes the digest
via the API (needs `ANTHROPIC_API_KEY`). Any other value is refused at boot.

**Topics.** The synthesizer tags each digest with 2–5 `topics` (steered toward a
canonical set: models, research, funding, policy, safety, tooling, open-source,
hardware, product, agents). Posts expose `topics`; filter the list and the RSS
feed with `?topic=`, and `/feed.xml` emits `<category>` tags.

**AI-content disclosure.** Posts carry machine-readable `aiGenerated: true` and a
configurable `aiDisclosure` string (`AI_DISCLOSURE`), and the RSS channel notes
it — so the consuming site can label AI content (EU AI Act / platform rules) as
it sees fit. It is metadata for the frontend, not stamped onto the OG image.

**Synthesis eval.** `npm run eval` runs the synthesizer over a fixed golden set
([src/eval/golden-set.ts](src/eval/golden-set.ts)) and scores citation validity,
source coverage, length and topics so prompt changes are falsifiable. It checks
that citations are well-formed and that stories aren't dropped — not that each
claim is semantically supported by its source (that needs an LLM judge). This is
the **manual real-Opus gate**: it makes live API calls, needs `ANTHROPIC_API_KEY`,
and is excluded from `npm run check`.

The scorer itself is guarded without a key by a **deterministic baseline**: a
mechanical, LLM-free synthesizer ([src/eval/mock-synthesizer.ts](src/eval/mock-synthesizer.ts))
is scored over the same golden set and its report checked into
[src/eval/baseline.json](src/eval/baseline.json).
[src/eval/baseline.test.ts](src/eval/baseline.test.ts) re-scores it and asserts
the report is byte-identical and reproducible, so `npm run check` catches any
drift in the scorer or golden set. A real-run quality baseline is captured
separately once the API has been exercised (M1 exit).

## Running

```bash
nvm use                # Node 22 (.nvmrc)
cp .env.example .env   # set ANTHROPIC_API_KEY
npm install
npm run sources:seed   # populate the source registry with the curated feeds
npm run dev            # server + scheduler
npm run ingest         # feeds → DB only, no LLM calls (zero tokens)
npm run pipeline       # full one-off pipeline run from the CLI
npm run eval           # golden-set synthesis eval (needs ANTHROPIC_API_KEY)
npm run test           # unit + integration tests (node:test, in-memory SQLite)
npm run test:coverage  # c8 coverage report with ratchet thresholds
npm run check          # full gate: build + typecheck + lint + format + coverage
npm run typecheck
npm run lint           # eslint (type-checked)
npm run format         # prettier --write
npm run db:backup      # online SQLite backup into data/backups/
npm run og:font        # regenerate the vendored OG-card font (needs fonttools)
```

OpenAPI spec: `GET /openapi.json` (generated from the route schemas).

### Database migrations

The server and database CLIs apply pending migrations when they open SQLite.
Before upgrading an existing deployment, back up the database with the previous
version and stop other writers. The first upgrade preserves existing rows, adds
missing legacy columns and rebuilds the full-text search index once. It leaves
feed URLs unchanged (ARCH-2).

Edit `src/db/schema.ts`, then run `npm run db:generate -- --name=change_name`.
Review the SQL and commit the entire `drizzle/` change, including the journal
and snapshots. Use `--custom` for features such as FTS5 triggers. Deploy
`drizzle/` alongside `dist/`. Keep applied migrations immutable.

For registries populated before URL normalization, run `npm run sources:normalize`
to preview the counts on the existing database in read-only mode. After checking
the counts and taking a backup, stop writers and run
`npm run sources:normalize -- --apply` once. In the runtime image, use
`node dist/cli/normalize-sources.js` with the same optional `--apply` flag.
Each collision keeps the lowest source ID with its name, enabled flag and
health history. The transaction removes newer duplicates and rewrites the
surviving URLs. Old validator keys remain untouched. A second preview should
show zero changes.

### Open Graph images

`GET /og/posts/:id.png` renders a 1200×630 card (title, summary, source count,
date) for social/link previews. It follows the same draft visibility as the
JSON post route — unpublished posts are `404` to the public. Rendering is
on-the-fly with [satori](https://github.com/vercel/satori) (layout + text → SVG
`<path>`, so output never depends on a system font) rasterized to PNG by
[`@resvg/resvg-js`](https://github.com/yisibl/resvg-js); both ship prebuilt
binaries for linux x64/arm64 and macOS, so the Docker image needs no fonts or
build tools (CI builds and Trivy-scans the image on linux/amd64). The card font
is a subset of [Inter](https://rsms.me/inter/) (OFL-1.1, see
[docs/licenses/Inter-OFL.txt](docs/licenses/Inter-OFL.txt)) vendored as base64
in `src/og/font-data.ts`; regenerate it with `npm run og:font` (needs `python3`
with `fonttools`). The subset covers **Latin, Greek and Cyrillic** — a post title
in another script (e.g. Arabic, Hebrew, CJK) or in Vietnamese renders with missing
glyphs, and the server logs a warning at startup when a `*_LANGUAGE` needs one. Widen
the subset ranges in `scripts/build-og-font.mjs` before setting a `*_LANGUAGE` to
such a language.

Each serialized post carries a relative `ogImageUrl`; the frontend builds the
absolute URL from its own origin and emits the meta tags:

```html
<meta property="og:image" content="{ORIGIN}/og/posts/{id}.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:type" content="image/png" />
<meta name="twitter:card" content="summary_large_image" />
```

### Docker

For a local deployment, set `API_TOKEN` in `.env` before starting the
container. The default container bind requires authentication. Set
`ANTHROPIC_API_KEY` for synthesis or use `SYNTHESIS_MODE=none` for ingestion only.

```bash
docker build -t kiko .
docker run -d -p 127.0.0.1:3000:3000 -v kiko-data:/app/data --env-file .env kiko
```

Run `npm run test:docker` with Docker Compose supporting `!reset` to test the
image without credentials. The test disables the pipeline scheduler, isolates the
container from the network and checks health, process privileges, migrations
and full-text search across container replacement. It removes its temporary
volume on exit and keeps the local `kiko-smoke:local` image for reuse.

The base image is pinned by its multi-arch manifest-list digest (reproducible
builds, bumped by Dependabot); CI builds the image on every push and Trivy-scans
it for HIGH/CRITICAL OS CVEs.

Configuration is environment-only — see [.env.example](.env.example) for every knob
(model, effort, cron, item limits, output language).

### Railway

Deploys from the `Dockerfile` with a persistent volume for the SQLite database
and **exactly one replica** ([railway.json](railway.json) pins the builder, the
`/health` check and `numReplicas: 1`). One replica is a hard constraint, not a
default: SQLite is single-writer and the pipeline run lock is in-process, so a
second instance shares neither — **never scale this service horizontally**. The
full walkthrough — volume mount, the `TRUST_PROXY` variable, and the one-time
source seed — is in [docs/DEPLOY_RAILWAY.md](docs/DEPLOY_RAILWAY.md).

## Requirements

- **Node.js ≥ 20.12** — development and CI run on Node 22 (`.nvmrc`).
- **macOS / Linux** — `better-sqlite3` ships prebuilt binaries for both;
  ⚠️ Windows is untested (use WSL or Docker).
- A persistent filesystem for the SQLite database (`DB_PATH`, default
  `./data/kiko.db`) — not compatible with ephemeral/serverless filesystems.
- `ANTHROPIC_API_KEY` for pipeline runs; the server, tests and `npm run ingest`
  work without it.

## Token-spend design (why it's built this way)

Measured levers, in order of impact for this workload:

1. **Don't call the LLM at all** — dedupe + "only new items" + `MIN_ITEMS_PER_DIGEST`
   guard mean a quiet news day costs zero tokens.
2. **Shrink the input** — summaries trimmed at ingest, URLs excluded from prompts,
   same-story clustering collapses multi-feed coverage (industry data: 20–40% prompt
   reduction). Input tokens dominate this workload's cost.
3. **Shrink the output** — structured outputs (zod schemas) instead of free-form prose;
   the LinkedIn post is derived from the ~1K-token digest, not the full item list.
4. **Observability** — per-post `input/output/cache` token counts in the DB,
   aggregated at `GET /api/usage`. You can't optimize what you don't measure.
5. **Effort knob** — `LLM_EFFORT` (low/medium/high/xhigh/max) controls thinking depth and
   token spend per call; `high` is the default, drop to `medium` if quality holds.
6. **Hard spend guards** — two pre-flight checks skip a run _before_ any API call:
   `LLM_MAX_INPUT_TOKENS` (default 30000) skips when the estimated synthesis input
   (measured locally, ~chars/4) would blow up on a pathological source day, and
   `LLM_DAILY_TOKEN_BUDGET` (default 200000) is a rolling-24h circuit breaker that
   skips once recent runs have already spent the budget — so a stuck cron or retry
   storm can't keep billing. Set either to 0 to disable. Each finished run also logs
   an approximate USD cost (`estimatedCostUsd`) for at-a-glance visibility.

Database choice (SQLite now, Postgres/Turso triggers defined) is analyzed in
[docs/db-analysis.md](docs/db-analysis.md).

Deliberately **not** used (yet), with reasoning — see
[docs/best-practices.md](docs/best-practices.md):

- **Prompt caching** — our system prompts are far below the 4096-token minimum
  cacheable prefix for `claude-opus-4-8`, and runs are ~24h apart (cache TTL is
  5 min–1 h). Becomes relevant only if full article bodies enter the context.
- **Batches API** — flat 50% discount and a perfect fit for a latency-insensitive
  pipeline; skipped for now because at 2 calls/day the absolute savings don't justify
  the polling complexity. First thing to add if call volume grows.
- **Model routing** — `ANTHROPIC_MODEL` is configurable; routing cheaper models to
  cheaper steps is a product decision, not a default.

## Documentation

The docs are also published as a browsable site at
<https://ivanbbaev.github.io/kiko/> (VitePress, built from `docs/` and deployed
on every push to `main`; preview locally with `npm run docs:dev`).

| Document                                             | Contents                                       |
| ---------------------------------------------------- | ---------------------------------------------- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)         | Module map, pipeline flow, plug-in contract    |
| [docs/PRODUCT_STATE.md](docs/PRODUCT_STATE.md)       | What works today, metrics snapshot, known gaps |
| [docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md)         | Code-audit findings underneath the green gate  |
| [docs/REMEDIATION_PLAN.md](docs/REMEDIATION_PLAN.md) | Milestone sequencing that closes those gaps    |
| [docs/DEPLOY_RAILWAY.md](docs/DEPLOY_RAILWAY.md)     | Step-by-step Railway deployment guide          |
| [docs/best-practices.md](docs/best-practices.md)     | Research behind the design decisions           |
| [docs/db-analysis.md](docs/db-analysis.md)           | Why SQLite, and when to move off it            |
| [CONTRIBUTING.md](CONTRIBUTING.md)                   | Dev setup, quality gates, conventions          |
| [CHANGELOG.md](CHANGELOG.md)                         | Notable changes (keep-a-changelog)             |
| [TODO.md](TODO.md) / [DONE.md](DONE.md)              | Active work / completed history                |

## Support

This project is built and maintained in my own time. If it saves you or your team
time, please consider supporting its continued development — sponsorship directly
funds new features, fixes and maintenance.

- **[GitHub Sponsors](https://github.com/sponsors/IvanBBaev)** — one-off or
  recurring, with no platform fee taken out (the preferred option).
- **[Ko-fi](https://ko-fi.com/ivanbbaev)** — quick one-off support; it also
  accepts **PayPal**, so it's the fallback for anyone without a GitHub account.
- **[Donate (Donatree)](https://donatr.ee/ivanbbaev/)** — a no-account donation
  page (card, PayPal and more) for a one-off tip.

[![Sponsor on GitHub](https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?style=flat-square&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/IvanBBaev)
[![Support on Ko-fi](https://img.shields.io/badge/Ko--fi-Support-ff5e5b?style=flat-square&logo=kofi&logoColor=white)](https://ko-fi.com/ivanbbaev)
[![Donate via Donatree](https://img.shields.io/badge/Donate-Donatree-22c55e?style=flat-square&logo=liberapay&logoColor=white)](https://donatr.ee/ivanbbaev/)

## License

[MIT](LICENSE)
