// Env must be set BEFORE the app module (which imports config at load) is imported.
process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { assertAuthConfig, isPublicBind } = await import('./app.js');

describe('isPublicBind', () => {
  it('treats loopback and no-host binds as local', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1', '', undefined]) {
      assert.equal(isPublicBind(host), false, `${String(host)} should be local`);
    }
  });

  it('treats a wildcard / external address as public', () => {
    assert.equal(isPublicBind('0.0.0.0'), true);
    assert.equal(isPublicBind('::'), true);
    assert.equal(isPublicBind('10.0.0.5'), true);
  });
});

describe('assertAuthConfig (fail closed on a public bind)', () => {
  it('throws when bound to a public host without a token', () => {
    assert.throws(() => assertAuthConfig({ host: '0.0.0.0', token: null }), /Refusing to start.*API_TOKEN/s);
  });

  it('allows a public bind when a token is present', () => {
    assert.doesNotThrow(() => assertAuthConfig({ host: '0.0.0.0', token: 'secret' }));
  });

  it('allows a localhost bind without a token (dev)', () => {
    for (const host of ['localhost', '127.0.0.1', '::1']) {
      assert.doesNotThrow(() => assertAuthConfig({ host, token: null }));
    }
  });

  it('allows a localhost bind with a token', () => {
    assert.doesNotThrow(() => assertAuthConfig({ host: '127.0.0.1', token: 'secret' }));
  });
});
