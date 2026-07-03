// Ingest-only run: fetch + dedupe + store, no LLM calls (zero tokens).
// Use it to verify feeds and see what a digest run would work with.
// The report formatting is the pure core in format.ts (unit-tested there).
import { newsRepo, pipeline } from '../container.js';
import { clusterItems } from '../core/cluster.js';
import { formatIngestReport } from './format.js';

try {
  const result = await pipeline.ingest();
  const pending = await newsRepo.selectPending(1000);
  const clusters = clusterItems(pending);

  for (const line of formatIngestReport(result, clusters, pending.length)) {
    console.log(line);
  }
  process.exit(0);
} catch (err) {
  console.error('Ingest failed:', err);
  process.exit(1);
}
