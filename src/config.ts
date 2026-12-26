// Load .env if present (Node >= 20.12)
try {
  process.loadEnvFile();
} catch {
  // no .env file — rely on the real environment
}

/**
 * Strict integer env parsing: a present-but-invalid value is a config error, not
 * a silent default. Rejects non-integers, anything below `min` (default 0), and —
 * when `max` is given — anything above it, so a fat-fingered value fails fast at
 * boot instead of spawning a resource storm. Every numeric knob here is a
 * non-negative count/limit/port. An unset/empty value returns `fallback` without
 * range-checking — fallbacks are trusted constants.
 */
export function int(name: string, value: string | undefined, fallback: number, min = 0, max?: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) {
    throw new Error(`Invalid ${name}: "${value}" is not an integer`);
  }
  if (n < min) {
    throw new Error(`Invalid ${name}: ${n} is below the minimum ${min}`);
  }
  if (max !== undefined && n > max) {
    throw new Error(`Invalid ${name}: ${n} is above the maximum ${max}`);
  }
  return n;
}

const TRUE_VALUES = new Set(['true', '1', 'yes', 'on']);
const FALSE_VALUES = new Set(['false', '0', 'no', 'off']);

/**
 * Strict boolean env parsing: recognized truthy/falsy spellings only (case-
 * insensitive). An unrecognized value (e.g. "TRUE" once was, "maybe") is a config
 * error rather than a silent `false` that disables a feature the operator meant on.
 */
export function bool(name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  const v = value.trim().toLowerCase();
  if (TRUE_VALUES.has(v)) return true;
  if (FALSE_VALUES.has(v)) return false;
  throw new Error(`Invalid ${name}: "${value}" is not a boolean (use true/false/1/0/yes/no/on/off)`);
}

/**
 * Strict enum env parsing: the value must be one of `allowed`, else a config
 * error at boot rather than a confusing failure later (e.g. an invalid log level
 * reaching pino, or an effort the model API rejects mid-run).
 */
export function oneOf<T extends string>(
  name: string,
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  if (value === undefined || value === '') return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`Invalid ${name}: "${value}" — expected one of: ${allowed.join(', ')}`);
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const effort = oneOf('LLM_EFFORT', process.env.LLM_EFFORT, EFFORTS, 'high');

/**
 * How the pipeline turns clustered stories into a digest:
 * - `none`      — ingest only; serve raw items via /api/news. Zero LLM, zero cost.
 * - `anthropic` — synthesize via the Anthropic API (the current llm/ layer).
 */
export type SynthesisMode = 'none' | 'anthropic';
const SYNTHESIS_MODES = ['none', 'anthropic'] as const;

const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const;

const baseLanguage = process.env.POSTS_LANGUAGE ?? 'en';

