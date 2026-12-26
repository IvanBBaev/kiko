# DONE

Completed work, newest first. Active items live in [TODO.md](TODO.md).

## 2026-12-26 — Open Graph language check

- [x] **`*_LANGUAGE` checked against OG font coverage** (`7a96078`) — the server
      warns at startup when a configured language is not a language code or needs
      letters outside the vendored font subset (including Vietnamese). No fallback
      font was added, so those cards still show missing glyphs.

## 2026-12-26 — News item retention

- [x] **`news_items` retention + periodic VACUUM** (`7dc4e99`) — opt-in
      `NEWS_RETENTION_DAYS`: a nightly job deletes old dated items and compacts the
      database file when a quarter of it is free. Undated items stay, so a feed
      cannot bring one back as new. The `post_events` half was already done (S3).

## 2026-12-25 — Open Graph startup check

- [x] **Boot-time OG smoke render** (`093f7ac`) — the server renders one synthetic
      card before scheduling jobs. If rendering fails, it logs a warning about
      native dependencies and continues startup.

## 2026-12-25 — Conditional GET for Open Graph images

- [x] **OG image cache and ETag/304** (`a99f09c`) — public PNG responses now
      include a strong ETag computed from the bytes returned by the existing
      render cache. Matching requests receive an empty 304. Visibility checks
      run first and trusted previews do not participate in revalidation.

## 2026-12-20 — SQLite upgrades and container checks

- [x] **Docker Compose smoke** (`7dc9428`) — `npm run test:docker` passed on
      Linux arm64. Verified HTTP health, a non-root server process, migrations
      and a searchable post after container replacement on a temporary volume.
- [x] **ARCH-2** (`7236b49`) — `npm run sources:normalize` previews legacy
      registry changes. Explicit application merges duplicate URLs in a single
      transaction and retains the oldest source and its health history.
- [x] **R3b** (`fa2b288`) — Drizzle Kit generates versioned SQLite migrations.
      The baseline adopts existing tables and rebuilds full-text search once.

## 2026-07-03 — Gap-analysis M4: robust & measured (uncommitted)

The fourth gap-analysis milestone ([docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md),
[docs/REMEDIATION_PLAN.md](docs/REMEDIATION_PLAN.md)): the seven findings that make
the synthesis path robust under real failures and the codebase honestly measured —
the network ingest path and the CLI/eval cores are now unit-tested, and the scorer
is guarded key-free. All implemented with tests; `npm run check` exit 0, 322/322
tests, coverage 97.05/90.39/98.95/97.05 (all above the T1 floors). **Not
committed** — session scoped to M4.

- [x] **L6 — retry a false-positive refusal** — a `refusal` stop no longer fails the
      whole digest on the first hit. Both the site and LinkedIn generators retry the
      synthesis once; a single spurious refusal is absorbed (no wasted run), while a
      genuine second refusal still throws. Covered in `synthesizer.test.ts`.
- [x] **L5 — stream synthesis via `.finalMessage()`** — the synthesizer streams the
      response and reads the assembled result through `.finalMessage()` (shared
      `llm/stream-parse.ts`), so a long adaptive-thinking response can't hit a socket
      timeout that discards an already-billed digest. The mocked SDK boundary
      (`messages.stream`) is asserted in `synthesizer.test.ts`.
- [x] **A5 — guard `JSON.parse` in `regenerate()`** — the three unchecked
      `JSON.parse` calls over the `sources` / `itemIds` / `topics` columns now route
      through a shape-checked `parseJsonArray<T>(text, fallback)` helper (`core/json.ts`,
      tested in `json.test.ts`). A legacy/malformed column degrades to the fallback
      instead of throwing a `SyntaxError` mid-regenerate.
- [x] **T2 — test the RSS network ingest path** — `rss-source.test.ts` drives
      `RssSource.fetch` against a stubbed `fetch`: conditional-GET header emission, a 304
      returning no items while retaining the ETag/Last-Modified, a 5xx path, and the
      `MAX_ITEM_AGE_DAYS` date cutoff — the whole previously-0%-covered ingest boundary.
- [x] **T3 — cover the CLI entrypoints and eval runner** — extracted importable cores
      (`cli/sources-core.ts`, `cli/format.ts`, `eval/run-eval.ts`) with the entrypoints
      reduced to thin arg/IO shells, then unit-tested each (`sources-core.test.ts`,
      `format.test.ts`, `run-eval.test.ts`). The synthesizer↔SDK boundary was already
      covered by `synthesizer.test.ts` (mocked `messages.stream`/`.finalMessage()`).
