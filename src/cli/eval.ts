// Golden-set synthesis eval: runs the real synthesizer over a fixed input set
// and scores citation validity / coverage / length / topics so prompt changes
// become falsifiable. (It does not check semantic grounding — see scorer.ts.)
// Requires ANTHROPIC_API_KEY (it makes real LLM calls), like the pipeline CLI.
// The loop/scoring core is run-eval.ts — unit-tested there and, driven by a
// deterministic mock, pinned by baseline.test.ts (no API key needed).
import { GOLDEN_SET } from '../eval/golden-set.js';
import { formatCaseReport, formatSummary, runEval } from '../eval/run-eval.js';
import { DEFAULT_THRESHOLDS } from '../eval/scorer.js';
import { ClaudeSynthesizer } from '../llm/synthesizer.js';

const synthesizer = new ClaudeSynthesizer();
const report = await runEval((clusters) => synthesizer.synthesize(clusters), GOLDEN_SET, DEFAULT_THRESHOLDS);

for (const result of report.results) {
  console.log(formatCaseReport(result).join('\n'));
}
console.log(formatSummary(report));
// exitCode (not process.exit) so buffered stdout flushes before the process ends.
process.exitCode = report.passed < report.total ? 1 : 0;
