process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FetchedItem } from '../core/types.js';

const { db } = await import('./client.js');
const { newsItems } = await import('./schema.js');
const { NewsRepository } = await import('./news-repository.js');

function item(over: Partial<FetchedItem>): FetchedItem {
  return { source: 's', title: 't', url: 'u', summary: null, contentHash: 'h', publishedAt: null, ...over };
}

describe('NewsRepository.insertNew', () => {
  it('collapses same-url items with differing titles to a single insert', async () => {
    await db.delete(newsItems);
    const inserted = await new NewsRepository().insertNew([
      item({ url: 'https://x/1', title: 'Title A', contentHash: 'hA' }),
      item({ url: 'https://x/1', title: 'Title B', contentHash: 'hB' }),
    ]);
    assert.equal(inserted, 1, 'second same-url item is dropped explicitly, not silently by SQLite');
    assert.equal((await db.select().from(newsItems)).length, 1);
  });

  it('chunks a batch larger than the SQLite variable limit without dropping rows', async () => {
    await db.delete(newsItems);
    const repo = new NewsRepository();

    // > 500 distinct items so both the existence-check SELECT and the INSERT
    // span multiple chunks; a single unchunked query would risk 'too many SQL
    // variables' as the source registry grows.
    const first = Array.from({ length: 1200 }, (_, i) =>
      item({ url: `https://x/${i}`, title: `t${i}`, contentHash: `h${i}` }),
    );
    const inserted = await repo.insertNew(first);
    assert.equal(inserted, 1200, 'every item inserted, none lost across chunk boundaries');
    assert.equal((await db.select().from(newsItems)).length, 1200);

    // A second call that overlaps the first must dedupe across chunks: the 1200
    // already-stored hashes are skipped, only the 400 new ones are inserted.
    const second = Array.from({ length: 1600 }, (_, i) =>
      item({ url: `https://x/${i}`, title: `t${i}`, contentHash: `h${i}` }),
    );
    const insertedSecond = await repo.insertNew(second);
    assert.equal(insertedSecond, 400, 'cross-chunk existence check skips the 1200 already-inserted hashes');
    assert.equal((await db.select().from(newsItems)).length, 1600);
  });
});

describe('NewsRepository.selectPending', () => {
  it('does not starve undated items behind old dated ones at the limit', async () => {
    await db.delete(newsItems);
    const fetchedAt = new Date().toISOString();
    await db.insert(newsItems).values([
      {
        source: 's',
        title: 'dated-2020',
        url: 'd1',
        contentHash: 'c1',
        publishedAt: '2020-01-01T00:00:00Z',
        fetchedAt,
        status: 'new',
      },
      { source: 's', title: 'undated', url: 'u1', contentHash: 'c2', publishedAt: null, fetchedAt, status: 'new' },
    ]);
    const top = await new NewsRepository().selectPending(1);
    assert.equal(top.length, 1);
    assert.equal(top[0]!.title, 'undated', 'an undated item fetched now outranks a 2020-dated one');
  });
});
