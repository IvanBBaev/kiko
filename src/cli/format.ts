// Pure formatting/derivation helpers extracted from the thin CLIs (ingest.ts,
// backup.ts) so their output shape and path derivation are unit-testable without
// running a pipeline or hitting the filesystem.
import { dirname, join } from 'node:path';
import type { StoryCluster } from '../core/types.js';

/** Render the ingest CLI's summary block from a run result and its clusters. */
export function formatIngestReport(
  result: { itemsFetched: number; itemsNew: number },
  clusters: StoryCluster[],
  pendingTotal: number,
): string[] {
  const lines = [
    `Fetched: ${result.itemsFetched}, new: ${result.itemsNew}, pending total: ${pendingTotal}`,
    `Story clusters: ${clusters.length}`,
  ];
  for (const c of clusters) {
    const extra = c.duplicates.length > 0 ? ` (+${c.duplicates.map((d) => d.source).join(', ')})` : '';
    lines.push(`  - ${c.primary.title} [${c.primary.source}]${extra}`);
  }
  return lines;
}

/** A filesystem-safe timestamp for a backup filename (colons/dots → hyphens). */
export function backupStamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** Where a backup taken at `stamp` lands, given the live DB path (a sibling backups/ dir). */
export function backupDestPath(dbPath: string, stamp: string): string {
  return join(dirname(dbPath), 'backups', `kiko-${stamp}.db`);
}
