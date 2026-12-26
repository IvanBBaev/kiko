process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

const { SourcesRepository } = await import('./sources-repository.js');
const repo = new SourcesRepository();

before(async () => {
  await repo.add({ name: 'Alpha', url: 'https://alpha.example/feed' });
  await repo.add({ name: 'Beta', url: 'https://beta.example/feed' });
});

describe('SourcesRepository', () => {
  it('adds a source and dedupes by url (idempotent import)', async () => {
    assert.equal(await repo.add({ name: 'New', url: 'https://new.example/feed' }), true);
    assert.equal(await repo.add({ name: 'New again', url: 'https://new.example/feed' }), false);
  });

  it('lists only enabled sources', async () => {
    const enabled = await repo.listEnabled();
    assert.ok(enabled.length >= 2);
    assert.ok(enabled.every((s) => s.enabled === true));
  });

  it('counts total and enabled', async () => {
    const c = await repo.count();
    assert.ok(c.total >= 3);
    assert.equal(c.enabled, c.total, 'all are enabled before any disable');
  });

  it('stores the first 500 code points of a failure without splitting a pair', async () => {
    const url = 'https://unicode.example/feed';
    await repo.add({ name: 'Unicode', url });
    const source = (await repo.listEnabled()).find((x) => x.url === url)!;
    const prefix = 'x'.repeat(499) + '🚀';
    await repo.recordError(source.id, prefix + 'more', 5);
    const after = (await repo.listEnabled()).find((x) => x.id === source.id)!;
    assert.equal(after.lastError, prefix);
  });

  it('recordOk clears the failure state', async () => {
    const s = (await repo.listEnabled()).find((x) => x.url === 'https://alpha.example/feed')!;
    await repo.recordError(s.id, 'boom', 5);
    await repo.recordOk(s.id);
    const after = (await repo.listEnabled()).find((x) => x.id === s.id)!;
    assert.equal(after.errorCount, 0);
    assert.equal(after.lastError, null);
    assert.ok(after.lastOkAt);
  });

  it('auto-disables a source once it hits the error threshold', async () => {
    await repo.add({ name: 'Flaky', url: 'https://flaky.example/feed' });
    const s = (await repo.listEnabled()).find((x) => x.url === 'https://flaky.example/feed')!;
    await repo.recordError(s.id, 'down', 3); // 1
    await repo.recordError(s.id, 'down', 3); // 2 — still enabled
    assert.ok(
      (await repo.listEnabled()).some((x) => x.id === s.id),
      'enabled below threshold',
    );
    await repo.recordError(s.id, 'down', 3); // 3 — disabled
    assert.equal(
      (await repo.listEnabled()).find((x) => x.id === s.id),
      undefined,
      'disabled at threshold',
    );
    assert.equal((await repo.count()).enabled, (await repo.count()).total - 1);
  });

  it('dedupes trailing-slash URL variants via normalization', async () => {
    assert.equal(await repo.add({ name: 'Norm', url: 'https://norm.example/feed' }), true);
    assert.equal(await repo.add({ name: 'Norm slash', url: 'https://norm.example/feed/' }), false);
  });

  it('re-enables an auto-disabled source and clears its error state', async () => {
    await repo.add({ name: 'Dead', url: 'https://dead.example/feed' });
    const s = (await repo.listEnabled()).find((x) => x.url === 'https://dead.example/feed')!;
    await repo.recordError(s.id, 'gone', 1); // threshold 1 → disabled immediately
    assert.ok(
      (await repo.listDisabled()).some((x) => x.id === s.id),
      'disabled after error',
    );

    assert.equal(await repo.reEnable(s.id), true);
    const after = (await repo.listEnabled()).find((x) => x.id === s.id)!;
    assert.equal(after.enabled, true);
    assert.equal(after.errorCount, 0);
    assert.equal(after.lastError, null);
  });

  it('reEnable returns false for an unknown id', async () => {
    assert.equal(await repo.reEnable(999_999), false);
  });

  it('reEnableAll revives every disabled source at once', async () => {
    await repo.add({ name: 'D1', url: 'https://d1.example/feed' });
    await repo.add({ name: 'D2', url: 'https://d2.example/feed' });
    for (const url of ['https://d1.example/feed', 'https://d2.example/feed']) {
      const s = (await repo.listEnabled()).find((x) => x.url === url)!;
      await repo.recordError(s.id, 'down', 1);
    }
    assert.ok((await repo.listDisabled()).length >= 2, 'some sources disabled');
    assert.ok((await repo.reEnableAll()) >= 2, 'revived count reported');
    assert.equal((await repo.listDisabled()).length, 0, 'none left disabled');
  });
});
