import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseJsonArray } from './json.js';

describe('parseJsonArray', () => {
  it('parses valid array JSON', () => {
    assert.deepEqual(parseJsonArray<number>('[1,2,3]', []), [1, 2, 3]);
    assert.deepEqual(parseJsonArray<string>('["a","b"]', []), ['a', 'b']);
  });

  it('parses a valid empty array', () => {
    assert.deepEqual(parseJsonArray<number>('[]', [7]), []);
  });

  it('falls back on malformed JSON', () => {
    assert.deepEqual(parseJsonArray<number>('[1,2', [9]), [9]);
    assert.deepEqual(parseJsonArray<number>('not json', [9]), [9]);
  });

  it('falls back on valid JSON that is not an array', () => {
    assert.deepEqual(parseJsonArray<number>('{}', [9]), [9]);
    assert.deepEqual(parseJsonArray<number>('"5"', [9]), [9]);
    assert.deepEqual(parseJsonArray<number>('5', [9]), [9]);
    assert.deepEqual(parseJsonArray<number>('null', [9]), [9]);
  });

  it('falls back on null, undefined, and empty text', () => {
    assert.deepEqual(parseJsonArray<number>(null, [9]), [9]);
    assert.deepEqual(parseJsonArray<number>(undefined, [9]), [9]);
    assert.deepEqual(parseJsonArray<number>('', [9]), [9]);
  });
});
