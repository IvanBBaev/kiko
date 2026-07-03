// A deterministic, LLM-free stand-in for the synthesizer, used to give the eval
// harness a reproducible baseline (see baseline.test.ts) that CI can run with no
// ANTHROPIC_API_KEY. It builds a well-formed digest mechanically from the input
// clusters: a TL;DR list, one section per story, every source cited once. It is
// NOT a quality reference — a real-run baseline from a live synthesis is captured
// separately once a key is available (tracked in TODO.md). Its only jobs are to
// exercise the full score path end-to-end and to lock scorer/threshold behavior.
import type { SitePost, StoryCluster } from '../core/types.js';

// A fixed filler sentence per story so bodies land inside the 500–1100 word gate
// deterministically regardless of how terse the source summaries are.
const CONTEXT =
  'The development lands amid steady movement across the field and is worth tracking as it matures over the coming weeks, ' +
  'with implications for teams weighing how and when to adopt it in production settings. ' +
  'For readers following the space, the practical takeaway is to watch how competing efforts respond and whether early ' +
  'claims hold up under independent scrutiny, since the first announcement rarely tells the whole story and the details ' +
  'that emerge later — pricing, availability, benchmarks and real-world reliability — usually decide how much any single ' +
  'headline ultimately matters to the people actually shipping software today.';

/**
 * Synthesize a plausible passing digest from clusters with zero randomness — the
 * same input always yields the same post, so the scored output is a stable baseline.
 */
export function mockSynthesize(clusters: StoryCluster[]): { post: SitePost } {
  const tldr = clusters.map((c, i) => `- ${c.primary.title} [${i + 1}]`).join('\n');

  const sections = clusters
    .map((c, i) => {
      const n = i + 1;
      const alsoBy = c.duplicates.map((d) => d.source).join(', ');
      const coverage = alsoBy ? ` Also covered by ${alsoBy}.` : '';
      return (
        `## ${c.primary.title}\n\n` +
        `${c.primary.summary ?? c.primary.title} [${n}]${coverage} ${CONTEXT} ` +
        `Reporting from ${c.primary.source} frames the story [${n}], and it fits the week's broader arc.`
      );
    })
    .join('\n\n');

  const body = `## TL;DR\n\n${tldr}\n\n${sections}`;

  return {
    post: {
      title: 'AI digest: the day in models, funding and policy',
      slug: 'ai-digest-baseline',
      summary: 'A deterministic baseline digest covering the fixed golden-set stories.',
      body,
      topics: ['models', 'funding', 'policy'],
    },
  };
}
