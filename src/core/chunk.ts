/**
 * Split `items` into consecutive sub-arrays of at most `size` elements. Used to
 * keep SQLite parameterized queries under SQLITE_MAX_VARIABLE_NUMBER as the
 * source registry (and thus a single ingest batch) grows toward 1500+ sources.
 *
 * An empty input returns `[]`. A non-positive `size` is a programming error
 * (it would loop forever / silently lose data), so it throws.
 */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) throw new Error(`chunk size must be >= 1, got ${size}`);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}
