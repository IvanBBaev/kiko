import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Canonicalize a source URL so trivial spelling variants of the same feed
 * collapse to a single row under the `sources.url` unique constraint — without
 * it, `https://x.com/feed` and `https://x.com/feed/` (or a differing scheme/host
 * case, or an explicit default port) would be stored as two sources and the same
 * feed ingested twice.
 *
 * Conservative on purpose: `new URL` already lowercases the scheme + host and
 * drops default ports; we additionally strip a trailing slash from a non-root
 * path and drop the fragment (never sent over HTTP, so it cannot distinguish
 * feeds). The query is left verbatim — it can be semantically significant to a
 * feed endpoint (e.g. an `?q=` search feed). Falls back to the trimmed input
 * when the string isn't a parseable URL.
 */
export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  try {
    const u = new URL(trimmed);
    u.hash = '';
    if (u.pathname !== '/' && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.replace(/\/+$/, '');
    }
    return u.href;
  } catch {
    return trimmed;
  }
}

/**
 * True if `ip` (a network-normalized IPv4/IPv6 literal, as produced by DNS
 * lookup or `net.isIP`) is one we must never fetch from — loopback, unspecified,
 * private, link-local (incl. the `169.254.169.254` cloud-metadata endpoint) or
 * ULA. This is the SSRF policy: a feed URL that resolves to any of these is off
 * limits, because on a hosted deploy those addresses reach the host, its LAN or
 * the provider's metadata service.
 *
 * Pure and synchronous by design — it takes already-resolved addresses, so it
 * does NOT need to decode octal/decimal/mixed host encodings; that unwrapping is
 * `assertPublicUrl`'s job (via the lookup, which normalizes literal hosts too).
 */
export function isBlockedAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isBlockedIpv4(ip);
  if (kind === 6) return isBlockedIpv6(ip);
  // Not a recognizable IP literal — treat as blocked rather than fetch a host we
  // could not classify.
  return true;
}

function isBlockedIpv4(ip: string): boolean {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return true;
  const [a, b] = octets as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 ("this host") — incl. the 0.0.0.0 unspecified address
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918 private)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local, incl. 169.254.169.254 metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918 private)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918 private)
  return false;
}

function isBlockedIpv6(raw: string): boolean {
  const ip = raw.toLowerCase();
  if (ip === '::1') return true; // loopback
  if (ip === '::') return true; // unspecified
  // IPv4-mapped (::ffff:a.b.c.d, or the all-hex ::ffff:xxxx:xxxx spelling):
  // unwrap the embedded IPv4 and apply the IPv4 policy.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return isBlockedIpv4(mapped[1]!);
  const first = ip.split(':', 1)[0] ?? '';
  const head = parseInt(first || '0', 16);
  if ((head & 0xfe00) === 0xfc00) return true; // fc00::/7 (unique local address)
  if ((head & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
  return false;
}

/** Resolver signature — a subset of `dns.promises.lookup(host, { all: true })`. */
export type LookupFn = (host: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: LookupFn = (host) => lookup(host, { all: true });

/**
 * Resolve `raw` and assert it is safe to fetch, returning the parsed `URL`.
 * Throws on any scheme other than http(s), on a host that resolves to zero
 * addresses, and on a host where ANY resolved address is blocked
 * (`isBlockedAddress`). Resolving through DNS also normalizes literal-IP hosts,
 * so `169.254.169.254`, `0x7f.1` etc. all funnel through the same check.
 *
 * The resolver is injected (`opts.lookup`) so callers and tests can stub it; the
 * default is `dns.promises.lookup(host, { all: true })`.
 */
export async function assertPublicUrl(raw: string, opts: { lookup?: LookupFn } = {}): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`unsupported URL scheme: ${url.protocol}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, ''); // strip IPv6 brackets for lookup/classification
  const resolver = opts.lookup ?? defaultLookup;
  const results = await resolver(host);
  if (results.length === 0) throw new Error(`blocked SSRF target: ${host} resolves to no addresses`);
  for (const { address } of results) {
    if (isBlockedAddress(address)) {
      throw new Error(`blocked SSRF target: ${host} resolves to private address ${address}`);
    }
  }
  return url;
}

/**
 * A `fetch` that enforces the SSRF policy on the initial URL and on EVERY
 * redirect hop. Redirects are followed manually (`redirect: 'manual'`) so each
 * `Location` is re-validated with `assertPublicUrl` before the next request —
 * `redirect: 'follow'` would let a public URL bounce to `169.254.169.254`.
 * Bounded to `maxRedirects` hops (default 5). `fetch` and `lookup` are injected
 * for unit testing. Returns the final (non-redirect) `Response`.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: { fetch?: typeof fetch; lookup?: LookupFn; maxRedirects?: number } = {},
): Promise<Response> {
  const doFetch = opts.fetch ?? fetch;
  const maxRedirects = opts.maxRedirects ?? 5;
  let current = (await assertPublicUrl(rawUrl, { lookup: opts.lookup })).href;

  for (let hop = 0; ; hop++) {
    const response = await doFetch(current, { ...init, redirect: 'manual' });
    if (response.status < 300 || response.status >= 400) return response;

    const location = response.headers.get('location');
    if (!location) return response; // a 3xx with no Location — nothing to follow, hand it back
    if (hop >= maxRedirects) throw new Error(`too many redirects (>${maxRedirects}) starting at ${rawUrl}`);

    const next = new URL(location, current);
    current = (await assertPublicUrl(next.href, { lookup: opts.lookup })).href;
  }
}
