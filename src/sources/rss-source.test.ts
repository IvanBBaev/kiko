import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { FeedValidators, FeedValidatorStore } from '../core/ports.js';
import { RssSource, safeIsoDate, stripHtml } from './rss-source.js';

describe('stripHtml', () => {
  it('removes tags and entities', () => {
    assert.equal(stripHtml('<p>Hello &amp; <b>world</b>&nbsp;!</p>'), 'Hello world !');
  });

  it('handles uppercase entities and collapses whitespace', () => {
    assert.equal(stripHtml('A &AMP; B\n\n  C'), 'A B C');
  });
});

describe('safeIsoDate', () => {
  it('parses a valid date to ISO', () => {
    assert.equal(safeIsoDate('2026-06-12T07:00:00Z'), '2026-06-12T07:00:00.000Z');
  });

  it('returns null for garbage input instead of throwing', () => {
    assert.equal(safeIsoDate('not a date'), null);
  });

  it('returns null for undefined/empty', () => {
    assert.equal(safeIsoDate(undefined), null);
    assert.equal(safeIsoDate(''), null);
  });
});

// -- RssSource.fetch (the network ingest path) --------------------------------
//
// safeFetch() inside fetch() validates the feed URL through the real DNS
// resolver (SSRF guard) before touching the network, so we point every feed at
// a public IP literal: `dns.promises.lookup` resolves a literal locally (no
// network DNS) and 93.184.216.34 is a public, non-blocked address. That leaves
// only globalThis.fetch to stub — exactly the seam this suite exercises.
const FEED_URL = 'https://93.184.216.34/feed';

const DEFAULT_OPTS = { maxAgeDays: 30, summaryMaxChars: 200, maxItems: 0 } as const;

/** A recording FeedValidatorStore so we can assert conditional-GET persistence. */
class FakeValidatorStore implements FeedValidatorStore {
  readonly sets: Array<{ feedUrl: string; validators: FeedValidators }> = [];
  seeded: FeedValidators | null = null;
  get(_feedUrl: string): Promise<FeedValidators | null> {
    return Promise.resolve(this.seeded);
  }
  set(feedUrl: string, validators: FeedValidators): Promise<void> {
    this.sets.push({ feedUrl, validators });
    return Promise.resolve();
  }
}

/** Build a Response the way safeFetch/RssSource consume it (text body + headers). */
function feedResponse(body: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  const status = init.status ?? 200;
  // 304 (and other null-body statuses) reject a non-null body in the WHATWG Response ctor.
  const nullBody = status === 204 || status === 205 || status === 304;
  return new Response(nullBody ? null : body, {
    status,
    headers: { 'content-type': 'application/rss+xml', ...(init.headers ?? {}) },
  });
}

