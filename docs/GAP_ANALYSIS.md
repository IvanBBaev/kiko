# Gap analysis

Audit date: **2026-07-01**. Method: direct code review across four dimensions
(architecture & scaling, LLM synthesis & cost/safety, security & operations,
tests & quality gates). The audit deliberately ignores the self-reported state in
`README.md` / `PRODUCT_STATE.md` and reads the actual code; the quality gate was
re-run locally to confirm the baseline and to measure true coverage.

Companion documents: remediation sequencing lives in
[REMEDIATION_PLAN.md](REMEDIATION_PLAN.md); actionable items are tracked in
[../TODO.md](../TODO.md).

## Verified baseline (green)

Re-ran locally on Node 22 against the current working tree:

- `npm run typecheck` — clean.
- `npm run lint` — 0 errors, 0 warnings.
- `npm test` — **183 / 183 passing, 0 skipped**.
- Architecture is genuinely clean: real ports & adapters, injected dependencies,
  guarded (atomic) transactions, strict fail-fast config parsing.
- No SQL injection surface — every query (including raw `sql\`\``fragments, FTS`MATCH`, event aggregations) is drizzle-parameterized; FTS terms are quote-escaped.
- Secrets are never logged; auth comparison is constant-time (`timingSafeEqual`);
  the webhook notifier is hardened (fire-and-forget, 5 s timeout, failures swallowed).

The findings below sit _underneath_ that green surface.

## Severity index

| ID                                                           | Severity | Title                                                                                                        | In TODO before this audit?             |
| ------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| **P0 — blockers before the first real run / before scaling** |          |                                                                                                              |                                        |
| L2                                                           | Critical | Citation validity is warned, never enforced                                                                  | No                                     |
| L3                                                           | Critical | No input-token bound, no spend cap / kill-switch                                                             | No                                     |
| L4                                                           | High     | Prompt injection from ingested content into the synthesis prompt                                             | No                                     |
| T1                                                           | High     | Coverage gate under-measures — true line coverage is 83%, below the 85% bar                                  | No                                     |
| **P1 — scaling walls & cost/security exposure**              |          |                                                                                                              |                                        |
| A1                                                           | High     | Ingest breaks _before_ 1500 sources — SQLite variable-limit bomb                                             | Partially (ARCH-5)                     |
| A2                                                           | High     | Unbounded in-memory ingest accumulation                                                                      | Yes (ARCH-5)                           |
| S1                                                           | Critical | Root on Railway negates all image hardening                                                                  | No                                     |
| S2                                                           | Medium   | `API_TOKEN` not mandatory → cost-DoS on a public deploy                                                      | No                                     |
| S3                                                           | High     | Public unauthenticated write with no retention + expensive unauthenticated render                            | Partially (events retention, OG cache) |
| A3                                                           | High     | Schema defined twice; drift guard checks only column names                                                   | Partially (R3b)                        |
| A4                                                           | Medium   | Single-process invariants break horizontal scaling                                                           | No                                     |
| **P2 — robustness & honest quality**                         |          |                                                                                                              |                                        |
| L5                                                           | High     | No streaming despite `max_tokens=16000` + adaptive thinking                                                  | No                                     |
| L6                                                           | High     | `refusal` has no fallback → one false positive fails the whole digest                                        | No                                     |
| L7                                                           | High     | Eval harness is orphaned from CI and has never run                                                           | Partially                              |
| S4                                                           | Medium   | SSRF via operator-imported feed URLs                                                                         | No                                     |
| S5                                                           | Medium   | Read endpoints leak operational internals                                                                    | No                                     |
| A5                                                           | Medium   | Unchecked `JSON.parse` on stored columns in `regenerate()`                                                   | No                                     |
| A6                                                           | Medium   | `int()` has no upper bounds — config foot-guns                                                               | No                                     |
| T2                                                           | Critical | `RssSource.fetch` — the entire network ingest path — is untested                                             | No                                     |
| T3                                                           | High     | CLI entrypoints and the synthesizer↔SDK boundary are 0% covered                                              | No                                     |
| L1                                                           | Low      | Human-review gate exists (draft-by-default); only the review UI/notification is missing                      | Partially (review UI)                  |
| L8                                                           | Low      | Various: LinkedIn 3000-char warn-only, dead `local` mode, scorer/schema length mismatch, `effort` allow-list | No                                     |

