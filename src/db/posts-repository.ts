import { eq, inArray } from 'drizzle-orm';
import { chunk } from '../core/chunk.js';
import { slugify } from '../core/slugify.js';
import type { GeneratedPost, PostSourceRef } from '../core/types.js';
import { db } from './client.js';
import { newsItems, posts } from './schema.js';

/**
 * Max ids per inArray to stay under SQLite's variable limit — see
 * NewsRepository. itemIds is small today (bounded by the digest candidate pool)
 * but chunk anyway for consistency and future safety.
 */
const SQLITE_CHUNK = 500;

/** Slugify the LLM-provided slug; fall back to 'post' if nothing usable remains. */
function baseSlug(raw: string | null): string | null {
  if (!raw) return null;
  return slugify(raw) || 'post';
}

/**
 * Collision-numbering rule for slugs: return `base`, else the first `base-N`
 * (N from 2) for which `taken(slug)` is false. Digest slugs recur daily and
 * derived channels can collide, so both the async `insert` path and the
 * synchronous `commitDigest` transaction funnel through this single rule.
 * `taken` is synchronous — better-sqlite3 queries resolve synchronously, so this
 * works identically inside and outside a transaction.
 */
function nextFreeSlug(base: string, taken: (slug: string) => boolean): string {
  let slug = base;
  for (let n = 2; taken(slug); n++) {
    slug = `${base}-${n}`;
  }
  return slug;
}

export interface PostMeta {
  itemIds: number[];
  sources: PostSourceRef[];
  model: string;
}

/**
 * Post lifecycle status. `draft` (schema default) and `published` are the normal
 * states; `needs_review` machine-flags a post that failed an automated quality
 * check (e.g. a digest with out-of-range citations, or a LinkedIn post over the
 * platform's hard character limit) so it stays out of public reads until a human
 * looks at it. Public endpoints filter to `published`, so both `draft` and
 * `needs_review` are hidden — the distinction is for operators, not readers.
 */
export type PostStatus = 'draft' | 'needs_review' | 'published';

/** Persistence for generated posts (any kind). */
export class PostsRepository {
  constructor(private readonly database = db) {}

  /** Digest posts recur daily — same-topic slugs collide across runs. */
  async ensureUniqueSlug(base: string): Promise<string> {
    return nextFreeSlug(
      base,
      (slug) =>
        this.database.select({ id: posts.id }).from(posts).where(eq(posts.slug, slug)).limit(1).all().length > 0,
    );
  }

  async findById(id: number): Promise<typeof posts.$inferSelect | null> {
    const [row] = await this.database.select().from(posts).where(eq(posts.id, id));
    return row ?? null;
  }

  private rowValues(post: GeneratedPost, meta: PostMeta, slug: string | null, status?: PostStatus) {
    return {
      kind: post.kind,
      title: post.title,
      slug,
      summary: post.summary,
      body: post.body,
      firstComment: post.firstComment,
      hashtags: post.hashtags ? JSON.stringify(post.hashtags) : null,
      topics: post.topics ? JSON.stringify(post.topics) : null,
      itemIds: JSON.stringify(meta.itemIds),
      sources: JSON.stringify(meta.sources),
      model: meta.model,
      promptVersion: post.promptVersion,
      inputTokens: post.usage.inputTokens,
      outputTokens: post.usage.outputTokens,
      cacheReadTokens: post.usage.cacheReadTokens,
      cacheWriteTokens: post.usage.cacheWriteTokens,
      createdAt: new Date().toISOString(),
      // Only set status when the caller overrides it, so the schema default
      // ('draft') keeps applying for the common path.
      ...(status ? { status } : {}),
    };
  }

  async insert(post: GeneratedPost, meta: PostMeta, status?: PostStatus): Promise<number> {
    const base = baseSlug(post.slug);
    const slug = base ? await this.ensureUniqueSlug(base) : null;
    const [inserted] = await this.database
      .insert(posts)
      .values(this.rowValues(post, meta, slug, status))
      .returning({ id: posts.id });
    return inserted!.id;
  }

  /**
   * Atomically persist the canonical digest post AND mark its source items
   * digested, in one transaction. Without this a crash between the two writes
   * could commit the post while items stay 'new' — re-synthesizing and
   * duplicating the digest on the next run. better-sqlite3 transactions are
   * synchronous, so the whole body runs inside one BEGIN/COMMIT.
   */
  async commitDigest(post: GeneratedPost, meta: PostMeta, status?: PostStatus): Promise<number> {
    return this.database.transaction((tx) => {
      const base = baseSlug(post.slug);
      const slug = base
        ? nextFreeSlug(
            base,
            (s) => tx.select({ id: posts.id }).from(posts).where(eq(posts.slug, s)).limit(1).all().length > 0,
          )
        : null;
      const inserted = tx
        .insert(posts)
        .values(this.rowValues(post, meta, slug, status))
        .returning({ id: posts.id })
        .all();
      // One UPDATE per chunk, all inside this synchronous transaction.
      for (const group of chunk(meta.itemIds, SQLITE_CHUNK)) {
        tx.update(newsItems).set({ status: 'digested' }).where(inArray(newsItems.id, group)).run();
      }
      return inserted[0]!.id;
    });
  }
}
