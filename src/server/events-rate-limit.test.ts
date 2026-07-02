// The public POST events endpoint is the cheapest amplification target (the only
// unauthenticated write), so it carries a per-IP rate limit tighter than the
// global one. This file drives that limit from a low value to prove it engages.
// Env must be set BEFORE the app modules import config — hence dynamic imports.
process.env.DB_PATH = ':memory:';
process.env.EVENTS_RATE_LIMIT_MAX = '2';
// A high global cap so the per-route events cap (not the global one) is what trips.
process.env.RATE_LIMIT_MAX = '1000';
delete process.env.API_TOKEN;

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';

const { buildApp } = await import('./app.js');
const { db } = await import('../db/client.js');
const { posts } = await import('../db/schema.js');

let app: FastifyInstance;

before(async () => {
  app = await buildApp({ logger: false });
  await db.insert(posts).values({
    kind: 'site',
    title: 'Published',
    slug: 'published',
    summary: 's',
    body: 'b',
    itemIds: '[1]',
    model: 'test-model',
    status: 'published',
    createdAt: new Date().toISOString(),
  });
});

after(async () => {
  await app.close();
});

describe('POST /api/posts/:id/events rate limit (S3)', () => {
  it('429s once the per-IP per-minute cap is exceeded', async () => {
    const post = () => app.inject({ method: 'POST', url: '/api/posts/1/events', payload: { type: 'view' } });
    // The two requests inside the window are accepted...
    assert.equal((await post()).statusCode, 202);
    assert.equal((await post()).statusCode, 202);
    // ...the third is rate-limited rather than writing another telemetry row.
    const third = await post();
    assert.equal(third.statusCode, 429, 'the events endpoint is capped tighter than the global limiter');
  });

  it('does not throttle unrelated read routes with its (low) per-route cap', async () => {
    // The tight cap is scoped to the events route; reads use the (high) global cap.
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({ method: 'GET', url: '/api/posts/1' });
      assert.equal(res.statusCode, 200, 'GET /api/posts is not affected by the events cap');
    }
  });
});
