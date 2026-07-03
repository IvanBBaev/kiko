# TODO

> **Execution policy:** items are worked top-to-bottom within a section unless
> stated otherwise. Every item ends with the quality gates green
> (`npm run check`) and a commit. Finished items move to [DONE.md](DONE.md)
> with the date and commit hash. Keep statuses truthful.

## Blocked on external factors

- [ ] First real pipeline run against the Anthropic API — requires
      `ANTHROPIC_API_KEY` in `.env`, then `npm run pipeline`. The non-LLM half
      is verified against live feeds; the synthesis path is unit-tested with a
      mocked client only. Run `npm run eval` alongside it: the golden-set harness
      and scorer are shipped (DONE), only the live LLM call needs the key.
- [ ] `docker compose up --build` runtime smoke — CI now builds the image on
      every push (the `docker` job), so the build itself is covered; this item
      is only the local end-to-end run, which needs a running Docker daemon.
- [ ] External uptime monitoring on `/health` (UptimeRobot / healthchecks.io) —
      needs an account.

## Code review residuals (2026-06-13)

28 of 30 review findings fixed across five batches (see DONE.md). Two residuals
need a deeper change or external infra:

- [ ] R3b schema is defined twice (drizzle `schema.ts` + raw DDL in `client.ts`)
      — drift risk. The real fix is drizzle-kit migrations (see backlog); the
      FTS dead-code half (R3a) is done. Mitigated by A3 (M3): the drift guard now
      compares full column attributes + indexes, so a divergence fails CI — but the
      two sources still exist, so this stays open until drizzle-kit collapses them.
- [ ] A7 the public cache window after unpublish is mitigated (cut 300s → 60s),
      but true invalidation needs a CDN purge hook on publish/unpublish — only
      relevant once a CDN is in front of the API.

## QA REVIEW (2026-07-01)

Scope: the uncommitted working-tree changes and their tests. QA-1/2/4 fixed in
this pass (see DONE.md); QA-3 deferred.

- [x] **QA-3** `package.json:22` — the coverage gate ran c8 without `--all`, so
      never-imported files (`src/cli/*`, `src/index.ts`, `src/eval/golden-set.ts`,
      `src/sources/index.ts`) were invisible to both the % figure and the ratchet.
      **Resolved by T1** (2026-07-02, see DONE.md): moved c8 config to `.c8rc.json`
      with `all: true` + `src: ["src"]` + an explicit exclude list, and
      re-baselined the thresholds against the now-honest numbers (statements/lines
      dropped 97 → 91.62 as the blind spots became visible). The CLI stays thin;
      new branching logic still belongs in a testable module.

## ARCHITECT REVIEW (2026-07-01)

Scope: the uncommitted working-tree changes (URL normalization, source
re-enable CLI, OPML hardening, scheduler tests, Railway deploy) plus their
seams. ARCH-1/3/4 fixed in this pass (see DONE.md); ARCH-2/5 deferred.

- [ ] **ARCH-2** `src/db/sources-repository.ts:99` — URL normalization applies
      only to new `add()` writes; rows written before the policy keep verbatim
      URLs. On a pre-existing DB the unique constraint now means two different
      things ("normalized" for new rows, "verbatim" for old), so re-running the
      "idempotent" seed/import duplicates every feed whose stored URL differs
      from its normalized form (e.g. curated `https://blog.google/technology/ai/rss/`
      → normalized without the trailing slash → no conflict → second row, feed
      ingested twice). Why deferred: the fix is a one-time data migration
      (normalize all rows, merge collisions by keeping the oldest, accept stale
      `feed_validators` keys) and needs the migration story decided first —
      belongs with R3b (drizzle-kit migrations). Until then: safe on fresh DBs;
      do not re-seed an existing production DB.
- [x] **ARCH-5** _(DONE 2026-07-02, M3 as A2)_ `src/pipeline/pipeline.ts` accumulated
      every fetched item in memory with no per-feed bound; one broken/hostile feed
      could inflate `fetched` and the `insertNew` transaction unboundedly. Fixed:
      ingest now batches sources at `INGEST_SOURCE_BATCH` (peak memory O(batch), not
      O(all sources × all items)), and `RssSource.fetch` honors a per-feed
      `MAX_ITEMS_PER_FETCH` cap (default 300, 0 = unbounded). Still pair with the
      relevance-ranking TODO before growing the registry toward 1500.

