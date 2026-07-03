import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';
import type { NewsItem } from '../db/schema.js';
import type { StoryCluster, SynthesisOutcome } from '../core/types.js';
import { LinkedInPostGenerator } from './linkedin.js';

const synthesis: SynthesisOutcome = {
  post: { title: 'Digest', slug: 'digest', summary: 'sum', body: 'Body [1]', topics: ['models'] },
  usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  promptVersion: 'synth-v1',
};

const clusters: StoryCluster[] = [
  {
    primary: {
      id: 1,
      title: 'Story',
      source: 'OpenAI',
      url: 'https://example.com/story',
      summary: null,
      contentHash: '',
      publishedAt: null,
      fetchedAt: '',
      status: 'new',
    } satisfies NewsItem,
    duplicates: [],
  },
];

/**
 * Fake client for the streaming path: `messages.stream(params)` returns an
 * object whose `.finalMessage()` resolves to the next canned response, so a call
 * sequence models the refusal-retry (first call refuses, second succeeds). A
 * single argument is treated as a one-element sequence; extra calls beyond the
 * sequence reuse the last response.
 */
function fakeClient(...responses: Record<string, unknown>[]): () => Anthropic {
  let call = 0;
  const client = {
    messages: {
      stream: () => {
        const response = responses[Math.min(call, responses.length - 1)];
        call += 1;
        return { finalMessage: async () => response };
      },
    },
  } as unknown as Anthropic;
  return () => client;
}

const parsedLinkedIn = {
  text: 'Hook\n\nBody #AI',
  hashtags: ['#AI'],
  firstComment: 'Links: [1] https://example.com/story',
};

const okUsage = { input_tokens: 200, output_tokens: 80, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

describe('LinkedInPostGenerator', () => {
  it('maps the parsed output into a GeneratedPost with own usage and prompt version', async () => {
    const generator = new LinkedInPostGenerator(
      fakeClient({
        stop_reason: 'end_turn',
        parsed_output: {
          text: 'Hook\n\nBody #AI',
          hashtags: ['#AI'],
          firstComment: 'Links: [1] https://example.com/story',
        },
        usage: okUsage,
      }),
    );
    const post = await generator.generate(synthesis, clusters);
    assert.equal(post.kind, 'linkedin');
    assert.equal(post.title, 'Digest');
    assert.equal(post.body, 'Hook\n\nBody #AI');
    assert.deepEqual(post.hashtags, ['#AI']);
    assert.equal(post.usage.inputTokens, 200);
    assert.ok(post.promptVersion && post.promptVersion !== 'synth-v1', 'carries its own prompt version');
  });

  it('retries once on refusal, then succeeds', async () => {
    const generator = new LinkedInPostGenerator(
      fakeClient(
        { stop_reason: 'refusal', parsed_output: null, usage: okUsage },
        { stop_reason: 'end_turn', parsed_output: parsedLinkedIn, usage: okUsage },
      ),
    );
    const post = await generator.generate(synthesis, clusters);
    assert.equal(post.body, 'Hook\n\nBody #AI');
  });

  it('throws when both attempts refuse (retry exhausted)', async () => {
    const generator = new LinkedInPostGenerator(
      fakeClient(
        { stop_reason: 'refusal', parsed_output: null, usage: okUsage },
        { stop_reason: 'refusal', parsed_output: null, usage: okUsage },
      ),
    );
    await assert.rejects(() => generator.generate(synthesis, clusters), /refused/);
  });

  it('throws on max_tokens truncation', async () => {
    const generator = new LinkedInPostGenerator(
      fakeClient({ stop_reason: 'max_tokens', parsed_output: null, usage: okUsage }),
    );
    await assert.rejects(() => generator.generate(synthesis, clusters), /max_tokens/);
  });

  it("flags needs_review (not throws) when the post exceeds LinkedIn's 3000-char limit", async () => {
    const generator = new LinkedInPostGenerator(
      fakeClient({
        stop_reason: 'end_turn',
        parsed_output: { ...parsedLinkedIn, text: 'x'.repeat(3001) },
        usage: okUsage,
      }),
    );
    const post = await generator.generate(synthesis, clusters);
    assert.equal(post.needsReview, true);
    assert.equal(post.body.length, 3001, 'body is preserved, not truncated');
  });

  it('leaves needsReview falsy for a post at or under the limit', async () => {
    const generator = new LinkedInPostGenerator(
      fakeClient({
        stop_reason: 'end_turn',
        parsed_output: { ...parsedLinkedIn, text: 'x'.repeat(3000) },
        usage: okUsage,
      }),
    );
    const post = await generator.generate(synthesis, clusters);
    assert.ok(!post.needsReview);
  });
});
