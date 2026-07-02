import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chunk } from './chunk.js';

describe('chunk', () => {
  it('returns an empty array for empty input', () => {
    assert.deepEqual(chunk([], 3), []);
  });

  it('splits an exact multiple into equal-sized chunks', () => {
    assert.deepEqual(chunk([1, 2, 3, 4], 2), [
      [1, 2],
      [3, 4],
    ]);
  });

  it('puts the remainder in a final shorter chunk', () => {
    assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  });

  it('returns a single chunk when size >= length', () => {
    assert.deepEqual(chunk([1, 2, 3], 3), [[1, 2, 3]]);
    assert.deepEqual(chunk([1, 2, 3], 10), [[1, 2, 3]]);
  });

  it('throws on a non-positive size (would loop forever / lose data)', () => {
    assert.throws(() => chunk([1, 2, 3], 0), /size must be >= 1/);
    assert.throws(() => chunk([1, 2, 3], -1), /size must be >= 1/);
  });
});
