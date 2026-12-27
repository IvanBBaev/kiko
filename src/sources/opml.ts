import { assertPublicUrl, type LookupFn } from '../core/url.js';
import type { NewSource } from '../db/sources-repository.js';
import { log } from '../log.js';

function decodeXmlEntities(s: string): string {
  // `&amp;` must be decoded LAST: doing it first turns a double-escaped entity
  // like `&amp;lt;` (the literal text "&lt;") into `<` instead of "&lt;".
  return s
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

// Consume each complete quoted value so examples inside a title cannot become attributes.
function attributes(tag: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const match of tag.matchAll(/\s([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    values.set(match[1]!.toLowerCase(), decodeXmlEntities(match[2] ?? match[3]!).trim());
  }
  return values;
}

/**
 * Extract feeds from an OPML file (the standard feed-reader export format).
 * Every `<outline ... xmlUrl="...">` becomes a source; the title/text attribute
 * is the name, falling back to the URL. Regex-based on purpose — OPML is flat and
 * this avoids pulling in an XML parser for a one-shot import. Attribute values may
 * be single- or double-quoted (both spellings appear in the wild).
 */
export function parseOpml(xml: string): NewSource[] {
  const out: NewSource[] = [];
  // Only an unquoted '>' closes an outline. Skip comments and CDATA as whole blocks.
  const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<outline(?=\s)(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
  for (const [tag] of xml.matchAll(tags)) {
    if (tag.startsWith('<!')) continue;
    const attrs = attributes(tag);
    const url = attrs.get('xmlurl');
    if (!url || !/^https?:\/\//i.test(url)) continue;
    out.push({ name: attrs.get('title') || attrs.get('text') || url, url });
  }
  return out;
}

/**
 * Parse a plain list: one feed per line as `Name | https://url` or just a bare
 * `https://url` (name = url). Blank lines and `#` comments are ignored; only
 * http(s) URLs are kept.
 *
 * Split on the FIRST `|` only — the rest of the line is the URL, so a URL that
 * itself contains a `|` (e.g. a query string) survives intact instead of being
 * truncated and silently dropped.
 */
export function parseFeedList(text: string): NewSource[] {
  const out: NewSource[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const pipe = line.indexOf('|');
    const name = (pipe === -1 ? line : line.slice(0, pipe)).trim();
    const url = (pipe === -1 ? line : line.slice(pipe + 1)).trim();
    if (/^https?:\/\//i.test(url)) out.push({ name: name || url, url });
  }
  return out;
}

/**
 * Parse feed-import input in whichever supported format it is, sniffing the
 * content rather than trusting a file extension — an OPML file with an odd name
 * still parses as OPML, and anything else falls back to the line-list parser.
 * Detection lives here, next to the parsers, so every import surface applies
 * the same policy.
 */
export function parseFeedInput(text: string): NewSource[] {
  return /<(?:opml|outline)\b/i.test(text) ? parseOpml(text) : parseFeedList(text);
}

/**
 * SSRF gate for import: drop any parsed feed whose URL resolves to a
 * private/loopback/link-local/metadata address (or uses a non-http(s) scheme)
 * so it is never persisted. A blocked entry is skipped with a warning rather
 * than aborting the whole import — one hostile line in an OPML file must not
 * lose the rest of a legitimate list. Kept separate from the pure parsers so
 * they stay synchronous and dependency-free; the `lookup` is injected for
 * testing. Order is preserved.
 */
export async function filterPublicFeeds(entries: NewSource[], opts: { lookup?: LookupFn } = {}): Promise<NewSource[]> {
  const safe: NewSource[] = [];
  for (const entry of entries) {
    try {
      await assertPublicUrl(entry.url, { lookup: opts.lookup });
      safe.push(entry);
    } catch (err) {
      log.warn({ url: entry.url, err: (err as Error).message }, 'skipping blocked feed URL on import (SSRF guard)');
    }
  }
  return safe;
}
