// Manage the news-source registry: seed the curated set, import an OPML/feed
// list (grows the set toward hundreds/thousands), show counts, or re-enable
// auto-disabled sources. Idempotent — re-running skips URLs already present.
//   npm run sources:seed
//   npm run sources -- import path/to/feeds.opml
//   npm run sources -- list
//   npm run sources -- enable <id|all>
// The command dispatch is the pure core in sources-core.ts (unit-tested there);
// here we just inject the real repo/fs/parsers and flush the buffered output.
import { readFileSync } from 'node:fs';
import { sourcesRepo } from '../container.js';
import { CURATED_FEEDS } from '../sources/index.js';
import { filterPublicFeeds, parseFeedInput } from '../sources/opml.js';
import { runSourcesCommand } from './sources-core.js';

const { code, out, err } = await runSourcesCommand(process.argv.slice(2), {
  repo: sourcesRepo,
  curatedFeeds: CURATED_FEEDS,
  readFile: (path) => readFileSync(path, 'utf8'),
  parseFeedInput,
  filterPublicFeeds: (entries) => filterPublicFeeds(entries),
});

for (const line of out) console.log(line);
for (const line of err) console.error(line);
process.exit(code);