- [x] **L7 — deterministic eval baseline** — the eval harness is no longer orphaned. A
      mechanical, LLM-free `eval/mock-synthesizer.ts` is scored over the golden set and
      its report checked in (`eval/baseline.json`); `baseline.test.ts` re-scores it and
      asserts the report is byte-identical and reproducible, so `npm run check` catches
      any scorer/golden-set drift without an API key. `npm run eval` stays the manual
      real-Opus gate (documented in the README).
- [x] **L8 — clear the long tail** — LinkedIn over 3000 chars flips the post to
      `needs_review` (body preserved) instead of only warning; the dead
      `SYNTHESIS_MODE=local` scaffolding is removed (`none` | `anthropic` only); the
      scorer/schema/prompt word range is unified (gate 500–1100, target 600–900);
      `LLM_EFFORT` accepts the full `low`…`max` range (`xhigh` was rejected at boot); the
      duplicated slug logic is a shared `nextFreeSlug` helper (`posts-repository.ts`); and
      the detached `pipeline.trigger()` hands its reserved `runId` to the 202 caller so it
      can poll `/api/runs/:id` while synthesis runs detached.

## 2026-07-02 — Gap-analysis M3: safe to scale (uncommitted)

The third gap-analysis milestone ([docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md),
[docs/REMEDIATION_PLAN.md](docs/REMEDIATION_PLAN.md)): the five findings that let
the source registry grow past a few hundred feeds without crashing, OOMing, or
silently drifting. All implemented with tests; `npm run check` exit 0, 264/264
tests, coverage 93/88.67/97.14/93 (all above the T1 floors). **Not committed** —
session scoped to M3.

- [x] **A1 — chunk the SQLite variable-limited queries** — new pure
      `core/chunk.ts` (`chunk(items, size)`, throws on `size < 1`). `news-repository.ts`
      no longer passes every candidate content-hash to a single `inArray(...)` (which
      throws `too many SQL variables` past ~1000 feeds): the existing-hash lookup and
      the `insertNew` inserts are chunked at 500, unioning the results under one shared
      `fetchedAt`. `posts-repository.ts`'s bulk status UPDATE is chunked the same way
      inside its synchronous transaction. Underpins A2's batching.
- [x] **A2 — batch ingest so peak memory is O(batch)** — `pipeline.ingest()` now
      iterates sources in `chunk(handles, INGEST_SOURCE_BATCH)` (50) groups, building a
      fresh per-group buffer and flushing it through `insertNew` before the next group,
      so memory no longer scales with (all sources × all items). Added a per-feed
      `MAX_ITEMS_PER_FETCH` cap (config default 300, 0 = unbounded) threaded through
      `FetchOptions` → `container` → `pipeline`; `RssSource.fetch` breaks out of the
      item loop at the cap and warns, so one broken/hostile feed can't dominate a batch.
      Documented in `.env.example`.
- [x] **A6 — give `int()` upper bounds** — `int(name, value, fallback, min, max?)`
      gained an optional `max`: a present value above it fails fast at boot (a fat-finger
      guard against a resource storm), while an unset/empty value still returns the
      trusted `fallback` un-range-checked. Applied to `FETCH_CONCURRENCY` (≤ 64) and
      `LLM_MAX_OUTPUT_TOKENS` (≤ 64000). Four new `config.test.ts` cases cover
      above-max / at-max / below-max / unset-over-ceiling.
- [x] **A3 — catch schema drift for real (and fix the live `runs` bug)** — the drift
      test (`schema-drift.test.ts`) went from a column-name-only set comparison to a full
      per-column check using drizzle's `getTableConfig` vs `PRAGMA table_info`: name,
      type (case-insensitive), nullability, and default-presence — the last two skipping
      the INTEGER-PRIMARY-KEY column, whose rowid-alias reports `notnull=0` /
      `dflt_value=null` even though drizzle models it as not-null-with-default. It also
      compares the declared index set (`PRAGMA index_list`, excluding `sqlite_autoindex_*`).
      Live bug fixed: `runs` now carries `cache_read_tokens`/`cache_write_tokens` (schema + bootstrap DDL + an `ensureColumn` mini-migration), and `pipeline.run()` records
      per-run cache spend on both the success and error paths. The circuit breaker still
      deliberately sums only input+output (the non-discounted spend); a new
      `runs-repository.test.ts` covers the cache round-trip. The single-source fix
      (drizzle-kit) stays open as R3b, now mitigated by the stronger guard.
- [x] **A4 — multi-replica: documented as unsupported** — kiko assumes one process
      (in-memory run lock + 409 + stale-run sweep; SQLite is single-writer), so two
      replicas would double-run and double-bill. Chose the documentation path over an
      in-DB lock: a boot-time log line in `index.ts` states the single-instance
      constraint, the README Railway section and `docs/DEPLOY_RAILWAY.md` spell out
      "never scale horizontally", and `railway.json` pins `numReplicas: 1`. Corrected a
      stale README reference to the `RAILWAY_RUN_UID=0` workaround (removed in M2/S1).
      An actual DB lock (to make horizontal scaling safe) is deferred to the backlog.

