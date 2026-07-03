/**
 * Parse a stored JSON text column that is expected to hold an array, degrading
 * to `fallback` instead of throwing. Legacy or corrupted rows (malformed JSON,
 * or JSON that isn't an array) must not surface a raw SyntaxError out of a hot
 * read path such as an HTTP route — a bad row should read as "no data", not 500.
 *
 * `null`/`undefined`/empty text returns `fallback`. On a parse error, or when
 * the parsed value is not an array, `fallback` is returned. Element types are
 * not validated — the caller asserts `T` as it does today.
 */
export function parseJsonArray<T>(text: string | null | undefined, fallback: T[]): T[] {
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}