## GAP ANALYSIS (2026-07-01)

Full audit in [docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md); remediation sequencing
in [docs/REMEDIATION_PLAN.md](docs/REMEDIATION_PLAN.md). IDs below map to that
report. P0 items gate the first real run; do them before spending the API key.

**P0 — before the first real run — DONE (2026-07-02, uncommitted working tree)**

All four P0 findings (T1, L2, L3, L4) are implemented and gate-green; see
[DONE.md](DONE.md). Not yet committed per session scope ("M1 only"). The first
real run's spend safety (input-token bound, daily budget, citation gate,
prompt-injection neutralization, honest coverage) is now in place.

**M2 — safe to expose publicly — DONE (2026-07-02, uncommitted working tree)**

All five "safe to expose" findings (S1, S2, S5, S3, S4) are implemented and
gate-green (252 tests, coverage 92.8/88.62/97.1/92.8); see [DONE.md](DONE.md).
Not yet committed. The API can now sit behind a public URL without an open
spend/tamper door (fail-closed auth), without running as root, without leaking
operational internals, and without an SSRF/amplification vector. A `HOST` knob
(default `0.0.0.0`) was added so the fail-closed check's "bind to localhost"
escape hatch is actually reachable for token-less local runs.

**M3 — safe to scale — DONE (2026-07-02, uncommitted working tree)**

All five "safe to scale" findings (A1, A2, A6, A3, A4) are implemented and
gate-green (264 tests, coverage 93/88.67/97.14/93); see [DONE.md](DONE.md). Not
yet committed. Ingest can now grow the registry past a few hundred sources
without crashing on the SQLite variable limit (A1 chunks every `inArray`/insert
at ~500) or ballooning memory (A2 batches sources at `INGEST_SOURCE_BATCH` and
caps each feed at `MAX_ITEMS_PER_FETCH`); config can't be foot-gunned (A6 gives
`int()` upper bounds — `FETCH_CONCURRENCY` ≤ 64, `LLM_MAX_OUTPUT_TOKENS` ≤
64000); schema drift is caught for real (A3 compares full `PRAGMA table_info` +
`index_list`, and fixes the live `runs` cache-token bug); and multi-replica is
documented as an unsupported hard constraint (A4 — boot log + README +
DEPLOY_RAILWAY). The in-DB run lock is deferred (single-instance is enforced by
docs + `numReplicas: 1`, not code).

**M4 — robust & measured — DONE (2026-07-03, uncommitted working tree)**

All seven "robust & measured" findings (L6, L5, A5, T2, T3, L7, L8) are
implemented and gate-green (322 tests, coverage 97.05/90.39/98.95/97.05); see
[DONE.md](DONE.md). Not yet committed. The synthesis path now streams and retries
a false-positive refusal (no discarded billed response), `regenerate()` no longer
throws on a malformed JSON column, the network ingest path and the CLI/eval cores
are unit-tested (extracted into importable modules so coverage is honest), the
scorer/golden-set are guarded key-free by a checked-in deterministic baseline, and
the L8 long tail is cleared (unified word range, LinkedIn overflow → needs_review,
dead `local` mode removed, `xhigh` effort, shared slug helper, detached trigger
returns its `runId`).

**P1 — scaling walls & cost/security exposure**

