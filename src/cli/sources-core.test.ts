import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NewSource } from '../db/sources-repository.js';
import { runSourcesCommand, type SourcesDeps } from './sources-core.js';

// A minimal in-memory registry standing in for sourcesRepo — add() dedupes by
// url and returns whether the row was new, matching the real repo's contract.
function fakeDeps(overrides: Partial<SourcesDeps> = {}): SourcesDeps {
  const urls = new Set<string>();
  const disabled: { id: number; name: string; url: string; lastError: string | null }[] = [];
  return {
    repo: {
      add: (e: NewSource) => Promise.resolve(urls.has(e.url) ? false : (urls.add(e.url), true)),
      count: () => Promise.resolve({ total: urls.size, enabled: urls.size }),
      listDisabled: () => Promise.resolve(disabled),
      reEnable: (id: number) => Promise.resolve(id === 1),
      reEnableAll: () => Promise.resolve(2),
    },
    curatedFeeds: [
      ['A', 'https://a.example/feed'],
      ['B', 'https://b.example/feed'],
    ],
    readFile: () => '',
    parseFeedInput: () => [],
    filterPublicFeeds: (entries) => Promise.resolve(entries),
    ...overrides,
  };
}

describe('runSourcesCommand', () => {
  it('seed adds the curated feeds and reports the new registry size', async () => {
    const r = await runSourcesCommand(['seed'], fakeDeps());
    assert.equal(r.code, 0);
    assert.equal(r.out[0], 'added 2/2 new — registry now 2/2 enabled');
  });

  it('import requires a file argument', async () => {
    const r = await runSourcesCommand(['import'], fakeDeps());
    assert.equal(r.code, 1);
    assert.match(r.err[0]!, /usage: sources import/);
  });

  it('import fails when the file parses to zero feeds', async () => {
    const r = await runSourcesCommand(['import', 'feeds.txt'], fakeDeps({ parseFeedInput: () => [] }));
    assert.equal(r.code, 1);
    assert.match(r.err[0]!, /no feeds found in feeds\.txt/);
  });

  it('import parses, SSRF-filters, and adds the surviving feeds', async () => {
    let filtered = false;
    const parsed: NewSource[] = [
      { name: 'ok', url: 'https://ok.example/feed' },
      { name: 'blocked', url: 'http://169.254.169.254/feed' },
    ];
    const r = await runSourcesCommand(
      ['import', 'feeds.opml'],
      fakeDeps({
        readFile: () => '<opml/>',
        parseFeedInput: () => parsed,
        filterPublicFeeds: (entries) => {
          filtered = true;
          return Promise.resolve(entries.filter((e) => !e.url.includes('169.254')));
        },
      }),
    );
    assert.ok(filtered);
    assert.equal(r.code, 0);
    assert.equal(r.out[0], 'added 1/1 new — registry now 1/1 enabled');
  });

  it('list prints the count and each disabled source with its last error', async () => {
    const deps = fakeDeps();
    deps.repo.listDisabled = () =>
      Promise.resolve([{ id: 7, name: 'Broken', url: 'https://broken.example', lastError: 'ECONNRESET' }]);
    deps.repo.count = () => Promise.resolve({ total: 5, enabled: 4 });
    const r = await runSourcesCommand(['list'], deps);
    assert.equal(r.code, 0);
    assert.equal(r.out[0], '4/5 sources enabled');
    assert.match(r.out[1]!, /1 disabled/);
    assert.match(r.out[2]!, /#7 {2}Broken {2}https:\/\/broken\.example {2}— ECONNRESET/);
  });

  it('list omits the disabled block when nothing is disabled', async () => {
    const r = await runSourcesCommand(['list'], fakeDeps());
    assert.equal(r.out.length, 1);
    assert.match(r.out[0]!, /sources enabled/);
  });

  it('enable all revives every disabled source', async () => {
    const r = await runSourcesCommand(['enable', 'all'], fakeDeps());
    assert.equal(r.code, 0);
    assert.equal(r.out[0], 're-enabled 2 disabled source(s)');
  });

  it('enable <id> reports success and the miss case', async () => {
    const hit = await runSourcesCommand(['enable', '1'], fakeDeps());
    assert.equal(hit.out[0], 're-enabled source #1');
    const miss = await runSourcesCommand(['enable', '2'], fakeDeps());
    assert.equal(miss.out[0], 'no source with id 2');
  });

  it('enable requires a target', async () => {
    const r = await runSourcesCommand(['enable'], fakeDeps());
    assert.equal(r.code, 1);
    assert.match(r.err[0]!, /usage: sources enable/);
  });

  it('enable rejects a non-numeric, non-"all" target', async () => {
    const r = await runSourcesCommand(['enable', 'xyz'], fakeDeps());
    assert.equal(r.code, 1);
    assert.match(r.err[0]!, /invalid id: "xyz"/);
  });

  it('an unknown command prints usage and exits non-zero', async () => {
    const r = await runSourcesCommand(['frobnicate'], fakeDeps());
    assert.equal(r.code, 1);
    assert.match(r.err[0]!, /usage: sources <seed \| import/);
  });

  it('no command prints usage and exits non-zero', async () => {
    const r = await runSourcesCommand([], fakeDeps());
    assert.equal(r.code, 1);
    assert.match(r.err[0]!, /usage: sources <seed/);
  });
});
