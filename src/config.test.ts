import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bool, int, oneOf } from './config.js';

describe('int', () => {
  it('returns the fallback for unset/empty', () => {
    assert.equal(int('X', undefined, 5), 5);
    assert.equal(int('X', '', 5), 5);
  });

  it('parses a valid integer', () => {
    assert.equal(int('X', '42', 0), 42);
  });

  it('throws on a non-integer', () => {
    assert.throws(() => int('X', '3.14', 0), /not an integer/);
    assert.throws(() => int('X', 'abc', 0), /not an integer/);
  });

  it('throws below the minimum', () => {
    assert.throws(() => int('X', '-1', 0), /below the minimum/);
    assert.throws(() => int('PORT', '0', 3000, 1), /below the minimum/);
  });

  it('throws above the maximum when a ceiling is given', () => {
    assert.throws(() => int('FETCH_CONCURRENCY', '100000', 24, 1, 64), /above the maximum/);
  });

  it('accepts a value at the maximum', () => {
    assert.equal(int('FETCH_CONCURRENCY', '64', 24, 1, 64), 64);
  });

  it('accepts a value below the maximum (and at or above min)', () => {
    assert.equal(int('FETCH_CONCURRENCY', '32', 24, 1, 64), 32);
  });

  it('does not range-check the fallback even when it exceeds the maximum', () => {
    assert.equal(int('X', undefined, 100, 0, 10), 100);
    assert.equal(int('X', '', 100, 0, 10), 100);
  });
});

describe('bool', () => {
  it('returns the fallback for unset/empty', () => {
    assert.equal(bool('X', undefined, true), true);
    assert.equal(bool('X', '', false), false);
  });

  it('accepts recognized truthy/falsy spellings case-insensitively', () => {
    for (const v of ['true', '1', 'yes', 'on', 'TRUE', 'On']) assert.equal(bool('X', v, false), true);
    for (const v of ['false', '0', 'no', 'off', 'FALSE', 'Off']) assert.equal(bool('X', v, true), false);
  });

  it('throws on an unrecognized value instead of silently coercing to false', () => {
    assert.throws(() => bool('FLAG', 'maybe', false), /not a boolean/);
  });
});

describe('oneOf', () => {
  const levels = ['info', 'warn', 'error'] as const;

  it('returns the fallback for unset/empty', () => {
    assert.equal(oneOf('X', undefined, levels, 'info'), 'info');
    assert.equal(oneOf('X', '', levels, 'warn'), 'warn');
  });

  it('accepts an allowed value', () => {
    assert.equal(oneOf('X', 'error', levels, 'info'), 'error');
  });

  it('throws on a value outside the set', () => {
    assert.throws(() => oneOf('LOG_LEVEL', 'verbose', levels, 'info'), /expected one of/);
  });
});
