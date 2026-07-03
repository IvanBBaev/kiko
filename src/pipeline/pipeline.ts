import { chunk } from '../core/chunk.js';
import { findInvalidCitations } from '../core/citations.js';
import { clusterItemIds, clusterItems } from '../core/cluster.js';
import { parseJsonArray } from '../core/json.js';
import { pool } from '../core/pool.js';
import type { DigestSynthesizer, NewsSource, PostGenerator } from '../core/ports.js';
import type { FetchedItem, PostSourceRef, StoryCluster, SynthesisOutcome, UsageTotals } from '../core/types.js';
import type { NewsRepository } from '../db/news-repository.js';
import type { PostsRepository } from '../db/posts-repository.js';
import type { RunsRepository } from '../db/runs-repository.js';
import { estimateSynthesisInputTokens } from '../llm/synthesizer.js';
import { log } from '../log.js';
import { notify } from '../notify.js';

const ZERO_USAGE: UsageTotals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

// Approximate Claude Opus 4.8 list prices, US dollars per 1M tokens. Used only to
// log an estimated cost per run for operator visibility (no DB column, no billing
// authority) — tune these if the model or pricing changes.
const USD_PER_MTOK_INPUT = 5.0;
const USD_PER_MTOK_OUTPUT = 25.0;

/** Rough USD cost of a run's token usage, from the per-MTok rate constants above. */
function estimateRunCostUsd(inputTokens: number, outputTokens: number): number {
  return (inputTokens / 1_000_000) * USD_PER_MTOK_INPUT + (outputTokens / 1_000_000) * USD_PER_MTOK_OUTPUT;
}

// How many feeds' worth of items accumulate before a flush to the DB. Bounds peak
// ingest memory to O(one batch of feeds) instead of O(all items across the whole
// registry), trading a small fetch-parallelism tail at each batch boundary for a
// bounded footprint as the source registry scales toward 1500+ feeds.
const INGEST_SOURCE_BATCH = 50;

export interface PipelineOptions {
  maxItemAgeDays: number;
  maxItemsPerDigest: number;
  minItemsPerDigest: number;
  itemSummaryMaxChars: number;
  /** Max feeds fetched concurrently — bounds load when there are many sources. */
  fetchConcurrency: number;
  /** Per-feed hard cap on items returned from a single fetch (0 = unbounded). */
  maxItemsPerFetch: number;
  /** Candidate pool = maxItemsPerDigest × this; a wider recency window so the
   *  cluster/LLM editorial pick sees more of the day across many sources. */
  candidatePoolMultiplier: number;
  /** none = ingest only (no LLM) | anthropic = synthesize via the Anthropic API. */
  synthesisMode: 'none' | 'anthropic';
  model: string;
  /** Skip the run if the estimated synthesis input tokens exceed this. 0 disables. */
  maxInputTokens: number;
  /** Skip the run if tokens spent in the last 24h already reach this. 0 disables. */
  dailyTokenBudget: number;
}

/** A source to fetch plus the registry id used to record its health. */
export interface SourceHandle {
  id: number;
  source: NewsSource;
}

export interface PipelineDeps {
  /** Resolve the current enabled sources at run time (data-driven, not static). */
  listSources: () => Promise<SourceHandle[]>;
  /** Report a source's fetch outcome so the registry can track health/auto-disable. */
  onSourceResult: (id: number, ok: boolean, error?: string) => Promise<void>;
  synthesizer: DigestSynthesizer;
  generators: PostGenerator[];
  newsRepo: NewsRepository;
  postsRepo: PostsRepository;
  runsRepo: RunsRepository;
  options: PipelineOptions;
}

export interface PipelineResult {
  runId: number;
  /** ok = all generators succeeded; partial = at least one did; skipped = not enough new stories */
  status: 'ok' | 'partial' | 'skipped';
  itemsFetched: number;
  itemsNew: number;
  postsCreated: number;
}

export interface RunHooks {
  /**
   * Called once the run row is reserved (after the concurrency guard passes),
   * before ingest/synthesis. Lets a fire-and-forget trigger hand the runId back
   * to its caller — see `Pipeline.trigger`.
   */
  onRunId?: (runId: number) => void;
}

/**
 * Orchestrates: ingest → cluster → synthesize → generate posts → mark digested.
 * All collaborators are injected ports — swap sources, the synthesizer, or
 * output channels without touching this class.
 */
export class Pipeline {
  private running = false;

