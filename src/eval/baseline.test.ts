import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { GOLDEN_SET } from './golden-set.js';
import { mockSynthesize } from './mock-synthesizer.js';
import { runEval, type EvalReport } from './run-eval.js';
import { DEFAULT_THRESHOLDS } from './scorer.js';

// The checked-in baseline artifact (src/eval/baseline.json). Regenerate it
// deliberately — see baseline.json's provenance in mock-synthesizer.ts — and
// treat a diff here as a signal that scoring, thresholds, or the golden set moved.
const baseline = JSON.parse(
  readFileSync(fileURLToPath(new URL('./baseline.json', import.meta.url)), 'utf8'),
) as EvalReport;

describe('eval baseline', () => {
  it('the deterministic mock eval reproduces the checked-in baseline exactly', async () => {
    const report = await runEval((c) => Promise.resolve(mockSynthesize(c)), GOLDEN_SET, DEFAULT_THRESHOLDS);
    assert.deepEqual(report, baseline);
  });

  it('every golden case passes at the baseline (a green, key-free CI smoke gate)', () => {
    assert.equal(baseline.passed, baseline.total);
    assert.ok(baseline.total > 0);
    for (const r of baseline.results) {
      assert.equal(r.status, 'pass', `${r.name} should pass at baseline`);
    }
  });

  it('is fully reproducible: two runs of the mock eval are identical', async () => {
    const a = await runEval((c) => Promise.resolve(mockSynthesize(c)), GOLDEN_SET, DEFAULT_THRESHOLDS);
    const b = await runEval((c) => Promise.resolve(mockSynthesize(c)), GOLDEN_SET, DEFAULT_THRESHOLDS);
    assert.deepEqual(a, b);
  });
});
