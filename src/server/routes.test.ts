// Integration test: real Fastify app + real (in-memory) SQLite.
// Env must be set BEFORE the app modules are imported — hence dynamic imports.
process.env.DB_PATH = ':memory:';
process.env.API_TOKEN = 'test-secret';

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';

const { buildApp } = await import('./app.js');
const { db } = await import('../db/client.js');
const { posts, runs } = await import('../db/schema.js');

const AUTH = { authorization: 'Bearer test-secret' };
let app: FastifyInstance;

before(async () => {
  app = await buildApp({ logger: false });
  // One draft (id 1) and one published post (id 2).
  await db.insert(posts).values([
    {
      kind: 'site',
      title: 'Test digest',
      slug: 'test-digest',
      summary: 'sum',
      body: 'body',
      itemIds: '[1]',
      model: 'test-model',
      status: 'draft',
      createdAt: new Date().toISOString(),
    },
    {
      kind: 'site',
      title: 'Published digest',
      slug: 'published-digest',
      summary: 'pub',
      body: 'pub body',
      itemIds: '[2]',
      topics: JSON.stringify(['models', 'research']),
      model: 'test-model',
      status: 'published',
      createdAt: new Date().toISOString(),
    },
  ]);
});

after(async () => {
  await app.close();
});

describe('GET /health', () => {
  it('returns a minimal { status } for an anonymous probe (no internals leaked)', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.status, 'ok');
    // Operational internals are for trusted callers only.
    assert.equal(body.db, undefined);
    assert.equal(body.pipelineRunning, undefined);
    assert.equal(body.nextScheduledRun, undefined);
    assert.equal(body.lastRun, undefined);
  });

  it('reports the full shape (db check + run introspection) to a trusted caller', async () => {
    const res = await app.inject({ method: 'GET', url: '/health', headers: AUTH });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.db, 'ok');
    assert.equal(body.pipelineRunning, false);
  });
});

describe('GET /api/posts (draft visibility)', () => {
  it('shows only published posts to untrusted callers', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts' });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.posts.length, 1, 'the draft is hidden, the published one shows');
    assert.equal(body.posts[0].status, 'published');
  });

  it('shows drafts to a trusted (Bearer) caller', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts', headers: AUTH });
    assert.equal(res.json().posts.length, 2);
  });

  it('lets a trusted caller filter by status', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts?status=draft', headers: AUTH });
    assert.equal(res.json().posts.length, 1);
    assert.equal(res.json().posts[0].status, 'draft');
  });

  it('rejects an invalid limit via schema validation', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts?limit=-5' });
    assert.equal(res.statusCode, 400);
  });

  it('404s a draft for untrusted callers, returns it for trusted', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/posts/1' });
    assert.equal(anon.statusCode, 404, 'draft is invisible to the public');
    const trusted = await app.inject({ method: 'GET', url: '/api/posts/1', headers: AUTH });
    assert.equal(trusted.statusCode, 200);
  });

  it('returns 404 for a missing post', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts/999' });
    assert.equal(res.statusCode, 404);
  });
});

describe('GET /api/posts/search (draft visibility)', () => {
  it('does not return drafts to untrusted search', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts/search?q=digest' });
    assert.equal(res.statusCode, 200);
    // Only the published 'Published digest' matches for the public.
    assert.ok(res.json().posts.every((p: { status: string }) => p.status === 'published'));
  });

  it('returns drafts to trusted search', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts/search?q=digest', headers: AUTH });
    assert.equal(res.json().posts.length, 2);
  });

  it('400s without q', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts/search' });
    assert.equal(res.statusCode, 400);
  });
});

describe('GET /feed.xml', () => {
  it('strips XML-illegal characters from feed descriptions', async () => {
    const { eq } = await import('drizzle-orm');
    try {
      await db.update(posts).set({ summary: 'Hi \u{1F600} &\tok\uFFFE\uFFFF' }).where(eq(posts.id, 2));
      const res = await app.inject({ method: 'GET', url: '/feed.xml' });
      assert.equal(res.statusCode, 200);
      assert.ok(res.body.includes('<description>Hi \u{1F600} &amp;\tok</description>'));
      assert.ok(!res.body.includes('\uFFFE'));
      assert.ok(!res.body.includes('\uFFFF'));
    } finally {
      await db.update(posts).set({ summary: 'pub' }).where(eq(posts.id, 2));
    }
  });

  it('serves a feed with an absolute link for published posts only', async () => {
    const res = await app.inject({ method: 'GET', url: '/feed.xml' });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] as string, /application\/rss\+xml/);
    assert.match(res.body, /<link>https?:\/\//, 'channel link is absolute');
    assert.match(res.body, /Published digest/);
    assert.doesNotMatch(res.body, /Test digest/, 'draft excluded from the feed');
  });
});

