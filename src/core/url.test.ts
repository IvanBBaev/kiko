import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertPublicUrl, isBlockedAddress, type LookupFn, normalizeUrl, safeFetch } from './url.js';

/** A stub lookup that always resolves any host to the given address. */
const resolvesTo =
  (address: string, family = address.includes(':') ? 6 : 4): LookupFn =>
  () =>
    Promise.resolve([{ address, family }]);

describe('normalizeUrl', () => {
  it('collapses a trailing slash on a non-root path', () => {
    assert.equal(normalizeUrl('https://x.com/feed/'), 'https://x.com/feed');
    assert.equal(normalizeUrl('https://x.com/feed'), 'https://x.com/feed');
    assert.equal(normalizeUrl('https://x.com/feed//'), 'https://x.com/feed', 'all trailing slashes, not just one');
  });

  it('lowercases scheme and host and drops default ports', () => {
    assert.equal(normalizeUrl('HTTPS://X.COM:443/Feed'), 'https://x.com/Feed');
  });

  it('treats a bare host and its root slash as identical', () => {
    assert.equal(normalizeUrl('https://x.com'), normalizeUrl('https://x.com/'));
  });

  it('preserves a query string (it can be the feed identity)', () => {
    assert.equal(normalizeUrl('https://hn.example/newest?q=AI'), 'https://hn.example/newest?q=AI');
  });

  it('drops the fragment (never sent over HTTP, so never part of feed identity)', () => {
    assert.equal(normalizeUrl('https://x.com/feed#latest'), 'https://x.com/feed');
  });

  it('trims and falls back to the raw input for an unparseable URL', () => {
    assert.equal(normalizeUrl('  not a url  '), 'not a url');
  });
});

describe('isBlockedAddress', () => {
  it('blocks every private/loopback/link-local/reserved IPv4 class', () => {
    for (const ip of [
      '0.0.0.0',
      '10.1.2.3',
      '127.0.0.1',
      '169.254.1.1',
      '169.254.169.254',
      '172.16.5.5',
      '172.31.255.255',
      '192.168.0.1',
    ]) {
      assert.equal(isBlockedAddress(ip), true, ip);
    }
  });

  it('allows a normal public IPv4', () => {
    assert.equal(isBlockedAddress('93.184.216.34'), false);
    assert.equal(isBlockedAddress('8.8.8.8'), false);
    assert.equal(isBlockedAddress('172.15.0.1'), false, 'just below the 172.16/12 range');
    assert.equal(isBlockedAddress('172.32.0.1'), false, 'just above the 172.16/12 range');
  });

  it('blocks IPv6 loopback, unspecified, ULA and link-local', () => {
    for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1']) {
      assert.equal(isBlockedAddress(ip), true, ip);
    }
  });

  it('unwraps IPv4-mapped IPv6 and applies the IPv4 policy', () => {
    assert.equal(isBlockedAddress('::ffff:127.0.0.1'), true);
    assert.equal(isBlockedAddress('::ffff:169.254.169.254'), true);
    assert.equal(isBlockedAddress('::ffff:93.184.216.34'), false);
  });

  it('allows a normal public IPv6', () => {
    assert.equal(isBlockedAddress('2606:2800:220:1:248:1893:25c8:1946'), false);
  });

  it('blocks a string that is not a recognizable IP literal', () => {
    assert.equal(isBlockedAddress('not-an-ip'), true);
  });
});

describe('assertPublicUrl', () => {
  it('rejects the cloud-metadata IP', async () => {
    await assert.rejects(
      assertPublicUrl('http://169.254.169.254/latest/meta-data/', { lookup: resolvesTo('169.254.169.254') }),
      /private address 169\.254\.169\.254/,
    );
  });

  it('rejects localhost (resolving to 127.0.0.1)', async () => {
    await assert.rejects(
      assertPublicUrl('http://localhost/feed', { lookup: resolvesTo('127.0.0.1') }),
      /blocked SSRF target: localhost/,
    );
  });

  it('rejects a 10.0.0.0/8 address', async () => {
    await assert.rejects(
      assertPublicUrl('http://internal.example/feed', { lookup: resolvesTo('10.1.2.3') }),
      /private address 10\.1\.2\.3/,
    );
  });

  it('rejects a non-http(s) scheme before any lookup', async () => {
    await assert.rejects(assertPublicUrl('file:///etc/passwd'), /unsupported URL scheme: file:/);
  });

  it('rejects a host that resolves to zero addresses', async () => {
    await assert.rejects(
      assertPublicUrl('http://nowhere.example/feed', { lookup: () => Promise.resolve([]) }),
      /resolves to no addresses/,
    );
  });

  it('accepts a normal public host and returns the parsed URL', async () => {
    const url = await assertPublicUrl('https://feeds.example/rss', { lookup: resolvesTo('93.184.216.34') });
    assert.equal(url.href, 'https://feeds.example/rss');
  });
});

describe('safeFetch', () => {
  const ok = (status = 200): Response => new Response('ok', { status });

  it('re-validates a redirect and throws when it lands on a private host', async () => {
    const fetchStub = ((): Promise<Response> =>
      Promise.resolve(
        new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }),
      )) as typeof fetch;
    await assert.rejects(
      safeFetch(
        'https://feeds.example/rss',
        {},
        {
          fetch: fetchStub,
          lookup: (h) => resolvesTo(h === '169.254.169.254' ? '169.254.169.254' : '93.184.216.34')(h),
        },
      ),
      /private address 169\.254\.169\.254/,
    );
  });

  it('passes a plain 200 response straight through', async () => {
    let calls = 0;
    const fetchStub = ((): Promise<Response> => {
      calls++;
      return Promise.resolve(ok());
    }) as typeof fetch;
    const res = await safeFetch(
      'https://feeds.example/rss',
      {},
      { fetch: fetchStub, lookup: resolvesTo('93.184.216.34') },
    );
    assert.equal(res.status, 200);
    assert.equal(calls, 1);
  });

  it('follows a redirect to another public host', async () => {
    let calls = 0;
    const fetchStub = ((): Promise<Response> => {
      calls++;
      return calls === 1
        ? Promise.resolve(new Response(null, { status: 301, headers: { location: 'https://cdn.example/rss' } }))
        : Promise.resolve(ok());
    }) as typeof fetch;
    const res = await safeFetch(
      'https://feeds.example/rss',
      {},
      { fetch: fetchStub, lookup: resolvesTo('93.184.216.34') },
    );
    assert.equal(res.status, 200);
    assert.equal(calls, 2);
  });

  it('throws when the redirect chain exceeds the hop limit', async () => {
    const fetchStub = ((): Promise<Response> =>
      Promise.resolve(
        new Response(null, { status: 302, headers: { location: 'https://feeds.example/loop' } }),
      )) as typeof fetch;
    await assert.rejects(
      safeFetch(
        'https://feeds.example/rss',
        {},
        { fetch: fetchStub, lookup: resolvesTo('93.184.216.34'), maxRedirects: 2 },
      ),
      /too many redirects \(>2\)/,
    );
  });

  it('hands back a 3xx that carries no Location header', async () => {
    const fetchStub = ((): Promise<Response> => Promise.resolve(new Response(null, { status: 304 }))) as typeof fetch;
    const res = await safeFetch(
      'https://feeds.example/rss',
      {},
      { fetch: fetchStub, lookup: resolvesTo('93.184.216.34') },
    );
    assert.equal(res.status, 304);
  });
});
