// getAnthropicClient constructs the SDK client, which resolves auth from the
// environment — set a dummy key so construction succeeds without a network call.
process.env.ANTHROPIC_API_KEY = 'sk-ant-test-key';

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';

const { getAnthropicClient, hasAnthropicCredentials, extractUsage } = await import('./client.js');

describe('getAnthropicClient', () => {
  it('lazily constructs a single shared client (singleton)', () => {
    const a = getAnthropicClient();
    const b = getAnthropicClient();
    assert.equal(a, b, 'reuses the same instance across calls');
  });
});

describe('hasAnthropicCredentials', () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  const savedToken = process.env.ANTHROPIC_AUTH_TOKEN;

  afterEach(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
    if (savedToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
    else process.env.ANTHROPIC_AUTH_TOKEN = savedToken;
  });

  it('is true when ANTHROPIC_API_KEY is set', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-x';
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    assert.equal(hasAnthropicCredentials(), true);
  });

  it('is true when only ANTHROPIC_AUTH_TOKEN is set', () => {
    delete process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_AUTH_TOKEN = 'token-x';
    assert.equal(hasAnthropicCredentials(), true);
  });

  it('is false when neither credential is present', () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    assert.equal(hasAnthropicCredentials(), false);
  });
});

describe('extractUsage', () => {
  it('defaults cache read/write tokens to 0 when the SDK omits them', () => {
    const usage = { input_tokens: 12, output_tokens: 5 } as unknown as Anthropic.Usage;
    assert.deepEqual(extractUsage(usage), {
      inputTokens: 12,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  });

  it('passes through cache read/write tokens when present', () => {
    const usage = {
      input_tokens: 12,
      output_tokens: 5,
      cache_read_input_tokens: 9,
      cache_creation_input_tokens: 4,
    } as unknown as Anthropic.Usage;
    const totals = extractUsage(usage);
    assert.equal(totals.cacheReadTokens, 9);
    assert.equal(totals.cacheWriteTokens, 4);
  });
});