## 2026-07-02 — Gap-analysis M2: safe to expose publicly (uncommitted)

The second gap-analysis milestone ([docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md),
[docs/REMEDIATION_PLAN.md](docs/REMEDIATION_PLAN.md)): the five findings that gate
putting the API behind a public URL. All implemented with tests; `npm run check`
exit 0, 252/252 tests, coverage 92.8/88.62/97.1/92.8 (all above the T1 floors).
**Not committed** — session scoped to M2.

- [x] **S1 — don't run as root on Railway** — replaced the `RAILWAY_RUN_UID=0`
      workaround (which ran the whole container as root and negated `USER node`)
      with a root entrypoint that drops privileges. New `docker-entrypoint.sh`
      `chown`s `/app/data` then `exec gosu node "$@"`; the `Dockerfile` installs
      `gosu`, drops the `USER node` line (the container starts as root purely to fix
      the root-owned mounted volume, then hands off to `node`), and sets
      `ENTRYPOINT ["docker-entrypoint.sh"]`. `docs/DEPLOY_RAILWAY.md` updated: removed
      the `RAILWAY_RUN_UID` row, made `API_TOKEN` "required on a public bind", and
      rewrote the volume-ownership note.
- [x] **S2 — auth mandatory on a public bind** — new pure, exported
      `assertAuthConfig({host, token})` / `isPublicBind(host)` in `server/app.ts`;
      `index.ts` calls it before `buildApp`/`listen`, so the process **refuses to
      boot** when bound to a non-loopback host without `API_TOKEN` (fail-closed —
      no more silent no-op auth on a public URL). Added a `HOST` config knob
      (default `0.0.0.0`; `index.ts` now binds `config.host`) so the error's
      "bind to localhost" escape hatch is reachable — `HOST=127.0.0.1` runs
      token-less locally. Documented in `.env.example`.
- [x] **S5 — stop leaking operational internals** — `/api/runs`, `/api/usage`,
      `/api/analytics` now `preHandler: requireAuth` (were anonymous); `runs.error`
      (raw driver/internal detail) redacted via a `serializeRun` that omits the
      field; `/health` returns only `{status}` to anonymous callers and the full
      shape to authed ones.
- [x] **S3 — bound the public write and the expensive render** — (a) a daily
      `30 3 * * *` retention cron (`startEventsRetention` + `sweepEventsOnce` +
      `eventsRepo.deleteOlderThan`) prunes `post_events` older than
      `EVENTS_RETENTION_DAYS` (default 90; `0` disables); (b) a per-IP/min rate limit
      on the public events write (`EVENTS_RATE_LIMIT_MAX`, default 30); (c) a
      render-once OG cache — `CachingOgRenderer` wraps the renderer with an
      insertion-ordered `LruCache` (`OG_CACHE_SIZE`, default 256) keyed by post id +
      content version, a `Semaphore` (`OG_RENDER_CONCURRENCY`, default 4) bounding
      concurrent satori/resvg renders, and a per-route rate limit (`OG_RATE_LIMIT_MAX`,
      default 60).
- [x] **S4 — block SSRF on imported/fetched feed URLs** — centralized the guard in
      `core/url.ts`: pure `isBlockedAddress(ip)` (loopback / unspecified / RFC1918 /
      link-local incl. the `169.254.169.254` metadata IP / IPv6 ULA + link-local +
      IPv4-mapped), async `assertPublicUrl(raw, {lookup})` (rejects non-`http(s)`
      schemes before any lookup, resolves via DNS and rejects if **any** resolved
      address is blocked), and `safeFetch(url, init, {fetch, lookup, maxRedirects})`
      which follows redirects manually (`redirect: 'manual'`) and re-validates every
      hop. `rss-source.ts` now fetches through `safeFetch` (304 / etag / timeout
      behavior preserved); OPML import runs each feed URL through a new async
      `filterPublicFeeds` (wired into `cli/sources.ts`) so a blocked URL is never
      persisted. All tests use stubbed lookup/fetch — no real network.

## 2026-07-02 — Gap-analysis M1: make it safe to spend the API key (uncommitted)

The first milestone of the gap-analysis remediation ([docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md),
[docs/REMEDIATION_PLAN.md](docs/REMEDIATION_PLAN.md)): the four P0 findings that
gate the first real `npm run pipeline` against the Anthropic API. All four are
implemented with tests; `npm run check` exit 0, 203/203 tests, honest coverage
91.62/88.22/96.55/91.62. **Not committed** — this session was scoped to M1 only.