  constructor(private readonly deps: PipelineDeps) {}

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Fetch every enabled source (failures are skipped, not fatal) and store new
   * items. Sources are resolved at run time from the registry and fetched with
   * bounded concurrency; each source's outcome is reported back so the registry
   * can track health and auto-disable dead feeds.
   */
  async ingest(): Promise<{ itemsFetched: number; itemsNew: number }> {
    const { listSources, onSourceResult, newsRepo, options } = this.deps;
    const handles = await listSources();
    // Distinguish "nothing configured" from "nothing new": an empty enabled set
    // (never seeded, or every source auto-disabled by a mass outage) otherwise
    // looks identical to a quiet news day, and the run just skips forever.
    if (handles.length === 0) {
      log.warn('ingest: no enabled sources — run "npm run sources:seed" or "npm run sources -- enable all"');
    }

    // Fetch → insert in bounded batches of feeds so peak memory is O(one batch),
    // not O(all items across the whole registry), as the source set scales up.
    let itemsFetched = 0;
    let itemsNew = 0;
    for (const group of chunk(handles, INGEST_SOURCE_BATCH)) {
      const batch: FetchedItem[] = [];

      await pool(group, options.fetchConcurrency, async ({ id, source }) => {
        try {
          const items = await source.fetch({
            maxAgeDays: options.maxItemAgeDays,
            summaryMaxChars: options.itemSummaryMaxChars,
            maxItems: options.maxItemsPerFetch,
          });
          // Append per-item (not `push(...items)`): a feed returning very many
          // items would blow the argument-count limit with a spread.
          for (const item of items) batch.push(item);
          await onSourceResult(id, true);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          log.warn({ source: source.name, reason: message }, 'news source failed');
          await onSourceResult(id, false, message);
        }
      });

      itemsFetched += batch.length;
      itemsNew += await newsRepo.insertNew(batch);
    }

    return { itemsFetched, itemsNew };
  }

