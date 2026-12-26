import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { chunk } from '../core/chunk.js';
import type { FetchedItem } from '../core/types.js';
import { log } from '../log.js';
import { db } from './client.js';
import { newsItems, type NewsItem } from './schema.js';

/**
 * Max rows/values per SQLite parameterized query. An INSERT binds
 * columns × rows variables (~9 columns × 500 rows ≈ 4500), safely under the
 * modern SQLITE_MAX_VARIABLE_NUMBER (32766); an inArray binds one per value.
 * Stays well clear of the historical 999 limit too, with margin for growth.
 */
const SQLITE_CHUNK = 500;

/** Persistence for raw news items: batch dedupe + insert, selection, status. */
export class NewsRepository {
  constructor(private readonly database = db) {}

  /**
   * Dedupes in-batch and against the DB, inserts the rest in one atomic batch
   * INSERT. Only the current batch's keys are checked — the table grows for
   * years, never load it whole into memory.
   *
   * Dedupe keys on BOTH contentHash (title+url) and url: the DB UNIQUE is on url
   * (with onConflictDoNothing), so two same-url items whose titles differ get
   * different hashes, both survive a hash-only dedupe, then SQLite silently
   * drops the second on the url conflict — letting feed order decide which
   * title/summary wins. Collapsing by url here makes that choice explicit.
   */
  async insertNew(fetched: FetchedItem[]): Promise<number> {
    const byHash = new Map<string, FetchedItem>();
    const seenUrls = new Set<string>();
    let urlCollisions = 0;
    for (const item of fetched) {
      if (byHash.has(item.contentHash) || seenUrls.has(item.url)) {
        if (seenUrls.has(item.url) && !byHash.has(item.contentHash)) urlCollisions++;
        continue;
      }
      byHash.set(item.contentHash, item);
      seenUrls.add(item.url);
    }
    if (urlCollisions > 0) {
      log.warn({ urlCollisions }, 'dropped same-url items with differing titles during ingest dedupe');
    }
    const candidates = [...byHash.values()];
    if (candidates.length === 0) return 0;

    // Chunk the existence check: one SELECT per group of hashes, unioned into a
    // single set — a single inArray over the whole batch can exceed SQLite's
    // variable limit as the source registry grows.
    const existingHashes = new Set<string>();
    for (const group of chunk(candidates, SQLITE_CHUNK)) {
      const existing = await this.database
        .select({ hash: newsItems.contentHash })
        .from(newsItems)
        .where(
          inArray(
            newsItems.contentHash,
            group.map((c) => c.contentHash),
          ),
        );
      for (const r of existing) existingHashes.add(r.hash);
    }

    const fresh = candidates.filter((c) => !existingHashes.has(c.contentHash));
    if (fresh.length === 0) return 0;

    // One shared fetch timestamp across all chunks, so a multi-chunk batch keeps
    // the same fetchedAt it would have had as a single insert.
    const fetchedAt = new Date().toISOString();
    let insertedCount = 0;
    for (const group of chunk(fresh, SQLITE_CHUNK)) {
      const inserted = await this.database
        .insert(newsItems)
        .values(group.map((item) => ({ ...item, fetchedAt })))
        .onConflictDoNothing({ target: newsItems.url })
        .returning({ id: newsItems.id });
      insertedCount += inserted.length;
    }

    return insertedCount;
  }

  /**
   * Delete items both published and fetched strictly before `cutoffIso`,
   * whatever their status. Returns the number of rows removed.
   *
   * Undated items are kept on purpose (NULL never satisfies `<`): the feed age
   * filter cannot reject them, so a feed that still lists one would bring it back
   * as 'new'. Posts keep their own `sources` snapshot, so their citations survive
   * the deletion of the items behind them.
   */
  async deleteOlderThan(cutoffIso: string): Promise<number> {
    const result = await this.database
      .delete(newsItems)
      .where(and(lt(newsItems.publishedAt, cutoffIso), lt(newsItems.fetchedAt, cutoffIso)));
    return result.changes;
  }

  /**
   * Freshest items not yet consumed by a digest. Orders by published date, but
   * falls back to fetch time when an item is undated — otherwise SQLite sorts
   * NULL dates last and the LIMIT cuts undated stories first, permanently
   * starving feeds that omit dates.
   */
  async selectPending(limit: number): Promise<NewsItem[]> {
    return this.database
      .select()
      .from(newsItems)
      .where(eq(newsItems.status, 'new'))
      .orderBy(desc(sql`coalesce(${newsItems.publishedAt}, ${newsItems.fetchedAt})`))
      .limit(limit);
  }
}