- [x] **T1 — honest coverage gate** — `test:coverage` ran c8 without `--all`, so
      never-imported files were invisible and true line coverage was ~83%, not 97%.
      Moved all c8 config to a new `.c8rc.json` (`all: true`, `src: ["src"]`, text +
      lcov reporters, `check-coverage`) with an explicit exclude list (c8 defaults +
      `src/cli/**`, `src/index.ts`, `src/core/ports.ts`) and re-baselined thresholds
      to the now-honest numbers (statements 91 / lines 91 / branches 87 / functions
      96). `package.json` `test:coverage` simplified to `c8 node --test`. Also
      resolves QA-3. The previously-hidden 0% files (`src/eval/golden-set.ts`,
      `src/sources/index.ts`) are now visible in the report.
- [x] **L2 — enforce citation validity** — `pipeline.ts` only `log.warn`ed on
      out-of-range citations and committed the digest anyway. Now, when
      `findInvalidCitations` returns any refs, the digest is committed as
      `needs_review` (new `PostStatus`) instead of the schema default `draft`, so it
      stays out of public (published-only) reads until an operator checks it; the run
      itself still finishes `ok`. Threaded an optional `status` through
      `PostsRepository.commitDigest` → `rowValues` (only set when overridden, so the
      default keeps applying), and added `needs_review` to the trusted-only status
      query enum in `routes.ts`. Public reads are unchanged (hardcoded `published`).
- [x] **L3 — input-token bound + daily spend cap** — two spend guards before the
      expensive synthesis call, both skipping the run (recorded `skipped`, warn
      logged) and both disabled by `0`: (1) `LLM_MAX_INPUT_TOKENS` (default 30 000)
      vs a local `estimateSynthesisInputTokens` (~chars/4, over-counts on purpose,
      no `count_tokens` round-trip); (2) `LLM_DAILY_TOKEN_BUDGET` (default 200 000)
      as a rolling-24h circuit breaker via a new `RunsRepository.tokensUsedSince(iso)`
      (`coalesce(sum(input+output), 0)` over `startedAt >= iso`). Wired both knobs
      through `config.ts` → `container.ts` → `PipelineOptions`. Added a logged-only
      per-run USD cost estimate (`estimateRunCostUsd`, Opus list prices; no DB
      column, no billing authority). Documented both knobs in `.env.example` and the
      README token-spend section (lever 6).
- [x] **L4 — prompt-injection neutralization** — feed titles/summaries/source names
      were interpolated raw into the `<news_items>` block. Added an exported
      `sanitizeUntrusted(text)` that (a) strips C0 control chars (keeping `\t \n \r`)
      and (b) defuses the delimiter by swapping the angle brackets of any
      `<news_items>`/`</news_items>` for full-width lookalikes, applied to every
      untrusted field in `formatClustersForPrompt`. Added a Security clause to the
      (now exported) `SYNTHESIS_SYSTEM_PROMPT` declaring the block UNTRUSTED DATA,
      never instructions.

## 2026-07-01 — QA review (full-review cycle 1, QA findings)

Test-integrity pass over the changeset and its suites. Four findings: three
fixed here (tests added), QA-3 deferred to TODO (coverage-gate blind spot on
never-imported files — needs a `--all`-vs-CLI-harness policy decision). No
product code changed in this step.

- [x] **QA-1 — `parseFeedInput` had zero tests** — the content-sniffing entry
      point (added by ARCH-3) was uncovered (`src/sources/opml.ts:72-73`); a
      regressed regex would silently route body-only OPML fragments to the
      line-list parser and import nothing. Added tests: full OPML document with
      XML declaration, body-only `<outline>` fragment, plain-text fallback.
- [x] **QA-2 — empty-registry warn branch untested** — the new "unconfigured ≠
      quiet news day" warning (`src/pipeline/pipeline.ts:83-85`) could be
      dropped with the gate green. Added an ingest test with an empty source
      registry asserting the `no enabled sources` warning fires and the run
      returns 0/0.
- [x] **QA-4 — multi-trailing-slash collapse unlocked** — `normalizeUrl` strips
      ALL trailing slashes (`/\/+$/`), but the test only pinned the single-slash
      case; a `slice(0, -1)` rewrite would pass. Added the `feed//` assertion.

## 2026-07-01 — Dev review (full-review cycle 1, DEV findings)

Implementation-level pass over the same uncommitted changeset (post-architect
fixes). Two defects, both fixed here; nothing deferred. Rejected as non-defects
after checking the concrete scenarios: `Number(target)` accepting hex/exponent
ids (harmless), `reEnable` on an already-enabled source (matches the documented
contract), a DB error inside ingest's `onSourceResult` (the run cannot succeed
anyway), single-quote `data-xmlUrl` regex false-positive (not seen in the wild).

