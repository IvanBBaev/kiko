import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OgImageRenderer } from '../core/ports.js';
import type { OgCardData } from '../core/types.js';
import type { Post } from '../db/schema.js';
import { CachingOgRenderer, LruCache, Semaphore, ogCacheKey } from './caching-renderer.js';

const CARD: OgCardData = { title: 'T', summary: 'S', kind: 'site', sourceCount: 1, createdAt: '2026-01-01' };

/** A renderer that counts calls, so we can assert render-once behavior. */
class CountingRenderer implements OgImageRenderer {
  readonly name = 'counting';
  calls = 0;
  async render(_card: OgCardData): Promise<Buffer> {
    this.calls += 1;
    return Buffer.from(`png-${this.calls}`);
  }
}

function makePost(over: Partial<Post> = {}): Post {
  return {
    id: 1,
    kind: 'site',
    title: 'Title',
    slug: 'title',
    summary: 'Summary',
    body: 'body',
    itemIds: '[1]',
    sources: '[]',
    firstComment: null,
    hashtags: null,
    topics: null,
    model: 'm',
    promptVersion: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    status: 'published',
    createdAt: '2026-01-01',
    ...over,
  };
}

describe('LruCache', () => {
  it('evicts the least-recently-used entry past capacity', () => {
    const c = new LruCache<number>(2);
    c.set('a', 1);
    c.set('b', 2);
    c.get('a'); // 'a' is now most-recent, so 'b' should be evicted next
    c.set('c', 3);
    assert.equal(c.get('a'), 1);
    assert.equal(c.get('b'), undefined, 'b was the LRU entry and got evicted');
    assert.equal(c.get('c'), 3);
    assert.equal(c.size, 2);
  });

  it('a capacity of 0 stores nothing (disabled cache)', () => {
    const c = new LruCache<number>(0);
    c.set('a', 1);
    assert.equal(c.get('a'), undefined);
    assert.equal(c.size, 0);
  });
});

describe('Semaphore', () => {
  it('never exceeds the concurrency limit', async () => {
    const sem = new Semaphore(2);
    let active = 0;
    let peak = 0;
    const task = () =>
      sem.run(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
      });
    await Promise.all([task(), task(), task(), task(), task()]);
    assert.ok(peak <= 2, `peak concurrency ${peak} must not exceed 2`);
  });

  it('releases the slot even when the task throws', async () => {
    const sem = new Semaphore(1);
    await assert.rejects(sem.run(async () => Promise.reject(new Error('boom'))));
    // If the slot leaked, this second run would hang forever.
    const ok = await sem.run(async () => 'ok');
    assert.equal(ok, 'ok');
  });
});

describe('ogCacheKey', () => {
  it('changes when a render-relevant field changes', () => {
    const base = makePost();
    assert.equal(ogCacheKey(base), ogCacheKey(makePost()), 'identical posts share a key');
    assert.notEqual(ogCacheKey(base), ogCacheKey(makePost({ title: 'New title' })), 'title edit changes the key');
    assert.notEqual(ogCacheKey(base), ogCacheKey(makePost({ status: 'draft' })), 'status change changes the key');
    assert.notEqual(ogCacheKey(base), ogCacheKey(makePost({ id: 2 })), 'a different post has a different key');
  });
});

describe('CachingOgRenderer', () => {
  it('renders once per key and serves repeats from cache', async () => {
    const inner = new CountingRenderer();
    const renderer = new CachingOgRenderer(inner, { cacheSize: 8, concurrency: 2 });
    const a = await renderer.render('k1', CARD);
    const b = await renderer.render('k1', CARD);
    assert.equal(inner.calls, 1, 'the second request for an unchanged post is served from cache');
    assert.deepEqual(a, b);
  });

  it('re-renders when the cache key changes (post edited/republished)', async () => {
    const inner = new CountingRenderer();
    const renderer = new CachingOgRenderer(inner, { cacheSize: 8, concurrency: 2 });
    await renderer.render(ogCacheKey(makePost()), CARD);
    await renderer.render(ogCacheKey(makePost({ title: 'Edited' })), CARD);
    assert.equal(inner.calls, 2, 'a changed key forces a fresh render');
  });

  it('with cacheSize 0 always re-renders (cache disabled)', async () => {
    const inner = new CountingRenderer();
    const renderer = new CachingOgRenderer(inner, { cacheSize: 0, concurrency: 2 });
    await renderer.render('k', CARD);
    await renderer.render('k', CARD);
    assert.equal(inner.calls, 2);
  });
});
