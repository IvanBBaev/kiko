import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NewsItem } from '../db/schema.js';
import type { StoryCluster } from '../core/types.js';
import { backupDestPath, backupStamp, formatIngestReport } from './format.js';

function item(id: number, source: string, title: string): NewsItem {
  return {
    id,
    source,
    title,
    url: `https://example.com/${id}`,
    summary: null,
    contentHash: `h${id}`,
    publishedAt: '2026-06-01T00:00:00.000Z',
    fetchedAt: '2026-06-01T00:00:00.000Z',
    status: 'new',
  };
}

describe('formatIngestReport', () => {
  it('leads with the counts and cluster total, then one line per cluster', () => {
    const clusters: StoryCluster[] = [{ primary: item(1, 'A', 'First story'), duplicates: [] }];
    const lines = formatIngestReport({ itemsFetched: 10, itemsNew: 4 }, clusters, 7);
    assert.equal(lines[0], 'Fetched: 10, new: 4, pending total: 7');
    assert.equal(lines[1], 'Story clusters: 1');
    assert.equal(lines[2], '  - First story [A]');
  });

  it('appends the duplicate sources in parentheses when a cluster has coverage', () => {
    const clusters: StoryCluster[] = [
      { primary: item(1, 'A', 'Big story'), duplicates: [item(2, 'B', 'dup'), item(3, 'C', 'dup')] },
    ];
    const lines = formatIngestReport({ itemsFetched: 3, itemsNew: 3 }, clusters, 3);
    assert.equal(lines[2], '  - Big story [A] (+B, C)');
  });

  it('handles an empty cluster list', () => {
    const lines = formatIngestReport({ itemsFetched: 0, itemsNew: 0 }, [], 0);
    assert.deepEqual(lines, ['Fetched: 0, new: 0, pending total: 0', 'Story clusters: 0']);
  });
});

describe('backupStamp / backupDestPath', () => {
  it('makes a filesystem-safe stamp (no colons or dots)', () => {
    const stamp = backupStamp(new Date('2026-07-03T09:15:30.123Z'));
    assert.equal(stamp, '2026-07-03T09-15-30-123Z');
    assert.doesNotMatch(stamp, /[:.]/);
  });

  it('places the backup in a sibling backups/ dir next to the DB', () => {
    assert.equal(
      backupDestPath('/var/data/kiko.db', '2026-07-03T09-15-30-123Z'),
      '/var/data/backups/kiko-2026-07-03T09-15-30-123Z.db',
    );
  });

  it('works with a relative DB path', () => {
    assert.equal(backupDestPath('./data/kiko.db', 'S'), 'data/backups/kiko-S.db');
  });
});