- [x] **A1** _(DONE 2026-07-02, M3)_ SQLite variable-limit bomb — `news-repository.ts`
      passed every candidate hash to one `inArray(...)`; now chunked at ~500 via the
      new `core/chunk.ts` across both the hash lookup and the `insertNew` inserts
      (posts-repository's bulk UPDATE too), so ingest no longer overflows the SQLite
      bound-variable limit before 1500 sources. Underpins A2's batching.
- [x] **S1** _(DONE 2026-07-02, M2)_ Root on Railway — `RAILWAY_RUN_UID=0` runs the container as root and
      negates the Dockerfile's `USER node`. Use a root entrypoint that `chown`s
      `/app/data` then `exec gosu node`.
- [x] **S2** _(DONE 2026-07-02, M2)_ `API_TOKEN` not mandatory — `requireAuth` is a no-op when unset (only a
      boot warning). Fail closed: refuse to start on a non-localhost bind without a token.
- [x] **S3** _(DONE 2026-07-02, M2)_ Public unauthenticated `POST /events` has no retention + OG render is
      uncached/unthrottled — add a `post_events` retention cron and an OG LRU cache +
      per-route rate limit + concurrency cap. (Extends the existing retention/OG-cache
      backlog items.)
- [x] **A3** _(DONE 2026-07-02, M3)_ Schema-drift guard checked only column names — now
      compares full `PRAGMA table_info` (type, nullability, default-presence — both with
      the INTEGER-PRIMARY-KEY rowid quirk skipped) plus `index_list` per table, so a
      column/index added to `schema.ts` or `client.ts` but not the other fails CI. Live
      bug fixed: `runs` now has the `cache_read_tokens`/`cache_write_tokens` columns
      (schema + bootstrap DDL + `ensureColumn` migration), and the pipeline records
      per-run cache spend. The real single-source fix (drizzle-kit) stays open as R3b.
- [x] **A4** _(DONE 2026-07-02, M3)_ Single-process run lock — the `running` boolean + 409 + stale-run sweep assume one process; two replicas would double-run and double-bill.
      Documented single-instance as a hard constraint (the chosen path): a boot-time log
      line, the README Railway section, and `docs/DEPLOY_RAILWAY.md` all state it, and
      `railway.json` pins `numReplicas: 1`. Moving the lock to the DB (to make multi-replica
      actually safe) is deferred to the backlog — not needed while single-instance holds.

**P2 — robustness & honest quality**

- [x] **T2** _(DONE 2026-07-03, M4)_ `RssSource.fetch` (the whole network ingest path)
      was untested — added stubbed-`fetch` unit tests (`rss-source.test.ts`) covering
      conditional-GET header emission, 304 (no items, ETag/Last-Modified retained), 5xx,
      and the `MAX_ITEM_AGE_DAYS` date-cutoff.
- [x] **T3** _(DONE 2026-07-03, M4)_ CLI entrypoints and the eval runner were 0% covered.
      Extracted importable cores — `cli/sources-core.ts`, `cli/format.ts`,
      `eval/run-eval.ts` — with the entrypoints reduced to thin arg/IO shells, and unit
      tested each (`sources-core.test.ts`, `format.test.ts`, `run-eval.test.ts`). The
      synthesizer↔SDK boundary was already covered by `synthesizer.test.ts` (mocked
      `messages.stream`/`.finalMessage()`, refusal-retry, max_tokens, unparseable).
- [x] **L5** _(DONE 2026-07-03, M4)_ Synthesis now streams and reads the result via
      `.finalMessage()` (shared `llm/stream-parse.ts`), so a long adaptive-thinking
      response can't hit a socket timeout that discards an already-billed digest.
- [x] **L6** _(DONE 2026-07-03, M4)_ A `refusal` stop is retried once (site + LinkedIn
      generators) before failing the digest, so a single false-positive refusal no longer
      wastes the run; a genuine second refusal still throws.
- [x] **L7** _(DONE 2026-07-03, M4)_ The eval harness is no longer orphaned: a
      deterministic LLM-free `mock-synthesizer.ts` is scored over the golden set and its
      report checked in (`eval/baseline.json`); `baseline.test.ts` re-scores it and asserts
      byte-identical + reproducible, so `npm run check` guards the scorer key-free.
      `npm run eval` is documented (README) as the manual real-Opus gate.
- [x] **S4** _(DONE 2026-07-02, M2)_ SSRF on imported feed URLs — reject loopback/link-local/private/metadata
      hosts before fetch; re-validate redirect hops.
- [x] **S5** _(DONE 2026-07-02, M2)_ Read endpoints leak internals — gate `/api/runs`, `/api/usage`,
      `/api/analytics` behind auth; redact `runs.error`; trim `/health` for anon callers.
- [x] **A5** _(DONE 2026-07-03, M4)_ Unchecked `JSON.parse` in `regenerate()` is now routed
      through a `parseJsonArray<T>(text, fallback)` helper (`core/json.ts`, shape-checked to an
      array), so a legacy/malformed `sources` / `itemIds` / `topics` column degrades to the
      fallback instead of throwing a `SyntaxError` mid-regenerate.
- [x] **A6** _(DONE 2026-07-02, M3)_ `int()` had no upper bound — added an optional `max`
      arg (fails fast above the ceiling; unset values still return the trusted fallback
      un-range-checked). Applied to `FETCH_CONCURRENCY` (≤ 64) and `LLM_MAX_OUTPUT_TOKENS`
      (≤ 64000) — both fat-finger guards, not exact API limits.
- [x] **L8** _(DONE 2026-07-03, M4)_ Long tail cleared: LinkedIn >3000 chars now flips the
      post to `needs_review` (body preserved) instead of only warning; the dead
      `SYNTHESIS_MODE=local` scaffolding is removed (`none` | `anthropic` only); the
      scorer/schema/prompt word range is unified (gate 500–1100, target 600–900); `LLM_EFFORT`
      accepts `xhigh` (full `low`…`max` range); the duplicated slug logic is a shared
      `nextFreeSlug` helper; and the detached `pipeline.trigger()` hands its reserved `runId`
      to the 202 caller for polling.

## Next

- [ ] **First real `npm run pipeline` against the Anthropic API** (mode
      `anthropic`) — the one blocker; read the merged result critically (readable?
      citations valid? grounded? would-publish LinkedIn?). Everything below waits
      on this. `SYNTHESIS_MODE=none` already serves raw items with zero LLM.
- [ ] `SYNTHESIS_MODE=local` — Ollama adapter behind `DigestSynthesizer` (degraded
      but valid citation handling; not symmetric with Anthropic SDK). Only after
      the anthropic synthesis is verified readable — don't run two unproven paths.
- [ ] On-demand social posts **per news (cluster), not per digest**: LinkedIn (re-input),
      Twitter/X (single vs short thread), Facebook (conversational). Each a
      `PostGenerator` + registry line. DECIDED: synchronous response backed by a
      **content cache keyed (news × channel × language)** — no per-user history,
      no PII (independent of the identity question). Build after synthesis is proven.
- [ ] Relevance ranking before synthesis — now that ingestion is data-driven and
      can scale to hundreds/thousands of sources, recency+cluster won't surface
      the best items from tens of thousands/day. Score/LLM-rank to pick top-N
      before the digest. Becomes mandatory as the source set grows toward 1500.
- [ ] Grow the source registry toward 1500 via `sources import` (OPML bundles /
      awesome-AI-RSS lists); health auto-disable prunes dead feeds. Pair with
      retention + relevance ranking before going that wide.
- [ ] Litestream continuous replication (`db:backup` covers the basic case).

## Backlog (when needed)

- [ ] Batches API for LLM calls (flat −50% cost) — once call volume grows.
- [ ] Verification pass against hallucinations (cheap second call: "does every
      claim have a covering source?").
- [ ] Semantic clustering with embeddings — if sources grow past ~30 feeds.
- [ ] drizzle-kit migrations instead of bootstrap DDL — once the schema stabilizes.
- [ ] Retention cron for old `news_items` and `post_events` (+ periodic VACUUM).
      `news_items` grows slowly, but `post_events` is fed by a public unauthenticated
      write (`POST /api/posts/:id/events`), bounded today only by the global rate
      limiter — add retention before high-volume production. Optionally gate that
      endpoint behind an `ANALYTICS_TOKEN` and/or batch events if abuse appears.
- [ ] LinkedIn API integration for direct publishing (now: copy-paste from
      `/api/posts?kind=linkedin`).
- [ ] Review/approval workflow UI (now: publish/unpublish via API).
- [ ] Full zod rewrite of config — optional; `int()`/`bool()`/`oneOf()` already
      reject every value that can be wrong, so this is ergonomics, not coverage.
- [ ] Publish kiko's own multi-arch image (buildx amd64+arm64) — only once there
      is a registry to push to; today the service is built from source via compose.
- [ ] OG image server-side cache + ETag/304 — now rendered per request with a 60s
      `Cache-Control` and the global rate limit; an LRU keyed by post id+status (or
      an `updatedAt` column) would skip the recompute and add conditional GET.
- [ ] Boot-time OG smoke render — surface a native-binary/libc mismatch at startup
      (non-fatal warning) instead of on the first `/og/posts/:id.png` request.
- [ ] Couple `*_LANGUAGE` to OG font coverage — validate the configured language
      against the bundled subset (Latin/Greek/Cyrillic), or add a Noto fallback for
      other scripts. Documented as a known limitation for now.
