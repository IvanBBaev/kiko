import { desc, eq, gte, sql } from 'drizzle-orm';
import { db } from './client.js';
import { runs, type Run } from './schema.js';

/** Persistence for pipeline run records. */
export class RunsRepository {
  constructor(private readonly database = db) {}

  async start(): Promise<number> {
    const [run] = await this.database
      .insert(runs)
      .values({ startedAt: new Date().toISOString(), status: 'running' })
      .returning({ id: runs.id });
    return run!.id;
  }

  async finish(id: number, fields: Partial<typeof runs.$inferInsert>): Promise<void> {
    await this.database
      .update(runs)
      .set({ finishedAt: new Date().toISOString(), ...fields })
      .where(eq(runs.id, id));
  }

  async latest(): Promise<Run | null> {
    const [row] = await this.database.select().from(runs).orderBy(desc(runs.id)).limit(1);
    return row ?? null;
  }

  /**
   * Total tokens (input + output) recorded across runs started at or after
   * `iso`. Backs the daily-spend circuit breaker; the cutoff is passed in (not
   * computed here) so the caller controls the window and tests stay deterministic.
   * Rows with no usage recorded count as 0 (columns default to 0, never null).
   *
   * Cache tokens are now also recorded per-run (cache_read/write_tokens) for cost
   * visibility, but the breaker deliberately tracks only input+output — the
   * dominant, non-discounted spend — so its behavior is unchanged.
   */
  async tokensUsedSince(iso: string): Promise<number> {
    const [row] = await this.database
      .select({ total: sql<number>`coalesce(sum(${runs.inputTokens} + ${runs.outputTokens}), 0)` })
      .from(runs)
      .where(gte(runs.startedAt, iso));
    return row?.total ?? 0;
  }
}
