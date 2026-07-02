# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[SemVer](https://semver.org/). No release has been cut yet — everything lives
under Unreleased until 0.1.0 is tagged.

## [Unreleased]

### Added

- Ingestion pipeline: parallel RSS fetch with conditional GET (ETag /
  If-Modified-Since), content-hash dedupe, same-story clustering (Jaccard).
- Claude synthesis of a cited site digest post (structured outputs, adaptive
  thinking, grounding rules) and a LinkedIn-formatted post derived from it.
- Ports & adapters architecture: pluggable `NewsSource` / `DigestSynthesizer` /
  `PostGenerator` registries, repository layer, DI'd `Pipeline`.
- REST API: posts (list/search/detail/publish/unpublish/regenerate), news items,
  pipeline trigger, runs, usage, deep health, own RSS feed, OpenAPI spec.
- Hardening: helmet, rate limit, CORS, optional bearer auth (timing-safe),
  JSON schema validation, unified error shape.
- Reliability: stale-run sweep, graceful shutdown with run drain, LLM
  timeout/retries, boot catch-up run, webhook notifications.
- Observability: shared pino logger, per-post and per-run token accounting,
  prompt versioning, deterministic citation check.
- Ops: Dockerfile + compose, online SQLite backup CLI, CI matrix
  (ubuntu + macos) with unified check gate, Dependabot (grouped, monthly).
- Data-driven news-source registry: `sources` table + CLI (seed,
  content-sniffed OPML / line-list import, list, enable `<id|all>`), per-source
  health tracking with auto-disable, URL-normalized feed identity.
- `SYNTHESIS_MODE` (`none` | `local` | `anthropic`): `none` serves raw
  ingested items with zero LLM spend; `local` reserved.
- Engagement telemetry: public `POST /api/posts/:id/events` +
  `GET /api/analytics` aggregation.
- OG card rendering: `GET /og/posts/:id.png` (satori + resvg).
- Topics tagging with `?topic=` filters and RSS categories.
- Golden-set synthesis eval (`npm run eval`): scorer + fixtures so prompt
  changes are falsifiable.
- Scheduler hardening: injectable seam for tests, invalid-cron degradation
  (boot survives), next scheduled run exposed in `/health`.
- Railway deployment: `railway.json` (Dockerfile builder, healthcheck, single
  replica) + step-by-step guide in `docs/DEPLOY_RAILWAY.md`.
- VitePress documentation site on GitHub Pages, built from `docs/`.
- Per-feed `MAX_ITEMS_PER_FETCH` cap and per-run cache-token accounting
  (`cache_read_tokens` / `cache_write_tokens` columns on `runs`).
- Upper bounds on `int()` env knobs — `FETCH_CONCURRENCY` and
  `LLM_MAX_OUTPUT_TOKENS` reject fat-fingered values at boot.

### Changed

- Ingest scales past the SQLite bound-variable limit: hash lookups and bulk
  inserts/updates are chunked (~500 rows per statement) and sources are fetched
  in bounded batches, so a large registry no longer crashes or balloons memory.
- Schema-drift guard now compares full per-column attributes (type, nullability,
  default presence) and declared indexes, not just column names.
- Coverage gate measures honestly (`c8 --all`): never-imported files now count.

### Security

- Auth fails closed — the server refuses to boot on a public (non-loopback) bind
  without `API_TOKEN` (previously a silent no-op).
- Container runs unprivileged: a root entrypoint fixes volume ownership then
  drops to `node` via `gosu` (replaces the `RAILWAY_RUN_UID=0` workaround).
- SSRF guard on every fetched or imported feed URL — loopback, private,
  link-local and cloud-metadata addresses are blocked and every redirect hop is
  re-validated.
- Read endpoints (`/api/runs`, `/api/usage`, `/api/analytics`) now require auth,
  `runs.error` is redacted, and the public events write plus OG render are
  rate-limited, cached, and retention-swept.