- [x] **DEV-1 — stale "2x" comment on the candidate pool** —
      `src/pipeline/pipeline.ts` said "Select 2x the digest cap" while the code
      multiplies by the configurable `candidatePoolMultiplier` (default 4, added
      2026-06-15). Comment reworded to match the code.
- [x] **DEV-2 — `normalizeUrl` kept the URL fragment** — the doc comment claimed
      a fragment "can be semantically significant to a feed endpoint", but a
      fragment is never sent over HTTP, so `…/feed#latest` and `…/feed` are the
      same feed yet produced two registry rows (double fetch, inflated counts).
      Now drops the hash (`u.hash = ''`), comment corrected, test added.

## 2026-07-01 — Architect review (full-review cycle 1, ARCH findings)

Deep architecture pass over the uncommitted working-tree changes (URL
normalization, source re-enable CLI, OPML hardening, scheduler tests, Railway
deploy). Five findings: three fixed here, two deferred to TODO (ARCH-2 data
migration, ARCH-5 ingest cap policy). Gate green: 183 tests (+1), coverage
thresholds held.

- [x] **ARCH-1 — duplicate `UsageTotals` type** — `src/llm/client.ts` declared
      its own copy of the domain's `UsageTotals` (canonical in
      `src/core/types.ts`); structurally identical today, drift-prone tomorrow.
      The adapter now imports the domain type instead of redefining it.
- [x] **ARCH-3 — format-sniffing policy lived in the CLI, not with the parsers** —
      `src/cli/sources.ts` decided OPML-vs-line-list itself, so any future import
      surface (HTTP upload, admin UI) would re-implement the detection. Extracted
      `parseFeedInput()` into `src/sources/opml.ts` next to the two parsers; the
      CLI now calls the single entry point.
- [x] **ARCH-4 — scheduler hard-wired to config/pipeline singletons** — tests had
      to monkey-patch the singletons with `as unknown as` casts and env-var hacks.
      Added an additive `SchedulerDeps` injection seam (production boot uses the
      defaults, so `src/index.ts` is untouched), plus a stale-job reset so a
      disabled/failed restart never leaves an old job visible to
      `nextScheduledRun()`. `src/scheduler.test.ts` rewritten to plain dependency
      injection; new restart-clears-job test.

## 2026-06-15 — SYNTHESIS_MODE skeleton (none implemented)

From the handoff spec (Section 3.1): a three-state synthesis mode, but only the
zero-risk piece now. `SYNTHESIS_MODE` (`none|local|anthropic`, validated by the
strict `oneOf()`); `none` stops the pipeline after `ingest()` (reused, not
duplicated) — raw items served via `/api/news`, zero LLM, run recorded `skipped`,
items stay `new`. `anthropic` unchanged. `local` (Ollama) is reserved but fails
fast as not-implemented — deliberately deferred so two unproven paths aren't built
at once. Boot credential warning + catch-up are now mode-aware (`none` needs no
key). Gate green: 150 tests. (The real blocker — first live `anthropic` run —
still waits on the API key.)

## 2026-06-15 — Data-driven source registry (scale ingestion to many feeds)

Re-architected ingestion from a hard-coded feed array to a data-driven registry,
so the source set can grow to hundreds/thousands and be managed at runtime. Built
as the "hybrid" path: scalable machinery now, seeded with a curated quality set;
grows via import. Gate green throughout (135 → 148 tests, coverage 95.4/84.9/94.0).

- [x] **`sources` table + `SourcesRepository`** — registry with per-source health
      (`error_count`, last ok/error) and **auto-disable** after N consecutive
      failures; covered by the schema-drift test. Idempotent `add` (dedupes by URL).
- [x] **Data-driven, concurrency-limited ingest** — the pipeline resolves enabled
      sources at run time (not a static array) and fetches them through a bounded
      `pool()` (`FETCH_CONCURRENCY`, default 24) instead of firing all at once, so
      hundreds/thousands of feeds don't drown the event loop. Each outcome updates
      source health.
- [x] **Curated seed + import CLI** — `npm run sources:seed` loads ~38 verified
      feeds (research labs, reputable media, high-signal practitioners — all
      checked live); `npm run sources -- import <opml|list>` grows it (OPML or
      `Name | url` list, regex-parsed, deduped). arXiv/aggregator firehoses left
      out of the seed until relevance ranking lands.
- [x] **Wider candidate pool** (`CANDIDATE_POOL_MULTIPLIER`, default 4) so the
      cluster/LLM editorial pick sees more of the day across many sources.