describe('regenerate validation', () => {
  it('rejects kind=site at schema validation (would duplicate the digest)', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/posts/2/regenerate?kind=site', headers: AUTH });
    assert.equal(res.statusCode, 400);
  });

  it('requires auth for a valid kind', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/posts/2/regenerate?kind=linkedin' });
    assert.equal(res.statusCode, 401);
  });
});

describe('publish workflow + auth', () => {
  it('rejects publish without a token', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/posts/1/publish' });
    assert.equal(res.statusCode, 401);
  });

  it('publishes and unpublishes with a valid token', async () => {
    const pub = await app.inject({ method: 'POST', url: '/api/posts/1/publish', headers: AUTH });
    assert.equal(pub.statusCode, 200);
    assert.equal(pub.json().status, 'published');

    const unpub = await app.inject({ method: 'POST', url: '/api/posts/1/unpublish', headers: AUTH });
    assert.equal(unpub.json().status, 'draft');
  });

  it('404s on publishing a missing post (with token)', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/posts/999/publish', headers: AUTH });
    assert.equal(res.statusCode, 404);
  });
});

describe('slug uniqueness', () => {
  it('ensureUniqueSlug appends a numeric suffix on collision', async () => {
    const { PostsRepository } = await import('../db/posts-repository.js');
    const repo = new PostsRepository();
    assert.equal(await repo.ensureUniqueSlug('test-digest'), 'test-digest-2');
    assert.equal(await repo.ensureUniqueSlug('brand-new'), 'brand-new');
  });
});

describe('AI-content disclosure', () => {
  it('exposes aiGenerated + aiDisclosure on a serialized post', async () => {
    const body = (await app.inject({ method: 'GET', url: '/api/posts/2' })).json();
    assert.equal(body.aiGenerated, true);
    assert.ok(typeof body.aiDisclosure === 'string' && body.aiDisclosure.length > 0);
  });

  it('carries the disclosure in the RSS channel description', async () => {
    const res = await app.inject({ method: 'GET', url: '/feed.xml' });
    assert.match(res.body, /<description>Synthesized AI news digests\. .+<\/description>/);
  });
});

describe('topics taxonomy', () => {
  it('serializes topics as an array on a post', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts/2' });
    assert.deepEqual(res.json().topics, ['models', 'research']);
  });

  it('filters the post list by ?topic', async () => {
    const hit = await app.inject({ method: 'GET', url: '/api/posts?topic=models' });
    assert.equal(hit.json().posts.length, 1);
    assert.equal(hit.json().posts[0].id, 2);
    const miss = await app.inject({ method: 'GET', url: '/api/posts?topic=nonexistent' });
    assert.equal(miss.json().posts.length, 0);
  });

  it('filters the RSS feed by ?topic and emits <category> tags', async () => {
    const res = await app.inject({ method: 'GET', url: '/feed.xml?topic=models' });
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /<category>models<\/category>/);
    assert.match(res.body, /Published digest/);
    const miss = await app.inject({ method: 'GET', url: '/feed.xml?topic=nonexistent' });
    assert.doesNotMatch(miss.body, /Published digest/);
  });
});

