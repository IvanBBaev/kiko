import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LookupFn } from '../core/url.js';
import { filterPublicFeeds, parseFeedInput, parseFeedList, parseOpml } from './opml.js';

describe('parseOpml', () => {
  it('extracts feeds with names from outlines', () => {
    const xml = `<opml><body>
      <outline text="Alpha" title="Alpha" type="rss" xmlUrl="https://a.example/feed"/>
      <outline title="Beta &amp; Co" xmlUrl="https://b.example/rss"></outline>
    </body></opml>`;
    const feeds = parseOpml(xml);
    assert.deepEqual(feeds, [
      { name: 'Alpha', url: 'https://a.example/feed' },
      { name: 'Beta & Co', url: 'https://b.example/rss' },
    ]);
  });

  it('falls back to the URL when no title/text, and skips non-feed outlines', () => {
    const xml = `<opml><body>
      <outline text="Folder"></outline>
      <outline xmlUrl="https://c.example/atom"/>
      <outline title="Bad" xmlUrl="ftp://nope/feed"/>
    </body></opml>`;
    assert.deepEqual(parseOpml(xml), [{ name: 'https://c.example/atom', url: 'https://c.example/atom' }]);
  });

  it('accepts single-quoted attributes', () => {
    const xml = `<opml><body><outline title='Single' xmlUrl='https://s.example/feed'/></body></opml>`;
    assert.deepEqual(parseOpml(xml), [{ name: 'Single', url: 'https://s.example/feed' }]);
  });

  it('reads spaced attributes and quoted greater-than signs without treating other attributes as feeds', () => {
    const xml = `<opml><body>
      <outline title = "A > B" xmlUrl = 'https://a.example/feed'/>
      <!-- <outline xmlUrl="https://comment.example/feed"/> -->
      <![CDATA[<outline xmlUrl="https://example.test/hidden"/>]]>
      <outline data-xmlUrl="https://ignored.example/feed"/>
      <outline text='Example xmlUrl="https://ignored.example/rss"'/>
      <outline title=" " text=" Fallback " xmlUrl="https://b.example/feed"/>
    </body></opml>`;
    assert.deepEqual(parseOpml(xml), [
      { name: 'A > B', url: 'https://a.example/feed' },
      { name: 'Fallback', url: 'https://b.example/feed' },
    ]);
  });

  it('does not double-decode escaped entities in names', () => {
    const xml = `<opml><body><outline title="A &amp;amp; B" xmlUrl="https://d.example/feed"/></body></opml>`;
    assert.deepEqual(parseOpml(xml), [{ name: 'A &amp; B', url: 'https://d.example/feed' }]);
  });
});

describe('parseFeedList', () => {
  it('parses name|url and bare-url lines, ignoring comments/blanks/non-http', () => {
    const text = ['# my feeds', '', 'Alpha | https://a.example/feed', 'https://b.example/rss', 'not a url', '  '].join(
      '\n',
    );
    assert.deepEqual(parseFeedList(text), [
      { name: 'Alpha', url: 'https://a.example/feed' },
      { name: 'https://b.example/rss', url: 'https://b.example/rss' },
    ]);
  });

  it('keeps a pipe inside the URL (splits on the first pipe only)', () => {
    assert.deepEqual(parseFeedList('Feed | https://x.example/rss?a=1|2'), [
      { name: 'Feed', url: 'https://x.example/rss?a=1|2' },
    ]);
  });
});

describe('parseFeedInput', () => {
  it('detects OPML by content, not file extension (full document with XML declaration)', () => {
    const xml = `<?xml version="1.0"?><opml version="2.0"><body>
      <outline title="Alpha" xmlUrl="https://a.example/feed"/>
    </body></opml>`;
    assert.deepEqual(parseFeedInput(xml), [{ name: 'Alpha', url: 'https://a.example/feed' }]);
  });

  it('detects a body-only fragment carrying just <outline> tags', () => {
    const fragment = `<outline title="Frag" xmlUrl="https://f.example/feed"/>`;
    assert.deepEqual(parseFeedInput(fragment), [{ name: 'Frag', url: 'https://f.example/feed' }]);
  });

  it('falls back to the line-list parser for plain text', () => {
    assert.deepEqual(parseFeedInput('Alpha | https://a.example/feed'), [
      { name: 'Alpha', url: 'https://a.example/feed' },
    ]);
  });
});

describe('filterPublicFeeds', () => {
  // Host-aware stub: metadata/private hosts resolve to blocked addresses, the
  // rest to a public IP. No real DNS.
  const lookup: LookupFn = (host) =>
    Promise.resolve([{ address: host === 'metadata.internal' ? '169.254.169.254' : '93.184.216.34', family: 4 }]);

  it('drops a feed that resolves to a private/metadata address but keeps the rest', async () => {
    const entries = [
      { name: 'Good', url: 'https://a.example/feed' },
      { name: 'Evil', url: 'http://metadata.internal/latest/meta-data/' },
      { name: 'Also good', url: 'https://b.example/rss' },
    ];
    assert.deepEqual(await filterPublicFeeds(entries, { lookup }), [
      { name: 'Good', url: 'https://a.example/feed' },
      { name: 'Also good', url: 'https://b.example/rss' },
    ]);
  });
});
