process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { FeedValidatorsRepository } = await import('./feed-validators-repository.js');
const repo = new FeedValidatorsRepository();

describe('FeedValidatorsRepository', () => {
  it('returns null for a feed it has never seen', async () => {
    assert.equal(await repo.get('https://unknown.example/feed'), null);
  });

  it('stores validators and reads them back', async () => {
    await repo.set('https://a.example/feed', {
      etag: 'W/"abc"',
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    });
    assert.deepEqual(await repo.get('https://a.example/feed'), {
      etag: 'W/"abc"',
      lastModified: 'Wed, 21 Oct 2026 07:28:00 GMT',
    });
  });

  it('upserts in place on a repeat set for the same feed url', async () => {
    await repo.set('https://b.example/feed', { etag: '"v1"', lastModified: null });
    await repo.set('https://b.example/feed', { etag: '"v2"', lastModified: 'Thu, 22 Oct 2026 07:28:00 GMT' });
    assert.deepEqual(await repo.get('https://b.example/feed'), {
      etag: '"v2"',
      lastModified: 'Thu, 22 Oct 2026 07:28:00 GMT',
    });
  });

  it('round-trips absent validators as null (no etag, no last-modified)', async () => {
    await repo.set('https://c.example/feed', { etag: null, lastModified: null });
    assert.deepEqual(await repo.get('https://c.example/feed'), { etag: null, lastModified: null });
  });
});