Deferred (now tracked in TODO as the real cost of going wide): relevance ranking
(mandatory beyond a few hundred sources), retention cron, and the Twitter/X
generator. 1500 sources is reachable via `import` + these follow-ups.

## 2026-06-14 — NOW-tier product epic (from the BA feature-gap analysis)

Implemented the unblocked, highest-leverage gaps a business-analyst pass surfaced,
in five gated batches (each `npm run check` green); 117 → 135 tests.

- [x] **Topic taxonomy** (`bfaf689`): synthesizer tags each digest with 2–5
      canonical topics; `posts.topics` column; `?topic` filter on `/api/posts`
      and `/feed.xml` (+ `<category>` tags). The shared primitive under per-topic
      feeds, topic analytics, related posts and SEO.
- [x] **AI-content disclosure** (`be912b7`, adjusted): `aiGenerated` +
      configurable `aiDisclosure` on the API and the RSS channel — machine-
      readable metadata the site can label content with. (Per feedback, the
      visible "AI-generated" marker was removed from the OG card — the header
      already brands it; the disclosure is metadata, not stamped on the image.)
- [x] **Draft editing** (`7569a4a`): auth-gated `PATCH /api/posts/:id` edits the
      safe fields (title/summary/body/firstComment/hashtags/topics); FTS re-indexes
      on update. "Review" can finally mean "edit", not just accept/reject.
- [x] **Engagement rates** (`3a8633f`): `/api/analytics` gains an impression→click
      funnel + CTR, and `topPosts` ranks by engagement (clicks+shares), not raw
      volume. Deterministic ties; CTR guards divide-by-zero.
- [x] **Golden-set eval** (`d4a1a86`): deterministic scorer (citation validity,
      source coverage, length, topics) over a version-controlled golden set;
      `npm run eval` runs it. Makes prompt changes falsifiable without the live
      API; the scorer is fully unit-tested.
- [x] **Adversarial self-review** (workflow, 5 angles — partly rate-limited):
      clarified the eval scores citation _validity_, not semantic grounding;
      lowered the coverage gate to 0.5 (the synthesizer legitimately drops
      marketing); `detectTldr` now matches numbered lists; `aiDisclosure` uses
      `||` so an empty env doesn't blank it; `eval` uses `exitCode` not
      `process.exit`; **boot warning when `API_TOKEN` is unset** (mutating + PATCH
      endpoints are then unauthenticated). Gate green: 135 tests, 93.0/84.7/92.6.

## 2026-06-13 — Analytics feedback loop (engagement events)

- [x] **`post_events` table + `EventsRepository`** — per-post engagement events
      (view/click/impression/share + optional channel), FK to `posts` with
      `ON DELETE CASCADE`, drizzle schema + bootstrap DDL, covered by the schema
      drift test. No PII (type + source + timestamp only).
- [x] **`POST /api/posts/:id/events`** — public, unauthenticated ingestion (the
      consuming site has no token), accepted only for posts the caller can see
      (mirrors `/api/posts/:id` draft gating), throttled by the global rate limiter.
- [x] **`GET /api/analytics`** — totals, by type, by source, top posts, to inform
      prompt/topic tuning.
- [x] **Adversarial self-review** (workflow, 4 angles → verify, 19 findings): fixed
      a **draft-title leak** — analytics now aggregate published-post events only,
      so an unpublished post never surfaces via the public endpoint; bounded the
      `bySource` payload (`LIMIT`, since `source` is attacker-controlled); added a
      stable secondary sort so ranked output is deterministic. Documented the
      unbounded-growth ceiling of the public write path and backlogged a retention
      cron + optional `ANALYTICS_TOKEN`. Gate green: 117 tests, 92.2 / 84.7 / 92.2.

## 2026-06-13 — Open Graph card images

- [x] **`GET /og/posts/:id.png`** — on-the-fly 1200×630 PNG link-preview card per
      post (title, summary, source count, date). New `OgImageRenderer` port
      (`src/core/ports.ts`) + `SatoriOgRenderer` adapter (`src/og/`), wired in
      `container.ts`; pure, fully-tested card model in `src/og/card.ts`. Stack:
      satori (text → SVG `<path>`, so rendering never depends on a system font) +
      `@resvg/resvg-js` → PNG, both with prebuilt linux x64/arm64 + macOS binaries
      (zero Dockerfile diff). Font: Inter subset (Latin/Greek/Cyrillic, OFL-1.1)
      vendored as base64 in `font-data.ts` via the reproducible `npm run og:font`.
      Same draft visibility as the JSON route; serialized posts gain a relative
      `ogImageUrl`. Design chosen via a judge-panel workflow; stack de-risked with
      a render spike before coding.
