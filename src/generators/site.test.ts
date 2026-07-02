import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SynthesisOutcome } from '../core/types.js';
import { SitePostGenerator } from './site.js';

const synthesis: SynthesisOutcome = {
  post: {
    title: 'Daily AI Digest',
    slug: 'daily-ai-digest',
    summary: 'What happened in AI today.',
    body: 'TL;DR\n\n## Models\nBody [1]',
    topics: ['models', 'policy'],
  },
  usage: { inputTokens: 120, outputTokens: 60, cacheReadTokens: 10, cacheWriteTokens: 5 },
  promptVersion: 'synth-v3',
};

describe('SitePostGenerator', () => {
  it('exposes its channel kind', () => {
    assert.equal(new SitePostGenerator().kind, 'site');
  });

  it('republishes the digest verbatim and attributes the synthesis usage (no extra LLM call)', async () => {
    const post = await new SitePostGenerator().generate(synthesis);
    assert.equal(post.kind, 'site');
    assert.equal(post.title, synthesis.post.title);
    assert.equal(post.slug, synthesis.post.slug);
    assert.equal(post.summary, synthesis.post.summary);
    assert.equal(post.body, synthesis.post.body);
    assert.deepEqual(post.topics, ['models', 'policy']);
    assert.equal(post.usage, synthesis.usage, 'reuses the synthesis usage as its own');
    assert.equal(post.promptVersion, 'synth-v3');
  });

  it('carries no channel-specific fields (no first comment, no hashtags)', async () => {
    const post = await new SitePostGenerator().generate(synthesis);
    assert.equal(post.firstComment, null);
    assert.equal(post.hashtags, null);
  });
});
