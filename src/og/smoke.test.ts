import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { OgImageRenderer } from '../core/ports.js';
import { OG_SMOKE_CARD, OG_SMOKE_WARNING, runOgSmokeRender } from './smoke.js';

type OgCard = Parameters<OgImageRenderer['render']>[0];

describe('runOgSmokeRender', () => {
  it('renders the synthetic card once and does not warn on success', async () => {
    const cards: OgCard[] = [];
    const warnings: string[] = [];
    const renderer: Pick<OgImageRenderer, 'render'> = {
      render: async (card) => {
        cards.push(card);
        return Buffer.from('png');
      },
    };

    await runOgSmokeRender(renderer, (message) => warnings.push(message));

    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0], OG_SMOKE_CARD);
    assert.equal(cards[0]?.kind, 'site');
    assert.ok(!Number.isNaN(Date.parse(String(cards[0]?.createdAt))));
    assert.deepEqual(warnings, []);
  });

  it('does not reject and warns once with a sanitized message when render rejects', async () => {
    const secret = 'ERR_DLOPEN_FAILED /secret/path/resvg.linux-x64-musl.node';
    const warnings: string[] = [];
    const renderer: Pick<OgImageRenderer, 'render'> = {
      render: async () => {
        throw new Error(secret);
      },
    };

    await assert.doesNotReject(runOgSmokeRender(renderer, (message) => warnings.push(message)));

    assert.equal(warnings.length, 1);
    assert.equal(warnings[0], OG_SMOKE_WARNING);
    assert.ok(!warnings[0]?.includes(secret));
    assert.match(warnings[0] ?? '', /OG/);
    assert.match(warnings[0] ?? '', /resvg/);
  });

  it('does not reject and warns once when render throws synchronously', async () => {
    const secret = 'Error: GLIBC_2.38 not found';
    const warnings: string[] = [];
    const renderer: Pick<OgImageRenderer, 'render'> = {
      render: () => {
        throw new Error(secret);
      },
    };

    await assert.doesNotReject(runOgSmokeRender(renderer, (message) => warnings.push(message)));

    assert.equal(warnings.length, 1);
    assert.equal(warnings[0], OG_SMOKE_WARNING);
    assert.ok(!warnings[0]?.includes(secret));
    assert.ok(!warnings[0]?.includes(OG_SMOKE_CARD.title));
  });
});