describe('GET /og/posts/:id.png', () => {
  const isPng = (buf: Buffer): boolean =>
    buf.length > 1000 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;

  it('renders a PNG card for a published post', async () => {
    const res = await app.inject({ method: 'GET', url: '/og/posts/2.png' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/png');
    assert.match(res.headers['cache-control'] as string, /max-age=60/);
    // helmet's same-origin default is overridden so the image embeds cross-origin.
    assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin');
    assert.ok(isPng(res.rawPayload), 'body is a PNG');
  });

  it('hides a draft card from the public but serves it to a trusted caller', async () => {
    const anon = await app.inject({ method: 'GET', url: '/og/posts/1.png' });
    assert.equal(anon.statusCode, 404);
    const trusted = await app.inject({ method: 'GET', url: '/og/posts/1.png', headers: AUTH });
    assert.equal(trusted.statusCode, 200);
    assert.ok(isPng(trusted.rawPayload));
    // A draft card rendered for a reviewer must not be publicly cacheable.
    assert.equal(trusted.headers['cache-control'], undefined);
  });

  it('404s an unknown id', async () => {
    const res = await app.inject({ method: 'GET', url: '/og/posts/9999.png' });
    assert.equal(res.statusCode, 404);
  });

  it('exposes a relative ogImageUrl on serialized posts', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts/2' });
    assert.equal(res.json().ogImageUrl, '/og/posts/2.png');
  });

  describe('conditional GET', () => {
    const PUBLIC = '/og/posts/2.png';
    const publicEtag = async (): Promise<string> => {
      const res = await app.inject({ method: 'GET', url: PUBLIC });
      return res.headers.etag as string;
    };

    it('sends a quoted strong SHA-256 ETag of the PNG bytes on public responses', async () => {
      const { createHash } = await import('node:crypto');
      const res = await app.inject({ method: 'GET', url: PUBLIC });
      assert.equal(res.statusCode, 200);
      const etag = res.headers.etag as string;
      assert.equal(etag, `"${createHash('sha256').update(res.rawPayload).digest('base64url')}"`);
      const again = await app.inject({ method: 'GET', url: PUBLIC });
      assert.equal(again.headers.etag, etag, 'ETag is stable across requests');
    });

    const matching: Array<[string, (etag: string) => string]> = [
      ['an exact match', (etag) => etag],
      ['a weak match', (etag) => `W/${etag}`],
      ['a match inside a comma-separated list', (etag) => `"nope", W/"other",${etag} `],
      ['the wildcard', () => '*'],
    ];
    for (const [label, build] of matching) {
      it(`returns an empty 304 for ${label}`, async () => {
        const etag = await publicEtag();
        const res = await app.inject({ method: 'GET', url: PUBLIC, headers: { 'if-none-match': build(etag) } });
        assert.equal(res.statusCode, 304);
        assert.equal(res.rawPayload.length, 0);
        assert.equal(res.headers.etag, etag);
        assert.match(res.headers['cache-control'] as string, /max-age=60/);
      });
    }

    it('serves the full PNG when no tag matches', async () => {
      const etag = await publicEtag();
      const res = await app.inject({ method: 'GET', url: PUBLIC, headers: { 'if-none-match': '"nope", W/"other"' } });
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers.etag, etag);
      assert.ok(isPng(res.rawPayload));
    });

    it('never sends an ETag or 304 to a trusted caller, draft or published', async () => {
      for (const url of ['/og/posts/1.png', PUBLIC]) {
        const res = await app.inject({ method: 'GET', url, headers: { ...AUTH, 'if-none-match': '*' } });
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers.etag, undefined);
        assert.ok(isPng(res.rawPayload));
      }
    });

    it('keeps hidden and unknown cards 404 even for a wildcard', async () => {
      for (const url of ['/og/posts/1.png', '/og/posts/9999.png']) {
        const res = await app.inject({ method: 'GET', url, headers: { 'if-none-match': '*' } });
        assert.equal(res.statusCode, 404);
        assert.equal(res.headers.etag, undefined);
      }
    });
  });
});

describe('engagement events + analytics', () => {
  it('records an event for a published post', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/posts/2/events', payload: { type: 'view' } });
    assert.equal(res.statusCode, 202);
    assert.equal(res.json().status, 'recorded');
  });

  it('rejects an unknown event type at schema validation', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/posts/2/events', payload: { type: 'bogus' } });
    assert.equal(res.statusCode, 400);
  });

  it('404s an event for a missing post', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/posts/9999/events', payload: { type: 'view' } });
    assert.equal(res.statusCode, 404);
  });

  it('hides a draft from public events but accepts them from a trusted caller', async () => {
    const anon = await app.inject({ method: 'POST', url: '/api/posts/1/events', payload: { type: 'click' } });
    assert.equal(anon.statusCode, 404, 'a draft must not accept (or reveal) public events');
    const trusted = await app.inject({
      method: 'POST',
      url: '/api/posts/1/events',
      payload: { type: 'click' },
      headers: AUTH,
    });
    assert.equal(trusted.statusCode, 202);
  });

  it('aggregates only published-post events at /api/analytics (no draft leak)', async () => {
    // Recorded above: post 2 'view' (published) counts; post 1 'click' was on a
    // DRAFT, so it is excluded from the analytics entirely. The endpoint is
    // auth-gated (S5), so the operator reads it with a token.
    const res = await app.inject({ method: 'GET', url: '/api/analytics', headers: AUTH });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.totalEvents, 1);
    assert.equal(body.funnel.views, 1);
    assert.equal(body.funnel.impressions, 0);
    assert.equal(body.funnel.ctr, 0, 'no impressions → CTR is 0, not NaN');
    const types = new Map(body.byType.map((r: { type: string; count: number }) => [r.type, r.count]));
    assert.equal(types.get('view'), 1);
    assert.equal(types.get('click'), undefined, 'the draft-only click is not surfaced');
    assert.equal(body.topPosts.length, 1);
    assert.equal(body.topPosts[0].id, 2);
    assert.ok(
      !body.topPosts.some((p: { id: number }) => p.id === 1),
      "the draft post's title must never leak via public analytics",
    );
  });
});