  /**
   * Full run. Concurrency-guarded so the cron trigger and the manual API
   * trigger can't overlap.
   *
   * Failure semantics: the synthesis call is the expensive artifact. After the
   * first post is persisted, items are marked digested — a later generator
   * failure yields a 'partial' run instead of re-running synthesis (and paying
   * for it twice) on the next cycle.
   */
  async run(hooks: RunHooks = {}): Promise<PipelineResult> {
    if (this.running) {
      throw new Error('Pipeline is already running');
    }

    const { synthesizer, generators, newsRepo, postsRepo, runsRepo, options } = this.deps;
    this.running = true;

    const runId = await runsRepo.start();
    // Surface the reserved id before the (minutes-long) synthesis work, so a
    // detached trigger can return it to its caller for polling.
    hooks.onRunId?.(runId);
    log.info({ runId, mode: options.synthesisMode }, 'pipeline run started');

    // Hoisted so the error path can record what the run already did/paid.
    let itemsFetched = 0;
    let itemsNew = 0;
    let synthesisUsage: UsageTotals | null = null;

    try {
      // 1. Ingest
      ({ itemsFetched, itemsNew } = await this.ingest());

      // SYNTHESIS_MODE=none: stop before any LLM call. Items stay 'new' and are
      // served raw via /api/news; no digest is produced. Reuses ingest() above.
      if (options.synthesisMode === 'none') {
        await runsRepo.finish(runId, { status: 'skipped', itemsFetched, itemsNew });
        log.info({ runId, itemsNew }, 'pipeline run: synthesis disabled (mode=none), ingest only');
        return { runId, status: 'skipped', itemsFetched, itemsNew, postsCreated: 0 };
      }

      // 2. Select candidatePoolMultiplier × the digest cap — clustering
      // compresses multi-source coverage, so more stories fit the same budget.
      // Stories cut by the cap stay 'new' and roll over to the next run.
      const pending = await newsRepo.selectPending(options.maxItemsPerDigest * options.candidatePoolMultiplier);
      const clusters = clusterItems(pending).slice(0, options.maxItemsPerDigest);

      // Token guard: a digest from 1-2 stories isn't worth an Opus call.
      if (clusters.length < options.minItemsPerDigest) {
        await runsRepo.finish(runId, { status: 'skipped', itemsFetched, itemsNew });
        log.info({ runId, clusters: clusters.length }, 'pipeline run skipped — not enough new stories');
        return { runId, status: 'skipped', itemsFetched, itemsNew, postsCreated: 0 };
      }

      // Spend guard 1 — input-token bound: skip before paying if the assembled
      // prompt would be pathologically large (huge source day / long summaries).
      // Estimated locally; no count_tokens round-trip.
      if (options.maxInputTokens > 0) {
        const estimatedInput = estimateSynthesisInputTokens(clusters);
        if (estimatedInput > options.maxInputTokens) {
          await runsRepo.finish(runId, { status: 'skipped', itemsFetched, itemsNew });
          log.warn(
            { runId, estimatedInput, maxInputTokens: options.maxInputTokens, clusters: clusters.length },
            'pipeline run skipped — estimated synthesis input exceeds LLM_MAX_INPUT_TOKENS',
          );
          return { runId, status: 'skipped', itemsFetched, itemsNew, postsCreated: 0 };
        }
      }

      // Spend guard 2 — daily budget circuit breaker: skip if the last 24h of
      // runs already spent the budget. Gates on already-spent tokens (not a
      // prediction of this run), so a stuck cron/retry storm can't keep billing.
      if (options.dailyTokenBudget > 0) {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const spent = await runsRepo.tokensUsedSince(since);
        if (spent >= options.dailyTokenBudget) {
          await runsRepo.finish(runId, { status: 'skipped', itemsFetched, itemsNew });
          log.warn(
            { runId, spent, dailyTokenBudget: options.dailyTokenBudget, since },
            'pipeline run skipped — 24h token budget reached (LLM_DAILY_TOKEN_BUDGET)',
          );
          return { runId, status: 'skipped', itemsFetched, itemsNew, postsCreated: 0 };
        }
      }

      // 3. Synthesize the digest (the expensive call)
      const synthesis = await synthesizer.synthesize(clusters);
      synthesisUsage = synthesis.usage;

      // Deterministic citation check — every [n] must point at a real story.
      const invalidRefs = findInvalidCitations(synthesis.post.body, clusters.length);
      if (invalidRefs.length > 0) {
        log.warn({ runId, invalidRefs }, 'digest body references nonexistent sources');
      }

      const itemIds = clusterItemIds(clusters);
      const sourceRefs: PostSourceRef[] = clusters.map((c, i) => ({
        n: i + 1,
        title: c.primary.title,
        url: c.primary.url,
        source: c.primary.source,
        alsoCoveredBy: c.duplicates.map((d) => d.source),
      }));

      // The 'site' post IS the canonical digest; the synthesis usage is attributed
      // to it. Secondary channels (LinkedIn, …) derive from it. The synthesis is
      // already paid, so its cost is the run's baseline regardless of what fails.
      const primary = generators.find((g) => g.kind === 'site') ?? generators[0];
      if (!primary) throw new Error('no post generators registered');

      let inputTokens = synthesis.usage.inputTokens;
      let outputTokens = synthesis.usage.outputTokens;
      let cacheReadTokens = synthesis.usage.cacheReadTokens;
      let cacheWriteTokens = synthesis.usage.cacheWriteTokens;

      // 4a. Persist the canonical digest AND mark items digested atomically. If
      // it fails, items stay 'new' and the whole digest is retried next run —
      // we never mark digested without the digest itself durably stored.
      try {
        const sitePost = await primary.generate(synthesis, clusters);
        // Invalid citations shouldn't reach readers: commit as 'needs_review' so
        // the digest is machine-flagged and stays out of public (published-only)
        // reads until an operator checks it — rather than silently going live.
        // A generator may also self-flag needsReview for a channel-specific guard.
        const commitStatus = invalidRefs.length > 0 || sitePost.needsReview ? 'needs_review' : undefined;
        await postsRepo.commitDigest(sitePost, { itemIds, sources: sourceRefs, model: options.model }, commitStatus);
      } catch (err) {
        throw new Error(`${primary.kind}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }

      // 4b. Secondary output channels — best-effort; a failure yields 'partial'
      // but never re-runs synthesis (the digest is already committed).
      let postsCreated = 1;
      let firstError: string | null = null;
      for (const generator of generators) {
        if (generator === primary) continue;
        try {
          const post = await generator.generate(synthesis, clusters);
          const insertStatus = post.needsReview ? 'needs_review' : undefined;
          await postsRepo.insert(post, { itemIds, sources: sourceRefs, model: options.model }, insertStatus);
          postsCreated++;
          inputTokens += post.usage.inputTokens;
          outputTokens += post.usage.outputTokens;
          cacheReadTokens += post.usage.cacheReadTokens;
          cacheWriteTokens += post.usage.cacheWriteTokens;
        } catch (err) {
          firstError ??= `${generator.kind}: ${err instanceof Error ? err.message : String(err)}`;
          log.error({ err, generator: generator.kind }, 'post generator failed');
        }
      }

      const status = firstError ? 'partial' : 'ok';
      await runsRepo.finish(runId, {
        status,
        itemsFetched,
        itemsNew,
        postsCreated,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        error: firstError,
      });
      // Approximate USD cost for operator visibility — logged only, not stored.
      const estimatedCostUsd = Number(estimateRunCostUsd(inputTokens, outputTokens).toFixed(4));
      log.info(
        { runId, status, postsCreated, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, estimatedCostUsd },
        'pipeline run finished',
      );
      if (status === 'partial') notify('run.partial', { runId, error: firstError });
      return { runId, status, itemsFetched, itemsNew, postsCreated };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Record what the run already did and paid (a successful-but-unpersisted
      // synthesis is real spend that must stay visible), so the error row isn't
      // a bare 0/0 that hides a billed Opus call.
      await runsRepo.finish(runId, {
        status: 'error',
        itemsFetched,
        itemsNew,
        error: message,
        ...(synthesisUsage
          ? {
              inputTokens: synthesisUsage.inputTokens,
              outputTokens: synthesisUsage.outputTokens,
              cacheReadTokens: synthesisUsage.cacheReadTokens,
              cacheWriteTokens: synthesisUsage.cacheWriteTokens,
            }
          : {}),
      });
      notify('run.error', { runId, error: message });
      throw err;
    } finally {
      this.running = false;
    }
  }

  /**
   * Start a run in the background and resolve with its runId as soon as the run
   * row is reserved — before the minutes-long synthesis completes. An HTTP
   * trigger can therefore return the id in its 202 for the caller to poll via
   * `/api/runs/:id`. The heavy work keeps running detached; a failure after the
   * run starts goes to `onError`, while a failure to start at all (e.g. a
   * concurrent run already holds the guard) rejects this promise.
   */
  async trigger(onError: (err: unknown) => void): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      let reserved = false;
      this.run({
        onRunId: (runId) => {
          reserved = true;
          resolve(runId);
        },
      }).catch((err: unknown) => {
        if (reserved) onError(err);
        // Reject only ever fires before reservation (the run lock threw). Normalize
        // to an Error so the promise's rejection reason is always well-typed.
        else reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  /**
   * Re-run a single output channel from an already-synthesized site post —
   * cheap call, no new synthesis. Returns the new post id, or null when the
   * source post doesn't exist or isn't a site digest.
   */
  async regenerate(sitePostId: number, kind = 'linkedin'): Promise<number | null> {
    const { postsRepo, generators, options } = this.deps;

    // Regeneration derives a secondary channel FROM the digest; regenerating the
    // 'site' digest itself would just duplicate it (and race the unique slug).
    if (kind === 'site') {
      throw new Error('Cannot regenerate kind "site" — it is the canonical digest, not a derived channel');
    }

    const source = await postsRepo.findById(sitePostId);
    if (!source || source.kind !== 'site') return null;

    const generator = generators.find((g) => g.kind === kind);
    if (!generator) {
      throw new Error(`No generator registered for kind "${kind}"`);
    }

    const sourceRefs: PostSourceRef[] = parseJsonArray<PostSourceRef>(source.sources, []);
    // Reconstruct minimal clusters from the stored citation refs — generators
    // only need title/url/source of each story's primary item.
    const clusters: StoryCluster[] = sourceRefs.map((ref) => ({
      primary: {
        id: 0,
        source: ref.source,
        title: ref.title,
        url: ref.url,
        summary: null,
        contentHash: '',
        publishedAt: null,
        fetchedAt: '',
        status: 'digested',
      },
      duplicates: [],
    }));

    const synthesis: SynthesisOutcome = {
      post: {
        title: source.title ?? '',
        slug: source.slug ?? '',
        summary: source.summary ?? '',
        body: source.body,
        topics: parseJsonArray<string>(source.topics, []),
      },
      usage: ZERO_USAGE,
      promptVersion: source.promptVersion,
    };

    const post = await generator.generate(synthesis, clusters);
    const newId = await postsRepo.insert(post, {
      itemIds: parseJsonArray<number>(source.itemIds, []),
      sources: sourceRefs,
      model: options.model,
    });
    log.info({ sitePostId, kind, newId }, 'post regenerated');
    return newId;
  }
}