export const config = {
  port: int('PORT', process.env.PORT, 3000, 1),
  // Bind address for the HTTP listener. Defaults to all interfaces (0.0.0.0) for
  // container/hosted use; set HOST=127.0.0.1 to bind loopback only, which is the
  // supported way to run token-less locally (a public bind without API_TOKEN is
  // refused at boot — see assertAuthConfig).
  host: process.env.HOST?.trim() || '0.0.0.0',
  dbPath: process.env.DB_PATH ?? './data/kiko.db',
  logLevel: oneOf('LOG_LEVEL', process.env.LOG_LEVEL, LOG_LEVELS, 'info'),

  /** When set, mutating endpoints require "Authorization: Bearer <token>". */
  apiToken: process.env.API_TOKEN || null,

  /** Comma-separated allowed origins for CORS; unset = allow any origin. */
  corsOrigins: process.env.CORS_ORIGINS ? process.env.CORS_ORIGINS.split(',').map((s) => s.trim()) : true,

  /** Max requests per minute per client IP. */
  rateLimitMax: int('RATE_LIMIT_MAX', process.env.RATE_LIMIT_MAX, 120),

  /** Trust X-Forwarded-* — enable only when actually behind a reverse proxy. */
  trustProxy: bool('TRUST_PROXY', process.env.TRUST_PROXY, false),

  /** When set, run failures and published posts are POSTed here as JSON events. */
  webhookUrl: process.env.WEBHOOK_URL || null,

  /** Public site base URL — used for links in /feed.xml. */
  publicSiteUrl: (process.env.PUBLIC_SITE_URL ?? '').replace(/\/$/, '') || null,

  /**
   * Disclosure text attached to every published artifact (API, feed, meta). The
   * content is AI-generated, which must be labelled — EU AI Act Art. 50 and the
   * synthetic-media rules of platforms like LinkedIn. Operator-overridable for
   * wording/localization, but always present.
   */
  // `||` (not `??`) so AI_DISCLOSURE="" also falls back — the label is never empty.
  aiDisclosure: process.env.AI_DISCLOSURE || 'AI-generated from cited sources and reviewed before publishing.',

  pipeline: {
    /** none = ingest only (no LLM) | anthropic = synthesize via the Anthropic API. */
    synthesisMode: oneOf('SYNTHESIS_MODE', process.env.SYNTHESIS_MODE, SYNTHESIS_MODES, 'anthropic'),
    cron: process.env.PIPELINE_CRON ?? '0 7 * * *',
    /** IANA timezone for the cron schedule; defaults to server-local time. */
    timezone: process.env.PIPELINE_TZ || null,
    scheduleEnabled: bool('PIPELINE_SCHEDULE_ENABLED', process.env.PIPELINE_SCHEDULE_ENABLED, true),
    /** Run on boot if the last run is older than this (hours). 0 disables catch-up. */
    catchUpHours: int('CATCH_UP_HOURS', process.env.CATCH_UP_HOURS, 26),
    maxItemAgeDays: int('MAX_ITEM_AGE_DAYS', process.env.MAX_ITEM_AGE_DAYS, 3, 1),
    maxItemsPerDigest: int('MAX_ITEMS_PER_DIGEST', process.env.MAX_ITEMS_PER_DIGEST, 15, 1),
    minItemsPerDigest: int('MIN_ITEMS_PER_DIGEST', process.env.MIN_ITEMS_PER_DIGEST, 3, 1),
    itemSummaryMaxChars: int('ITEM_SUMMARY_MAX_CHARS', process.env.ITEM_SUMMARY_MAX_CHARS, 400, 1),
    /** Per-feed hard cap on items returned from one fetch — guards one broken/hostile
     *  feed from dominating an ingest batch. 0 = unbounded. */
    maxItemsPerFetch: int('MAX_ITEMS_PER_FETCH', process.env.MAX_ITEMS_PER_FETCH, 300, 1),
    /** Max feeds fetched at once — bounds load across a large source set. Ceiling 64
     *  is a fat-finger guard (not an exact limit) against a resource storm. */
    fetchConcurrency: int('FETCH_CONCURRENCY', process.env.FETCH_CONCURRENCY, 24, 1, 64),
    /** Consecutive fetch failures before a source is auto-disabled. */
    sourceDisableThreshold: int('SOURCE_DISABLE_THRESHOLD', process.env.SOURCE_DISABLE_THRESHOLD, 10, 1),
    /** Candidate pool = MAX_ITEMS_PER_DIGEST × this (wider window at many sources). */
    candidatePoolMultiplier: int('CANDIDATE_POOL_MULTIPLIER', process.env.CANDIDATE_POOL_MULTIPLIER, 4, 1),
  },

  events: {
    /**
     * Retention window (days) for `post_events`. A daily cron deletes rows older
     * than this, bounding the unbounded public write endpoint so the table can't
     * grow forever. 0 disables the sweep (keep everything).
     */
    retentionDays: int('EVENTS_RETENTION_DAYS', process.env.EVENTS_RETENTION_DAYS, 90),
    /**
     * Per-minute rate limit for the public POST events endpoint, per client IP —
     * a tighter cap than the global limiter so telemetry writes can't be used to
     * amplify DB load. 0 falls back to the global RATE_LIMIT_MAX.
     */
    rateLimitMax: int('EVENTS_RATE_LIMIT_MAX', process.env.EVENTS_RATE_LIMIT_MAX, 30),
  },

  news: {
    /**
     * Retention window (days) for `news_items`. A daily cron deletes dated items
     * published and fetched before it. Must exceed MAX_ITEM_AGE_DAYS (checked
     * below). 0 (the default) keeps everything, so an upgrade never deletes data.
     */
    retentionDays: int('NEWS_RETENTION_DAYS', process.env.NEWS_RETENTION_DAYS, 0),
  },

  og: {
    /** LRU capacity for rendered OG PNGs (keyed by post id + version). 0 disables. */
    cacheSize: int('OG_CACHE_SIZE', process.env.OG_CACHE_SIZE, 256),
    /** Max concurrent satori/resvg renders — a CPU semaphore so a burst of cache
     *  misses can't pin every core. Below 1 is meaningless, so min 1. */
    renderConcurrency: int('OG_RENDER_CONCURRENCY', process.env.OG_RENDER_CONCURRENCY, 4, 1),
    /** Per-minute rate limit for the OG render route, per client IP. 0 → global. */
    rateLimitMax: int('OG_RATE_LIMIT_MAX', process.env.OG_RATE_LIMIT_MAX, 60),
  },

  llm: {
    model: process.env.ANTHROPIC_MODEL ?? 'claude-opus-4-8',
    effort,
    // Adaptive-thinking tokens count toward max_tokens — keep generous headroom.
    // Ceiling 64000 is a fat-finger guard (not an exact API limit), min stays 0.
    maxOutputTokens: int('LLM_MAX_OUTPUT_TOKENS', process.env.LLM_MAX_OUTPUT_TOKENS, 16000, 0, 64000),
    /**
     * Pre-flight guard: skip the run (no API call) if the *estimated* input
     * tokens of the assembled synthesis prompt exceed this. Guards against a
     * pathological day (huge source set / very long summaries) burning a giant
     * input bill. Estimated locally (~chars/4), so keep some slack over the real
     * count. 0 disables the check.
     */
    maxInputTokens: int('LLM_MAX_INPUT_TOKENS', process.env.LLM_MAX_INPUT_TOKENS, 30_000),
    /**
     * Rolling-24h token budget across runs (input + output). Before synthesizing,
     * if tokens already spent in the last 24h reach this, the run is skipped — a
     * circuit breaker against a stuck cron / retry storm draining the account.
     * 0 disables the check.
     */
    dailyTokenBudget: int('LLM_DAILY_TOKEN_BUDGET', process.env.LLM_DAILY_TOKEN_BUDGET, 200_000),
    /** Per-request timeout; synthesis with adaptive thinking can run minutes. */
    timeoutMs: int('LLM_TIMEOUT_MS', process.env.LLM_TIMEOUT_MS, 600_000),
    maxRetries: int('LLM_MAX_RETRIES', process.env.LLM_MAX_RETRIES, 3),
  },

  /** Output language per channel; falls back to POSTS_LANGUAGE, then English. */
  languages: {
    site: process.env.SITE_LANGUAGE ?? baseLanguage,
    linkedin: process.env.LINKEDIN_LANGUAGE ?? baseLanguage,
  },
} as const;

// Deleting an item forgets that it was seen. A window inside the ingest age limit
// would let the feeds hand the same item back as new, and digest it twice.
if (config.news.retentionDays > 0 && config.news.retentionDays <= config.pipeline.maxItemAgeDays) {
  throw new Error(
    `Invalid config: NEWS_RETENTION_DAYS (${config.news.retentionDays}) must be greater than MAX_ITEM_AGE_DAYS (${config.pipeline.maxItemAgeDays}), or 0 to keep everything`,
  );
}

// A digest needs at least min stories before it's worth synthesizing, so the
// min must not exceed the max — otherwise every run silently skips.
if (config.pipeline.minItemsPerDigest > config.pipeline.maxItemsPerDigest) {
  throw new Error(
    `Invalid config: MIN_ITEMS_PER_DIGEST (${config.pipeline.minItemsPerDigest}) > MAX_ITEMS_PER_DIGEST (${config.pipeline.maxItemsPerDigest})`,
  );
}