describe('PATCH /api/posts/:id (draft editing)', () => {
  let editId: number;

  before(async () => {
    const [row] = await db
      .insert(posts)
      .values({
        kind: 'site',
        title: 'Editable draft',
        slug: null,
        summary: 's',
        body: 'original body',
        itemIds: '[1]',
        model: 'test-model',
        status: 'draft',
        createdAt: new Date().toISOString(),
      })
      .returning({ id: posts.id });
    editId = row!.id;
  });

  it('requires auth', async () => {
    const res = await app.inject({ method: 'PATCH', url: `/api/posts/${editId}`, payload: { title: 'x' } });
    assert.equal(res.statusCode, 401);
  });

  it('rejects an empty body and unknown fields via schema', async () => {
    const empty = await app.inject({ method: 'PATCH', url: `/api/posts/${editId}`, payload: {}, headers: AUTH });
    assert.equal(empty.statusCode, 400, 'minProperties forbids a no-op patch');
    const unknown = await app.inject({
      method: 'PATCH',
      url: `/api/posts/${editId}`,
      payload: { slug: 'hacked' },
      headers: AUTH,
    });
    assert.equal(unknown.statusCode, 400, 'slug is not editable');
  });

  it('404s a missing post', async () => {
    const res = await app.inject({ method: 'PATCH', url: '/api/posts/99999', payload: { title: 'x' }, headers: AUTH });
    assert.equal(res.statusCode, 404);
  });

  it('edits the listed fields and returns the serialized post', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/posts/${editId}`,
      payload: { title: 'Edited title', topics: ['agents'], hashtags: ['#z'], body: 'edited zzunique body' },
      headers: AUTH,
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.title, 'Edited title');
    assert.deepEqual(body.topics, ['agents']);
    assert.deepEqual(body.hashtags, ['#z']);
  });

  it('re-indexes FTS on edit (the edited body is searchable)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/posts/search?q=zzunique', headers: AUTH });
    assert.equal(res.statusCode, 200);
    assert.ok(
      res.json().posts.some((p: { id: number }) => p.id === editId),
      'the FTS update trigger picked up the edited body',
    );
  });
});

describe('operational read endpoints are auth-gated (S5)', () => {
  before(async () => {
    // A finished run carrying a raw error message — the operator sees the run,
    // but the error text must never be serialized to any client.
    await db.insert(runs).values({
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      status: 'error',
      error: 'SQLITE_INTERNAL: secret driver detail must not leak',
    });
  });

  for (const url of ['/api/runs', '/api/usage', '/api/analytics']) {
    it(`401s an anonymous ${url}`, async () => {
      const res = await app.inject({ method: 'GET', url });
      assert.equal(res.statusCode, 401);
    });

    it(`200s a trusted ${url}`, async () => {
      const res = await app.inject({ method: 'GET', url, headers: AUTH });
      assert.equal(res.statusCode, 200);
    });
  }

  it('redacts the raw runs.error column from /api/runs even for a trusted caller', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/runs', headers: AUTH });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.ok(body.runs.length > 0, 'the seeded error run is returned');
    const errored = body.runs.find((r: { status: string }) => r.status === 'error');
    assert.ok(errored, 'the error run is present');
    assert.equal(errored.error, undefined, 'the raw error text is stripped');
    // And nowhere in the serialized payload does the secret detail appear.
    assert.doesNotMatch(res.body, /secret driver detail/);
  });

  it('serves a single run by id and redacts its error (GET /api/runs/:id)', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/runs', headers: AUTH });
    const seeded = list.json().runs.find((r: { status: string }) => r.status === 'error');
    assert.ok(seeded, 'the seeded error run is listed');
    const res = await app.inject({ method: 'GET', url: `/api/runs/${seeded.id}`, headers: AUTH });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.id, seeded.id);
    assert.equal(body.error, undefined, 'the raw error text is stripped');
    assert.doesNotMatch(res.body, /secret driver detail/);
  });

  it('404s an unknown run id (GET /api/runs/:id)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/runs/999999', headers: AUTH });
    assert.equal(res.statusCode, 404);
  });

  it('401s an anonymous GET /api/runs/:id', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/runs/1' });
    assert.equal(res.statusCode, 401);
  });
});
