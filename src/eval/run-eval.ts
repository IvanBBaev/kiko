// The testable core of the eval CLI (src/cli/eval.ts): loop a golden set through
// a synthesize function, score each result, and format a human report. Kept pure
// and synthesizer-agnostic so it can be driven by the real ClaudeSynthesizer (the
// CLI) OR a deterministic mock (the checked-in baseline test) with no API key.
import type { SitePost, StoryCluster } from '../core/types.js';
import type { GoldenCase } from './golden-set.js';
import { DEFAULT_THRESHOLDS, scorePost, type EvalScore, type EvalThresholds } from './scorer.js';

/** Only the `post` is scored; a real SynthesisOutcome (with usage) also satisfies this. */
export type SynthesizeFn = (clusters: StoryCluster[]) => Promise<{ post: SitePost }>;

export interface CaseResult {
  name: string;
  status: 'pass' | 'fail' | 'error';
  /** null only when status is 'error' (synthesis threw before scoring). */
  score: EvalScore | null;
  /** The synthesized post's topics, captured for the report ([] on error). */
  topics: string[];
  error?: string;
}

export interface EvalReport {
  results: CaseResult[];
  passed: number;
  total: number;
}

/**
 * Run every golden case through `synthesize`, score it, and collect the results.
 * A synthesis that throws becomes a per-case 'error' (recorded, not fatal) so one
 * bad case doesn't abort the whole run — the CLI still reports the rest.
 */
export async function runEval(
  synthesize: SynthesizeFn,
  cases: GoldenCase[],
  thresholds: EvalThresholds = DEFAULT_THRESHOLDS,
): Promise<EvalReport> {
  const results: CaseResult[] = [];
  for (const testCase of cases) {
    try {
      const { post } = await synthesize(testCase.clusters);
      const score = scorePost(post, testCase.clusters, thresholds);
      results.push({ name: testCase.name, status: score.pass ? 'pass' : 'fail', score, topics: post.topics });
    } catch (err) {
      results.push({
        name: testCase.name,
        status: 'error',
        score: null,
        topics: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  const passed = results.filter((r) => r.status === 'pass').length;
  return { results, passed, total: cases.length };
}

/** Render one scored case as the CLI's multi-line block. */
export function formatCaseReport(result: CaseResult): string[] {
  if (result.status === 'error' || !result.score) {
    return [`\n=== ${result.name} === ERROR`, `  ${result.error ?? 'unknown error'}`];
  }
  const s = result.score;
  const lines = [
    `\n=== ${result.name} === ${s.pass ? 'PASS' : 'FAIL'}`,
    `  citations:  ${s.citationCount} (out-of-range: ${s.invalidCitations.join(',') || 'none'})`,
    `  coverage:   ${s.coveredSources}/${s.totalSources} (${(s.sourceCoverage * 100).toFixed(0)}%)`,
    `  words:      ${s.wordCount} (in range: ${s.lengthInRange})`,
    `  density:    ${s.citationDensityPer100Words.toFixed(1)} cites/100 words`,
    `  topics:     ${s.topicCount} [${result.topics.join(', ')}] (canonical: ${s.topicsCanonical})`,
    `  TL;DR:      ${s.hasTldr}`,
  ];
  if (s.failures.length) lines.push(`  FAILURES:   ${s.failures.join('; ')}`);
  return lines;
}

/** The trailing "N/M cases passed" summary line. */
export function formatSummary(report: EvalReport): string {
  return `\n${report.passed}/${report.total} cases passed`;
}