- [x] **Adversarial self-review** (workflow, 5 angles → verify): fixed draft cards
      being publicly cacheable (Cache-Control now gated on `!trusted`), per-channel
      date locale, code-point-safe title clamp (no split surrogates), defensive
      `sources` JSON parse, keyed badge with a default, binary route hidden from the
      JSON OpenAPI contract, and the OFL license shipped inside the Docker image.
      Deferred (backlog): server-side OG cache/ETag, boot smoke render, language↔font
      coupling. Gate green: 106 tests, coverage 91.6 / 84.1 / 92.4.

## 2026-06-13 — Config enum validation + image supply chain

- [x] **Config enums validated at boot** (`eea006d`): a strict `oneOf()` helper
      joins `int()`/`bool()`; `LLM_EFFORT` and the previously-unvalidated
      `LOG_LEVEL` now fail fast on a bad value instead of reaching pino / the
      model API mid-run. Chose targeted enum hardening over a full zod rewrite —
      the helpers already reject every value that can be wrong; full zod moved to
      the backlog as ergonomics, not coverage.
- [x] **Base image pinned + scanned** (`2a00015`): `node:22-slim` pinned to its
      multi-arch manifest-list digest in both Dockerfile stages (still resolves
      per-arch); Dependabot `docker` ecosystem added to bump it monthly. New CI
      `docker` job builds the image (the build smoke that can't run locally) and
      Trivy-scans it for HIGH/CRITICAL OS/base CVEs (`ignore-unfixed` keeps the
      gate actionable) — coverage `npm audit` can't give. Publishing kiko's own
      multi-arch image via buildx deferred until there is a registry to push to.

## 2026-06-13 — Code review fixes (28 of 30 findings, two recall passes)

Worked in five gated batches; each ran `npm run check` green before committing.
Tests grew 46 → 78.

- [x] **Batch A — pipeline atomicity** (`604cc16`): `PostsRepository.commitDigest`
      writes the site post and marks its items digested in one transaction; the
      'site' post gates the run (a lost digest leaves items `new` to retry, never
      a duplicate); synthesis tokens are recorded on ok/partial/error alike.
      (R1a–R1d)
- [x] **Batch B — config/boot validation** (`d5920a6`): `int()` rejects
      non-integers and sub-minimum values; `bool()` accepts true/false/1/0/yes/no/
      on/off and throws otherwise; min ≤ max asserted; an invalid `PIPELINE_CRON`
      disables the scheduler instead of crashing boot. (R2a–R2d)
- [x] **Batch C — lifecycle** (`0ce59ee`): restart sweep moved off db module-load
      into `sweepInterruptedRuns()` (CLIs no longer flip a live run); shutdown
      only closes the DB when no run is mid-write; catch-up fires on a recent
      errored run, not just an overdue timestamp. (L1–L3, R3a-adjacent)
- [x] **Batch D — public API** (`2f0da53`): drafts hidden from unauthenticated
      callers (list/detail/search); 5xx messages no longer leak driver detail;
      `trustProxy` configurable; `/health` exempt from rate limiting; `/feed.xml`
      strips XML-illegal control chars and emits an absolute link; `regenerate`
      can't target `site`; public cache cut to 60s. (A1–A6, A7 mitigated)
- [x] **Batch E — sanitization/dates/FTS** (`7d3c9ac`): LLM slugs slugified;
      citation regex `\d+`; ingest dedupe keys on url too; `selectPending` orders
      by coalesce(publishedAt, fetchedAt); future-dated items no longer lead;
      FTS backfill detects a freshly-created index instead of the dead count
      comparison. (R3a, S1–S4)

Residuals tracked in TODO.md: R3b (drizzle-kit migrations) and A7 (CDN purge).

## 2026-06-12 — repo-standard pass

- [x] History hygiene: AI attribution trailer stripped (tree verified
      byte-identical), author email gmail everywhere, force-pushed clean.
- [x] MIT LICENSE + license/author/repository metadata (`065e718`).
- [x] Unified `npm run check` gate; c8 coverage ratchet at the measured floor
      (85/80/88); CI matrix ubuntu + macos with honest step names (`ce15c51`).
- [x] Documentation set: CONTRIBUTING, CHANGELOG, docs/ARCHITECTURE,
      docs/PRODUCT_STATE; TODO/DONE split and switched to English.

## 2026-06-12 — GitHub: remote, identity, Dependabot consolidation

- [x] origin → github.com/IvanBBaev/kiko (HTTPS, osxkeychain).
- [x] All commits rewritten to `ivanbbaev@gmail.com` (local git config; the
      global config keeps the work address for work repos).
- [x] main pushed with the clean history; CI + Dependabot active.
- [x] Dependabot branch sprawl fixed: 3 pending updates cherry-picked into
      main (checkout v6, setup-node v6, eslint 10.5.0), branches deleted,
      config consolidated to one grouped monthly PR per ecosystem.

## 2026-06-12 — Quality gates + OpenAPI

- [x] OpenAPI spec at `GET /openapi.json` generated from route schemas.
- [x] ESLint (type-checked) + Prettier across the whole repo; CI gate.
- [x] LLM layer unit tests via clientFactory injection (7 tests: success /
      refusal / max_tokens / unparseable / prompt format); coverage 85.8%.
- [x] pino-pretty dev logs.

## 2026-06-12 — TODO backlog worked (triple analysis + 11/10 deep analysis)

- [x] Functional: `POST /api/posts/:id/regenerate`, webhook notifications
      (`run.error`/`run.partial`/`post.published`), persistent feed validators.
- [x] Reliability: stale-run sweep on boot, graceful shutdown draining the
      active run + clean WAL close, explicit LLM timeout/retries, boot
      catch-up run (`CATCH_UP_HOURS`), missing-key boot warning.
- [x] Security/API: timing-safe bearer auth, JSON schema validation on all
      inputs, pagination metadata, unified `{error, statusCode}` shape.
- [x] Observability/LLM quality: single pino root, deep `/health` (last run,
      next fire), deterministic `[n]` citation check, prompt versioning
      (sha256 in `posts.prompt_version`), strict numeric config parsing.
- [x] Product: FTS5 search endpoint, per-channel languages
      (`SITE_LANGUAGE`/`LINKEDIN_LANGUAGE`), own RSS feed at `/feed.xml`.
- [x] Ops: git init + AI files in `.git/info/exclude`, CI workflow, Dependabot,
      docker-compose, `npm run db:backup` (online SQLite backup API).

## 2026-06-12 — Production hardening research (implemented)

- [x] SQLite production pragmas: `synchronous=NORMAL`, `busy_timeout=5000`,
      20MB page cache (on top of WAL).
- [x] Fastify hardening: helmet security headers + per-IP rate limit.
- [x] Conditional GET for RSS (ETag/If-Modified-Since → 304) — verified live
      against TechCrunch; `Cache-Control: public, max-age=300` on post reads.

## 2026-06-12 — Three improvement iterations + OOP modularization

- [x] Ingest: atomic batch INSERT (was N+1), batch-scoped hash dedupe
      (was full-table load), custom User-Agent, parsed JSON fields in API.
- [x] Observability: structured pino logging, per-run token columns with
      `ensureColumn` mini-migration.
- [x] Product: `posts.sources` citation map, 2× cluster capacity selection,
      current date in the prompt, pipeline tests with fake ports (in-memory DB).
- [x] Ports & adapters refactor: `NewsSource`/`DigestSynthesizer`/`PostGenerator`
      ports, plug-in registries (±1 line per module), repositories, DI'd
      `Pipeline`, composition root `container.ts`.

## 2026-06-12 — Towards "110% working"

- [x] All 8 RSS feeds verified live (200 + XML).
- [x] CORS; ingest-only CLI (zero tokens) verified live: 55 items, second run
      0 new — dedupe works end-to-end.
- [x] First test suite (24 tests) — caught a real bug: dedupe and clustering
      normalized punctuation differently ("GPT-6" ≠ "GPT 6").
- [x] Production build config (tests excluded from dist), Dockerfile
      (multi-stage, non-root, healthcheck), .dockerignore.

## 2026-06-12 — Reviews: senior + architect (all findings fixed)

- [x] Senior: safe feed-date parsing; recovery semantics (items marked digested
      right after the site post → LinkedIn failure = `partial` run, no double
      synthesis spend); max_tokens raised + truncation handling; unique slugs;
      query guards.
- [x] Architect: publish workflow (`publish`/`unpublish` + `?status` filter),
      optional bearer auth, graceful shutdown, cron timezone, fail-fast effort
      validation, partial unique slug index, DB-checked health.

## 2026-06-12 — Skeleton, research, DB analysis

- [x] TypeScript/Node 22 skeleton: Fastify, SQLite (better-sqlite3 + drizzle),
      croner, rss-parser; REST API; daily cron pipeline.
- [x] Deep research → docs/best-practices.md: clustering before the LLM
      (20–40% prompt reduction), anti-hallucination ICE prompt rules,
      LinkedIn 2026 format (hook ≤210 chars, 1300–2000 chars, 3–5 hashtags,
      links in first comment), token-spend levers.
- [x] DB analysis → docs/db-analysis.md: SQLite now; defined triggers for
      moving to Postgres (multi-instance, pgvector, managed) or Turso
      (serverless).
- [x] Token accounting per post + `/api/usage`.