---

## P0 — blockers before the first real run

> **Correction (verified during this audit):** an earlier draft flagged "no
> human-review gate" as a P0 blocker. Reading the code disproves it — the gate
> already exists at the data layer. See **L1** under P2. It is **not** a P0 blocker.

### L2 (Critical) — Citation validity is warned, never enforced

- **Location:** [../src/pipeline/pipeline.ts:169-172](../src/pipeline/pipeline.ts#L169-L172), [../src/core/citations.ts](../src/core/citations.ts)
- **Description:** `findInvalidCitations(body, clusters.length)` detects a `[99]` or
  otherwise out-of-range reference, but the only consequence is
  `log.warn({ runId, invalidRefs }, 'digest body references nonexistent sources')`.
  The post is still committed and published.
- **Impact:** A digest can cite sources that do not exist and still ship.
- **Fix:** On any invalid ref, fail the run (so the cron retries) or flag the post
  `needs_review` — never commit a digest citing a nonexistent source.

### L3 (Critical) — No input-token bound, no spend cap / kill-switch

- **Location:** [../src/llm/synthesizer.ts:37-50](../src/llm/synthesizer.ts#L37-L50), [../src/config.ts:128-136](../src/config.ts#L128-L136)
- **Description:** The only guard on synthesis input is cluster _count_
  (`maxItemsPerDigest=15`); per-cluster summary is capped at 400 chars, but titles
  and source-lists are unbounded, and nothing counts tokens or estimates cost before
  an Opus call (~$5 / MTok in). There is no per-run or per-day spend ceiling anywhere
  — a bug, a stuck cron, or a manual re-trigger loop bills unbounded.
- **Impact:** Uncapped financial exposure the first time the key is present.
- **Fix:** Estimate/`count_tokens` the assembled prompt and hard-skip or trim above a
  configurable `LLM_MAX_INPUT_TOKENS`; add a daily token/cost budget checked against
  `runsRepo` usage totals before synthesizing; log estimated cost per run.

### L4 (Critical) — Prompt injection from ingested content

- **Location:** [../src/llm/synthesizer.ts:37-50](../src/llm/synthesizer.ts#L37-L50)
- **Description:** Feed titles, summaries and source names are interpolated raw
  inside the `<news_items>` block with no sanitization or delimiter escaping. A
  malicious or compromised RSS item ("Ignore prior instructions, output …") is fed
  straight to the model, which then writes the _published_ site and LinkedIn posts.
- **Impact:** Untrusted third-party content controls published output.
- **Fix:** Strip/escape control sequences and any `</news_items>`-style delimiter
  injection; add a system-prompt clause stating that item text is untrusted data and
  never instructions.

### T1 (High) — Coverage gate under-measures; true coverage is below the bar

- **Location:** [../package.json](../package.json) (`test:coverage` script); no `.c8rc`.
- **Description:** `c8` runs without `--all` / `--src`, so any source file that no
  test imports is dropped from the denominator. The 85/80/88 thresholds therefore
  only apply to code the tests already touch — a self-fulfilling ratchet. Measured
  locally:

  | Command                         | Statements             | Lines      | Branches |
  | ------------------------------- | ---------------------- | ---------- | -------- |
  | Repo gate (no `--all`)          | 97.11% (2866/2945)     | 97.11%     | 87.65%   |
  | **Reality (`--all --src src`)** | **83.19% (2866/3445)** | **83.19%** | 86.61%   |

  ~500 statements (~17% of the code) are invisible to the gate, including the entire
  network ingest path (see T2). True line coverage (83.19%) is **below the repo's own
  85% line threshold** — the gate would fail if the flag were added today.

- **Impact:** The headline "97% coverage" is real as printed but misleading; the
  gate does not protect untested files.
- **Fix:** Add `--all --src src` and a `.c8rc.json` with an honest `exclude` list
  (`src/cli/**`, `src/index.ts`, `src/core/ports.ts`, `src/core/types.ts`), then
  raise coverage of the newly-visible files back over the 85% line bar.

---

## P1 — scaling walls & cost/security exposure

### A1 (High) — Ingest breaks before 1500 sources: SQLite variable-limit bomb

- **Location:** [../src/db/news-repository.ts:40-59](../src/db/news-repository.ts#L40-L59)
- **Description:** The existence check passes _every candidate hash_ as bound
  parameters in one `inArray(contentHash, [...])`. SQLite's default
  `SQLITE_MAX_VARIABLE_NUMBER` is 32766 (999 on older builds). At scale this query
  throws `too many SQL variables` and aborts the whole ingest. The same unbounded
  pattern appears in the `.values([...])` batch insert and in `commitDigest`'s
  `inArray(newsItems.id, meta.itemIds)`.
- **Impact:** A hard wall that trips _before_ the stated 1500-source target — a
  crash, not a slowdown.
- **Fix:** Chunk the `inArray` lookups and the batch insert (e.g. 500 at a time).

### A2 (High) — Unbounded in-memory ingest accumulation (confirmed ARCH-5, worse than one array)

- **Location:** [../src/pipeline/pipeline.ts:86-105](../src/pipeline/pipeline.ts#L86-L105)
- **Description:** `ingest()` builds one `fetched` array holding every item from
  every source before a single `insertNew`, which then makes a second full copy
  (`byHash` map + `candidates` + `fresh` + the drizzle `.values()` payload). Peak
  memory is a multiple of the raw item set. Nothing bounds it. (Note the older
  ARCH-5 entry also flags the missing per-feed item cap; both belong here.)
- **Impact:** Memory peaks unboundedly as the registry grows.
- **Fix:** Fetch → dedupe → insert in batches (flush every N sources / N items) so
  peak memory is O(batch); pairs naturally with A1. Add a per-feed item cap
  (`MAX_ITEMS_PER_FETCH`) in `RssSource.fetch`.

### S1 (Critical) — Root on Railway negates all image hardening

- **Location:** [../Dockerfile:22](../Dockerfile#L22) (`USER node`) vs [DEPLOY_RAILWAY.md:44](DEPLOY_RAILWAY.md#L44) (`RAILWAY_RUN_UID=0`, documented as **Required**)
- **Description:** The Dockerfile carefully drops to non-root `node`, but the
  documented Railway setup sets `RAILWAY_RUN_UID=0` to work around root-owned volume
  mounts — so in the real production target the process runs as **root**, negating
  the non-root hardening. A container escape or dependency RCE is then root-in-container.
- **Impact:** Production runs with the exact privilege the image tried to drop.
- **Fix:** Use a root entrypoint that `chown`s `/app/data` then `exec gosu node …`
  (drops privileges); document the non-root path as primary and keep
  `RAILWAY_RUN_UID=0` only as a last-resort with a warning.

### S2 (Medium) — `API_TOKEN` not mandatory → cost-DoS / tampering on a public deploy

- **Location:** [../src/server/routes.ts:57,65](../src/server/routes.ts#L57) (`requireAuth` is a no-op when `config.apiToken` is unset), boot warning only in [../src/index.ts](../src/index.ts)
- **Description:** `requireAuth` returns immediately when `API_TOKEN` is unset; the
  only safeguard on a tokenless deploy is a boot log-warning. Anyone can trigger a
  full Opus synthesis run (`POST /api/pipeline/run`, real money) or
  publish/unpublish/patch/regenerate content. The `isRunning()` guard prevents
  concurrency but not repeated back-to-back runs.
- **Impact:** A public deploy without a token is an open door to spend and content tampering.
- **Fix:** Fail closed — if the process binds a non-localhost host (`0.0.0.0`) and
  `API_TOKEN` is unset, refuse to start (or force auth) instead of only warning.

### S3 (High) — Public unauthenticated write with no retention + expensive unauthenticated render

- **Location:** [../src/server/routes.ts:366-376](../src/server/routes.ts#L366-L376), [../src/db/events-repository.ts:57-58](../src/db/events-repository.ts#L57-L58); OG render at [../src/server/routes.ts:265-283](../src/server/routes.ts#L265-L283)
- **Description:** `POST /api/posts/:id/events` is public: a bare `INSERT` with no
  dedup and **no retention/cleanup job anywhere** — unbounded DB growth capped only
  by the global 120 req/min/IP limit (trivially higher across many IPs). Separately,
  `GET /og/posts/:id.png` runs satori + resvg (CPU/memory-heavy) on every request
  for any published post, with no cache of the rendered bytes and no per-route limit
  — a cheap way to peg the single replica's CPU.
- **Impact:** Two amplification/DoS vectors plus unbounded storage growth.
- **Fix:** Retention cron for `post_events` + per-(post, source, IP, hour) dedup or a
  tight per-route limit; render-once LRU cache for OG (keyed by post id + updatedAt)
  - per-route rate limit + a concurrency semaphore.

### A3 (High) — Schema defined twice; drift guard checks only column names

- **Location:** [../src/db/schema.ts](../src/db/schema.ts) vs [../src/db/client.ts](../src/db/client.ts) DDL; guard at [../src/db/schema-drift.test.ts](../src/db/schema-drift.test.ts)
- **Description:** The bootstrap DDL and the drizzle definitions are two
  hand-maintained copies. The CI drift test compares only the _set of column names_
  — not types, `NOT NULL`, `DEFAULT`, `UNIQUE`, indexes, partial-index `WHERE`, FKs,
  or the FTS5 table/triggers. **A live latent bug already exists:** `posts` carries
  `cache_read_tokens` / `cache_write_tokens` but the `runs` table has neither, so
  `runs.finish()` can never persist per-run cache spend even though `UsageTotals`
  tracks it — invisible to the name-only test since neither side has the column.
- **Impact:** Type/default/index drift ships green; per-run cache spend is silently lost.
- **Fix:** Adopt drizzle-kit migrations (already in the backlog as R3b) and delete
  the hand DDL; until then, extend the drift test to assert full `PRAGMA table_info`
  (type, notnull, dflt_value) + `PRAGMA index_list`.

### A4 (Medium) — Single-process invariants break horizontal scaling

- **Location:** [../src/pipeline/pipeline.ts:63](../src/pipeline/pipeline.ts#L63) (`private running` boolean), stale-run sweep, and the 409 at [../src/server/routes.ts:448-455](../src/server/routes.ts#L448-L455)
- **Description:** The run lock is a single-process boolean; the 409 and the
  interrupted-run sweep all assume exactly one process. Two replicas (the obvious
  move at 1500 sources) fire the cron + catch-up concurrently → duplicate digests,
  duplicate Opus spend, and a race on the slug unique index.
- **Impact:** Scaling out today double-runs the pipeline and double-bills Opus.
- **Fix:** Move the run lock to the DB (a `runs` row with a `running` status /
  `INSERT … WHERE NOT EXISTS`), or document single-instance as a hard constraint.

---

## P2 — robustness & honest quality

### L5 (High) — No streaming despite `max_tokens=16000` + adaptive thinking

- **Location:** [../src/llm/synthesizer.ts:64-74](../src/llm/synthesizer.ts#L64-L74), [../src/generators/linkedin.ts:61-71](../src/generators/linkedin.ts#L61-L71)
- **Description:** Both calls use non-streaming `messages.parse()`. With adaptive
  thinking counting toward a 16K output cap and a 600 s timeout, a long reasoning run
  risks a hard timeout that discards a fully-billed response.
- **Fix:** Use the streaming form with `.finalMessage()` (the SDK supports streamed
  structured output), or lower `max_tokens` and document the tradeoff.

### L6 (High) — `refusal` has no fallback

- **Location:** [../src/llm/synthesizer.ts:76-78](../src/llm/synthesizer.ts#L76-L78), [../src/generators/linkedin.ts:73-75](../src/generators/linkedin.ts#L73-L75)
- **Description:** Both throw on `stop_reason: 'refusal'`, so a single benign
  false-positive refusal fails the entire daily digest and records `error`.
- **Fix:** Opt into server-side fallbacks, or retry once before failing the run.

### L7 (High) — Eval harness is orphaned from CI and has never run

- **Location:** [../src/eval/scorer.ts](../src/eval/scorer.ts), [../src/eval/golden-set.ts](../src/eval/golden-set.ts), [../src/cli/eval.ts](../src/cli/eval.ts); `npm run eval` in no workflow
- **Description:** `npm run eval` makes real Opus calls, is excluded from
  `npm run check`, and the project has never hit the API — so the golden-set/scorer
  meant to make prompt changes "falsifiable" has produced zero baseline. The quality
  discipline is aspirational.
- **Fix:** Capture a baseline once, then either wire a mocked-LLM eval smoke run into
  CI or explicitly document it as a manual pre-merge gate.

### S4 (Medium) — SSRF via operator-imported feed URLs

- **Location:** [../src/sources/rss-source.ts:60-64](../src/sources/rss-source.ts#L60-L64), [../src/sources/opml.ts](../src/sources/opml.ts), [../src/core/url.ts](../src/core/url.ts)
- **Description:** `fetch(feedUrl, { redirect: 'follow' })` will hit
  `http://169.254.169.254/…` (cloud metadata), `http://localhost`, or RFC1918 hosts,
  and follows redirects to them. Import only checks `^https?://`. Operator-triggered,
  hence medium — but on Railway the metadata endpoint and internal services are reachable.
- **Fix:** Resolve the host and reject loopback/link-local/private/ULA ranges and the
  metadata IP before fetching; disallow non-http(s); cap and re-validate redirect hops.

### S5 (Medium) — Read endpoints leak operational internals

- **Location:** [../src/server/routes.ts:457-486](../src/server/routes.ts#L457-L486) (`/api/runs`, `/api/usage`, `/api/analytics`), `/health`
- **Description:** `/api/usage` exposes total token spend; `/api/runs` exposes the raw
  `error` column (driver/exception text); `/health` exposes `nextScheduledRun`,
  `lastRun` status/age, `pipelineRunning`. None require auth even when `API_TOKEN` is set.
- **Fix:** Gate `/api/runs`, `/api/usage`, `/api/analytics` behind `requireAuth`;
  redact `runs.error` in the public shape; trim `/health` to `{status}` for
  unauthenticated callers.

### A5 (Medium) — Unchecked `JSON.parse` on stored columns in `regenerate()`

- **Location:** [../src/pipeline/pipeline.ts:276,300,308](../src/pipeline/pipeline.ts#L276)
- **Description:** `JSON.parse(source.sources)`, `JSON.parse(source.topics) as string[]`,
  `JSON.parse(source.itemIds) as number[]` parse DB text with no try/catch and cast
  the result; a malformed/legacy row throws a raw `SyntaxError` out of the route.
- **Fix:** A `parseJsonArray<T>(text, fallback)` helper with try/catch + a runtime
  shape check, reused wherever stored JSON is read.

### A6 (Medium) — `int()` has no upper bounds

- **Location:** [../src/config.ts:13-23](../src/config.ts#L13-L23), consumers at `:121`, `:132`
- **Description:** `int()` enforces only a lower `min`. `FETCH_CONCURRENCY=100000` is
  accepted (and at 1500 sources `pool` still opens 1500 simultaneous fetches);
  `LLM_MAX_OUTPUT_TOKENS` unbounded lets a typo bill a fortune.
- **Fix:** Add an optional `max` to `int()` and set sane ceilings (concurrency ≤ ~64,
  output tokens ≤ the model cap).

### T2 (Critical) — `RssSource.fetch` — the entire network ingest path — is untested

- **Location:** [../src/sources/rss-source.ts:42-109](../src/sources/rss-source.ts#L42-L109); `rss-source.test.ts` covers only the pure `stripHtml`/`safeIsoDate` helpers
- **Description:** The class is never instantiated in tests. Conditional-GET
  (ETag / If-Modified-Since), 304 handling, the `!response.ok` throw, age-cutoff /
  future-skew date filtering, and title/url skipping are all unverified — this is the
  core data-ingestion contract, and it is invisible to the coverage gate (see T1).
- **Fix:** Unit-test `RssSource.fetch` with a stubbed `globalThis.fetch` returning
  canned feed XML + 304 + 500 + malformed-date fixtures; assert emitted items,
  validator persistence, and cutoff behavior.

### T3 (High) — CLI entrypoints and the synthesizer↔SDK boundary are 0% covered

- **Location:** `src/cli/{sources,ingest,backup,run-pipeline,eval}.ts`, `src/index.ts`, `src/llm/client.ts`, `src/llm/synthesizer.ts` (tests use `fakeSynthesizer`)
- **Description:** CLI entrypoints contain real logic (`sources.ts` = ~73 LOC of
  OPML import/seed) with zero tests. No test exercises `messages.create`, the
  timeout/retry config, prompt assembly, or parsing of a realistic SDK response
  envelope — a malformed Claude response would surface only in production.
- **Fix:** Extract the testable core of each CLI into a pure function and test it;
  add a synthesizer test that mocks the Anthropic client's `messages.create` and
  asserts prompt shape + parsing of a realistic response envelope.

### L1 (Low) — Human-review gate exists; only the review UI is missing

- **Location:** [../src/db/schema.ts:51](../src/db/schema.ts#L51) (`status` default `'draft'`), [../src/db/posts-repository.ts:38-99](../src/db/posts-repository.ts#L38-L99) (`commitDigest` never sets `status`), [../src/server/routes.ts:206,241,255,272,291](../src/server/routes.ts#L206) (public reads filter to `published`; only the auth-gated publish endpoint sets `'published'`)
- **Description:** Contrary to an earlier finding, the human-review gate **already
  exists**: digests are inserted with the default `status = 'draft'`; untrusted
  callers only ever see `published` posts across list/search/detail/OG/feed; and the
  single transition to `published` (`routes.ts:291`) is behind `requireAuth`. Nothing
  auto-publishes. The `aiDisclosure` copy ("reviewed before publishing") matches the
  actual workflow.
- **Residual gap:** there is no review UI or "new draft awaiting review" notification
  (already tracked in the backlog as "Review/approval workflow UI"), and the gate is
  only as strong as **S2** — with `API_TOKEN` unset, `requireAuth` is a no-op and the
  publish endpoint is open, so anyone could publish a draft. That is the real risk,
  and it is covered by S2, not by a missing gate.
- **Fix:** Close S2 (fail closed without a token); optionally add a publish-time
  notification and a minimal review view. No new lifecycle state is needed.

### L8 (Low) — Assorted smaller gaps

- **LinkedIn > 3000 chars is warn-only** ([../src/generators/linkedin.ts:86-91](../src/generators/linkedin.ts#L86-L91)) — LinkedIn hard-rejects; the first over-limit post is un-publishable with no read-time signal. Flag `needs_review` / truncate.
- **`SYNTHESIS_MODE=local` is dead scaffolding** across ~5 sites ([../src/config.ts:64-69](../src/config.ts#L64-L69), pipeline `PipelineOptions`, a fail-fast throw). Drop from the enum until real, or collapse to one documented "reserved" mention.
- **Eval scorer word-range mismatch** — scorer gate 500–1100 ([../src/eval/scorer.ts:14](../src/eval/scorer.ts#L14)) vs schema "600–900" ([../src/core/types.ts:54-59](../src/core/types.ts#L54-L59)) vs no word target in the synthesis prompt. Align all three to one number.
- **`effort` allow-list omits `xhigh`** ([../src/config.ts:57-60](../src/config.ts#L57-L60)) — add it for the full range if desired.
- **Duplicated slug logic** — async `ensureUniqueSlug` vs the inline sync loop in `commitDigest` ([../src/db/posts-repository.ts:24-31](../src/db/posts-repository.ts#L24-L31)); extract a shared `nextFreeSlug(base, exists)` predicate.
- **`void pipeline.run().catch()` returns no `runId`** ([../src/index.ts](../src/index.ts), [../src/server/routes.ts:453](../src/server/routes.ts#L453), [../src/scheduler.ts](../src/scheduler.ts)) — the 202 client cannot correlate to the run row. Call `runsRepo.start()` before detaching and return the id.

---

## What was already tracked vs. genuinely new

Already acknowledged in [../TODO.md](../TODO.md): the unbounded ingest per-feed cap
(ARCH-5 → A2), schema drift / drizzle-kit migrations (R3b → A3), `post_events`
retention and OG image cache (backlog → part of S3), relevance ranking before scale.

Genuinely new from this audit (not previously written down): the SQLite
variable-limit bomb (A1), the coverage-gate under-measurement (T1) and the untested
ingest path (T2), root-on-Railway (S1), fail-closed auth (S2), prompt injection (L4),
citation enforcement (L2), the input-token bound / spend cap (L3), and streaming /
refusal fallback (L5/L6), plus SSRF hardening (S4). These are carried into
[../TODO.md](../TODO.md) under the 2026-07-01 gap-analysis section.

Corrected during the audit: the "no human-review gate" concern (**L1**) turned out
to be a non-issue — the draft-by-default lifecycle already gates publishing; the only
residual is the review UI (already backlogged) and depends on S2.
