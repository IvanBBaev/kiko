import type Database from 'better-sqlite3';
import { normalizeUrl } from '../core/url.js';

interface SourceRow {
  id: number;
  url: string;
}

export interface NormalizationSummary {
  scanned: number;
  renamed: number;
  merged: number;
}

/** One-time upgrade for registries populated before URL normalization on insert. */
export function normalizeSources(sqlite: Database.Database, apply = false): NormalizationSummary {
  const run = sqlite.transaction(() => {
    // IDs reflect the repository's oldest-first insertion order. Retain the
    // original row, including its enabled flag, name and failure history.
    const rows = sqlite.prepare<[], SourceRow>('SELECT id, url FROM sources ORDER BY id').all();
    const seen = new Set<string>();
    const duplicates: number[] = [];
    const renames: SourceRow[] = [];
    for (const { id, url } of rows) {
      const canonical = normalizeUrl(url);
      if (seen.has(canonical)) {
        duplicates.push(id);
        continue;
      }
      seen.add(canonical);
      if (url !== canonical) renames.push({ id, url: canonical });
    }

    if (apply) {
      // A newer duplicate may already own the canonical spelling. Free it
      // before renaming the survivor, within the same write transaction.
      const remove = sqlite.prepare('DELETE FROM sources WHERE id = ?');
      const rename = sqlite.prepare('UPDATE sources SET url = ? WHERE id = ?');
      for (const id of duplicates) remove.run(id);
      for (const { id, url } of renames) rename.run(url, id);
    }
    return { scanned: rows.length, renamed: renames.length, merged: duplicates.length };
  });
  return apply ? run.immediate() : run.deferred();
}
