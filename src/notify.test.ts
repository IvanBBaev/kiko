// notify is a no-op unless WEBHOOK_URL is configured; config reads it at import.
process.env.WEBHOOK_URL = 'https://hook.example/notify';

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

const { notify } = await import('./notify.js');

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// notify is fire-and-forget; let the queued microtask/promise settle.
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('notify', () => {
  it('POSTs a JSON event envelope to the configured webhook', async () => {
    const calls: { url: unknown; init: RequestInit | undefined }[] = [];
    globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
      const [input, init] = args;
      calls.push({ url: input, init });
      return new Response(null, { status: 204 });
    };

    notify('run.failed', { runId: 7 });
    await flush();

    assert.equal(calls.length, 1, 'fetch was called once');
    const call = calls[0]!;
    assert.equal(call.url, 'https://hook.example/notify');
    assert.equal(call.init?.method, 'POST');
    assert.equal((call.init?.headers as Record<string, string>)['Content-Type'], 'application/json');
    const body = JSON.parse(call.init?.body as string) as { event: string; timestamp: string; data: unknown };
    assert.equal(body.event, 'run.failed');
    assert.deepEqual(body.data, { runId: 7 });
    assert.ok(body.timestamp, 'includes an ISO timestamp');
  });

  it('swallows webhook failures instead of throwing into the pipeline', async () => {
    globalThis.fetch = async () => {
      throw new Error('connection refused');
    };

    assert.doesNotThrow(() => notify('post.published', { id: 1 }));
    await flush(); // the rejection is handled by the internal .catch — no unhandled rejection
  });
});
