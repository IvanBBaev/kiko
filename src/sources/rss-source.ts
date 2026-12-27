import Parser from 'rss-parser';
import { contentHash } from '../core/dedupe.js';
import type { FeedValidators, FeedValidatorStore, FetchOptions, NewsSource } from '../core/ports.js';
import type { FetchedItem } from '../core/types.js';
import { truncateCodePoints } from '../core/text.js';
import { safeFetch } from '../core/url.js';
import { log } from '../log.js';

export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-zA-Z#0-9]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Feed dates are untrusted input — an invalid one must not throw mid-run. */
export function safeIsoDate(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// Article links are printed verbatim in citations. Validate locally without fetching them.
function isArticleLink(raw: string): boolean {
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\s\\<>]/u.test(raw)) return false;
  try {
    const url = new URL(raw);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

// Identifiable UA — some publishers throttle or block unknown/default bots.
const USER_AGENT = 'kiko-news-aggregator/0.1 (+https://github.com/ivanbaev)';

const parser = new Parser();

/** Default conditional-GET state: process-lived in-memory map. */
class InMemoryValidatorStore implements FeedValidatorStore {
  private readonly map = new Map<string, FeedValidators>();
  get(feedUrl: string): Promise<FeedValidators | null> {
    return Promise.resolve(this.map.get(feedUrl) ?? null);
  }
  set(feedUrl: string, validators: FeedValidators): Promise<void> {
    this.map.set(feedUrl, validators);
    return Promise.resolve();
  }
}

const defaultStore = new InMemoryValidatorStore();

/** RSS/Atom feed source — the default NewsSource implementation. */
export class RssSource implements NewsSource {
  constructor(
    readonly name: string,
    private readonly feedUrl: string,
    /** Conditional-GET validators (RSS polling etiquette: ETag/If-Modified-Since → 304). */
    private readonly validatorStore: FeedValidatorStore = defaultStore,
  ) {}

  async fetch({ maxAgeDays, summaryMaxChars, maxItems }: FetchOptions): Promise<FetchedItem[]> {
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
    };
    const validators = await this.validatorStore.get(this.feedUrl);
    if (validators?.etag) headers['If-None-Match'] = validators.etag;
    if (validators?.lastModified) headers['If-Modified-Since'] = validators.lastModified;

    // SSRF guard: validate the feed URL and re-validate every redirect hop
    // (safeFetch follows redirects manually), so neither the URL nor a
    // Location header can point us at loopback/private/metadata addresses.
    const response = await safeFetch(this.feedUrl, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });

    if (response.status === 304) {
      log.debug({ source: this.name }, 'feed not modified (304)');
      return [];
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${this.feedUrl}`);
    }

    const feed = await parser.parseString(await response.text());
    const now = Date.now();
    const cutoff = now - maxAgeDays * 24 * 60 * 60 * 1000;
    const futureSkew = now + 60 * 60 * 1000; // tolerate 1h of clock skew
    const items: FetchedItem[] = [];

    for (const item of feed.items ?? []) {
      // Per-feed safety bound: one hostile/broken feed must not inflate the batch
      // without limit. Best-effort (feed order is not guaranteed sorted).
      if (maxItems > 0 && items.length >= maxItems) {
        log.warn({ source: this.name, cap: maxItems }, 'feed truncated at MAX_ITEMS_PER_FETCH');
        break;
      }

      const title = item.title?.trim();
      const url = item.link?.trim();
      if (!title || !url || !isArticleLink(url)) continue;

      let publishedAt = safeIsoDate(item.isoDate) ?? safeIsoDate(item.pubDate);
      // A future-dated item would otherwise sort first and lead the digest as
      // citation [1]. Treat clearly-future dates as undated (ordering then falls
      // back to fetch time) rather than letting bad data dominate.
      if (publishedAt && new Date(publishedAt).getTime() > futureSkew) publishedAt = null;
      if (publishedAt && new Date(publishedAt).getTime() < cutoff) continue;

      const rawSummary = item.contentSnippet ?? item.content ?? '';
      const summary = truncateCodePoints(stripHtml(rawSummary), summaryMaxChars) || null;

      items.push({
        source: this.name,
        title,
        url,
        summary,
        contentHash: contentHash(title, url),
        publishedAt,
      });
    }
    // A failed read or parse must not turn the next poll into a 304 for unseen items.
    await this.validatorStore.set(this.feedUrl, {
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
    });
    return items;
  }
}