function rss(items: string): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>${items}</channel></rss>`;
}

/** An <item> with a pubDate relative to now (ms offset), used for age/skew tests. */
function itemAt(title: string, url: string, offsetMs: number): string {
  const when = new Date(Date.now() + offsetMs).toUTCString();
  return `<item><title>${title}</title><link>${url}</link><pubDate>${when}</pubDate></item>`;
}

describe('RssSource.fetch', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** Install a fetch stub that records its calls and returns `response`. */
  function stubFetch(response: Response | (() => Response | Promise<Response>)): Array<{
    url: string;
    init: RequestInit;
  }> {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = ((input: string | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), init });
      return Promise.resolve(typeof response === 'function' ? response() : response);
    }) as typeof fetch;
    return calls;
  }

  it('maps a valid feed to NewsItems (titles/links/dates, source field, trimming)', async () => {
    const xml = rss(
      `<item><title>  Alpha  </title><link>  https://ex.com/a  </link>` +
        `<pubDate>Mon, 30 Jun 2025 10:00:00 GMT</pubDate>` +
        `<description>&lt;p&gt;A body &amp;amp; more&lt;/p&gt;</description></item>` +
        `<item><title>Beta</title><link>https://ex.com/b</link>` +
        `<pubDate>Tue, 01 Jul 2025 10:00:00 GMT</pubDate></item>` +
        // no title -> dropped
        `<item><link>https://ex.com/notitle</link></item>` +
        // no link -> dropped
        `<item><title>No link</title></item>`,
    );
    stubFetch(feedResponse(xml));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    // maxAgeDays large enough that the 2025 dates are inside the window.
    const items = await source.fetch({ maxAgeDays: 10_000, summaryMaxChars: 200, maxItems: 0 });

    assert.equal(items.length, 2, 'items missing title or link are dropped');
    assert.equal(items[0]!.source, 'ExampleFeed');
    assert.equal(items[0]!.title, 'Alpha', 'title is trimmed');
    assert.equal(items[0]!.url, 'https://ex.com/a', 'url is trimmed');
    assert.equal(items[0]!.publishedAt, '2025-06-30T10:00:00.000Z');
    assert.equal(items[0]!.summary, 'A body & more', 'HTML/entities stripped from summary');
    assert.equal(typeof items[0]!.contentHash, 'string');
    assert.ok(items[0]!.contentHash.length > 0);
    assert.equal(items[1]!.title, 'Beta');
    assert.equal(items[1]!.publishedAt, '2025-07-01T10:00:00.000Z');
    assert.equal(items[1]!.summary, null, 'no description -> null summary');
  });

  it('sends conditional-GET headers when a stored validator exists and returns [] on 304', async () => {
    const store = new FakeValidatorStore();
    store.seeded = { etag: 'W/"abc"', lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT' };
    const calls = stubFetch(feedResponse('', { status: 304 }));
    const source = new RssSource('ExampleFeed', FEED_URL, store);

    const items = await source.fetch(DEFAULT_OPTS);

    assert.deepEqual(items, [], '304 yields no items');
    assert.equal(calls.length, 1);
    const headers = calls[0]!.init.headers as Record<string, string>;
    assert.equal(headers['If-None-Match'], 'W/"abc"');
    assert.equal(headers['If-Modified-Since'], 'Wed, 21 Oct 2026 07:28:00 GMT');
    assert.equal(store.sets.length, 0, 'a 304 must not overwrite the stored validators');
  });

  it('omits conditional-GET headers when no validator is stored', async () => {
    const calls = stubFetch(feedResponse(rss('')));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    await source.fetch(DEFAULT_OPTS);

    const headers = calls[0]!.init.headers as Record<string, string>;
    assert.equal(headers['If-None-Match'], undefined);
    assert.equal(headers['If-Modified-Since'], undefined);
    assert.equal(headers['User-Agent'], 'kiko-news-aggregator/0.1 (+https://github.com/ivanbaev)');
  });

  it('persists response ETag/Last-Modified for the next conditional GET', async () => {
    const store = new FakeValidatorStore();
    stubFetch(
      feedResponse(rss(''), {
        headers: { etag: '"v9"', 'last-modified': 'Thu, 22 Oct 2026 07:28:00 GMT' },
      }),
    );
    const source = new RssSource('ExampleFeed', FEED_URL, store);

    await source.fetch(DEFAULT_OPTS);

    assert.equal(store.sets.length, 1);
    assert.equal(store.sets[0]!.feedUrl, FEED_URL);
    assert.deepEqual(store.sets[0]!.validators, {
      etag: '"v9"',
      lastModified: 'Thu, 22 Oct 2026 07:28:00 GMT',
    });
  });

  it('persists null validators when the response carries neither header', async () => {
    const store = new FakeValidatorStore();
    stubFetch(feedResponse(rss('')));
    const source = new RssSource('ExampleFeed', FEED_URL, store);

    await source.fetch(DEFAULT_OPTS);

    assert.deepEqual(store.sets[0]!.validators, { etag: null, lastModified: null });
  });

  it('throws (skips the source, never kills the batch) on a non-ok HTTP status', async () => {
    stubFetch(feedResponse('server error', { status: 500 }));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    await assert.rejects(source.fetch(DEFAULT_OPTS), /HTTP 500/);
  });

  it('propagates a network-level fetch rejection', async () => {
    globalThis.fetch = () => Promise.reject(new Error('ECONNRESET'));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    await assert.rejects(source.fetch(DEFAULT_OPTS), /ECONNRESET/);
  });

  it('propagates a parse error on malformed XML', async () => {
    stubFetch(feedResponse('<not-valid-xml'));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    await assert.rejects(source.fetch(DEFAULT_OPTS));
  });

  it('retries a malformed response with the last successfully parsed validators', async () => {
    const source = new RssSource('RetryFeed', 'https://93.184.216.34/retry-feed');
    const previous = { etag: '"good"', 'last-modified': 'Wed, 21 Oct 2026 07:28:00 GMT' };
    stubFetch(feedResponse(rss(''), { headers: previous }));
    await source.fetch(DEFAULT_OPTS);

    stubFetch(feedResponse('<not-valid-xml', { headers: { etag: '"broken"' } }));
    await assert.rejects(source.fetch(DEFAULT_OPTS));

    const calls = stubFetch(feedResponse(rss(itemAt('Recovered', 'https://ex.com/recovered', 0))));
    const items = await source.fetch(DEFAULT_OPTS);
    const headers = calls[0]!.init.headers as Record<string, string>;
    assert.equal(headers['If-None-Match'], previous.etag);
    assert.equal(headers['If-Modified-Since'], previous['last-modified']);
    assert.equal(items[0]?.title, 'Recovered');
  });

  it('treats clearly-future-dated items as undated (clock-skew guard) rather than dropping them', async () => {
    // +3h is beyond the 1h skew tolerance -> publishedAt nulled, item still kept.
    const xml = rss(itemAt('FromTheFuture', 'https://ex.com/future', 3 * 60 * 60 * 1000));
    stubFetch(feedResponse(xml));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    const items = await source.fetch(DEFAULT_OPTS);

    assert.equal(items.length, 1);
    assert.equal(items[0]!.title, 'FromTheFuture');
    assert.equal(items[0]!.publishedAt, null, 'future date is dropped to null, item is not led into the digest');
  });

  it('keeps an item dated within the 1h skew tolerance', async () => {
    const xml = rss(itemAt('SlightlyAhead', 'https://ex.com/skew', 30 * 60 * 1000));
    stubFetch(feedResponse(xml));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    const items = await source.fetch(DEFAULT_OPTS);

    assert.equal(items.length, 1);
    assert.ok(items[0]!.publishedAt, 'a date within skew tolerance is preserved');
  });

  it('filters out items older than the age cutoff but keeps fresh ones', async () => {
    const xml = rss(
      itemAt('Fresh', 'https://ex.com/fresh', -1 * 24 * 60 * 60 * 1000) + // 1 day old
        itemAt('Stale', 'https://ex.com/stale', -60 * 24 * 60 * 60 * 1000), // 60 days old
    );
    stubFetch(feedResponse(xml));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    const items = await source.fetch({ maxAgeDays: 30, summaryMaxChars: 200, maxItems: 0 });

    assert.deepEqual(
      items.map((i) => i.title),
      ['Fresh'],
      'the 60-day-old item is beyond the 30-day cutoff and dropped',
    );
  });

  it('skips unusable article links before they consume the feed cap', async () => {
    const links = [
      'data:text/plain,example',
      'mailto:news@example.test',
      'https://',
      'https://[broken',
      'https://reader@example.test/private',
      'https://example.test/a\nnext',
      'https://example.test/a b',
      'https://example.test/news?q=a%20b#part',
      'http://example.test/story',
    ];
    const xml = rss(links.map((link) => itemAt('Story', link, 0)).join(''));
    stubFetch(feedResponse(xml));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    const items = await source.fetch({ ...DEFAULT_OPTS, maxItems: 2 });

    assert.deepEqual(
      items.map((item) => item.url),
      links.slice(-2),
    );
  });

  it('caps the batch at maxItems and stops early', async () => {
    const xml = rss(
      itemAt('One', 'https://ex.com/1', -1000) +
        itemAt('Two', 'https://ex.com/2', -2000) +
        itemAt('Three', 'https://ex.com/3', -3000),
    );
    stubFetch(feedResponse(xml));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    const items = await source.fetch({ maxAgeDays: 30, summaryMaxChars: 200, maxItems: 2 });

    assert.equal(items.length, 2, 'MAX_ITEMS_PER_FETCH bound is enforced');
  });

  it('caps RSS summaries by code point', async () => {
    const xmlItems =
      '<item><title>Synthetic item</title><link>https://example.com/item</link><description>A😀BC</description></item>';
    stubFetch(feedResponse(rss(xmlItems)));
    const items = await new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore()).fetch({
      ...DEFAULT_OPTS,
      summaryMaxChars: 2,
    });
    assert.equal(items[0]?.summary, 'A😀');
  });

  it('truncates a summary to summaryMaxChars', async () => {
    const long = 'x'.repeat(500);
    const xml = rss(
      `<item><title>Long</title><link>https://ex.com/long</link><description>${long}</description></item>`,
    );
    stubFetch(feedResponse(xml));
    const source = new RssSource('ExampleFeed', FEED_URL, new FakeValidatorStore());

    const items = await source.fetch({ maxAgeDays: 30, summaryMaxChars: 50, maxItems: 0 });

    assert.equal(items[0]!.summary!.length, 50);
  });

  it('uses the default in-memory validator store when none is injected (round-trips 304)', async () => {
    // First call: 200 with an ETag -> stored in the process-lived default store.
    let call = 0;
    globalThis.fetch = ((_input: string | URL, init: RequestInit = {}) => {
      call++;
      if (call === 1) {
        return Promise.resolve(feedResponse(rss(''), { headers: { etag: '"default-store"' } }));
      }
      // Second call: assert the stored ETag came back as a conditional-GET header.
      const headers = init.headers as Record<string, string>;
      assert.equal(headers['If-None-Match'], '"default-store"', 'default store fed the ETag into the next request');
      return Promise.resolve(feedResponse('', { status: 304 }));
    }) as typeof fetch;

    // Distinct URL so this test's state does not collide with the shared default store.
    const source = new RssSource('DefaultStoreFeed', 'https://93.184.216.34/default-store-feed');

    const first = await source.fetch(DEFAULT_OPTS);
    assert.deepEqual(first, []);
    const second = await source.fetch(DEFAULT_OPTS);
    assert.deepEqual(second, [], '304 on the second poll');
  });
});
