import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SitePost } from '../core/types.js';
import type { GoldenCase } from './golden-set.js';
import { formatCaseReport, formatSummary, runEval } from './run-eval.js';

const CASE: GoldenCase = {
  name: 'unit',
  clusters: [
    {
      primary: {
        id: 1,
        source: 'Src',
        title: 'A thing happened',
        url: 'https://example.com/1',
        summary: 'Details about the thing.',
        contentHash: 'h1',
        publishedAt: '2026-06-01T00:00:00.000Z',
        fetchedAt: '2026-06-01T00:00:00.000Z',
        status: 'new',
      },
      duplicates: [],
    },
  ],
};

const GOOD: SitePost = {
  title: 'T',
  slug: 's',
  summary: 'sum',
  // TL;DR bullet near the top, cites source [1], ~600 words → inside the gate.
  body: `## TL;DR\n\n- A thing happened [1]\n\n## A thing happened\n\nDetails about the thing [1]. ${'context '.repeat(600)}`,
  topics: ['models'],
};

describe('runEval', () => {
  it('scores a passing case and counts it', async () => {
    const report = await runEval(() => Promise.resolve({ post: GOOD }), [CASE]);
    assert.equal(report.total, 1);
    assert.equal(report.passed, 1);
    assert.equal(report.results[0]!.status, 'pass');
  });

  it('records a per-case error without aborting the run', async () => {
    const report = await runEval(() => Promise.reject(new Error('boom')), [CASE, CASE]);
    assert.equal(report.total, 2);
    assert.equal(report.passed, 0);
    assert.equal(report.results[0]!.status, 'error');
    assert.equal(report.results[0]!.score, null);
    assert.equal(report.results[0]!.error, 'boom');
  });

  it('coerces a non-Error throw to a string message', async () => {
    // Deliberately reject with a non-Error to exercise the String(err) branch.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const report = await runEval(() => Promise.reject('nope'), [CASE]);
    assert.equal(report.results[0]!.error, 'nope');
  });
});

describe('formatCaseReport / formatSummary', () => {
  it('renders a scored case with a PASS header and the metric lines', async () => {
    const report = await runEval(() => Promise.resolve({ post: GOOD }), [CASE]);
    const lines = formatCaseReport(report.results[0]!);
    assert.match(lines[0]!, /=== unit === PASS/);
    assert.ok(lines.some((l) => l.includes('coverage:')));
    assert.ok(lines.some((l) => l.includes('TL;DR:')));
  });

  it('renders an error case as an ERROR block', () => {
    const lines = formatCaseReport({ name: 'x', status: 'error', score: null, topics: [], error: 'kaput' });
    assert.match(lines[0]!, /=== x === ERROR/);
    assert.match(lines[1]!, /kaput/);
  });

  it('appends a FAILURES line when a case fails a gate', async () => {
    const short: SitePost = { title: 'T', slug: 's', summary: 'x', body: 'too short [1]', topics: ['models'] };
    const report = await runEval(() => Promise.resolve({ post: short }), [CASE]);
    const lines = formatCaseReport(report.results[0]!);
    assert.match(lines[0]!, /=== unit === FAIL/);
    assert.ok(lines.some((l) => l.startsWith('  FAILURES:')));
  });

  it('summarizes the pass count', async () => {
    const report = await runEval(() => Promise.resolve({ post: GOOD }), [CASE]);
    assert.equal(formatSummary(report), '\n1/1 cases passed');
  });
});
