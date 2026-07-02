// Manage the news-source registry: seed the curated set, import an OPML/feed
// list (grows the set toward hundreds/thousands), show counts, or re-enable
// auto-disabled sources. Idempotent — re-running skips URLs already present.
//   npm run sources:seed
//   npm run sources -- import path/to/feeds.opml
//   npm run sources -- list
//   npm run sources -- enable <id|all>
import { readFileSync } from 'node:fs';
import type { NewSource } from '../db/sources-repository.js';
import { sourcesRepo } from '../container.js';
import { CURATED_FEEDS } from '../sources/index.js';
import { filterPublicFeeds, parseFeedInput } from '../sources/opml.js';

async function addAll(entries: NewSource[]): Promise<void> {
  let added = 0;
  for (const entry of entries) {
    if (await sourcesRepo.add(entry)) added++;
  }
  const c = await sourcesRepo.count();
  console.log(`added ${added}/${entries.length} new — registry now ${c.enabled}/${c.total} enabled`);
}

const cmd = process.argv[2];

if (cmd === 'seed') {
  await addAll(CURATED_FEEDS.map(([name, url]) => ({ name, url })));
} else if (cmd === 'import') {
  const file = process.argv[3];
  if (!file) {
    console.error('usage: sources import <file.opml|file.txt>');
    process.exit(1);
  }
  const text = readFileSync(file, 'utf8');
  const parsed = parseFeedInput(text);
  if (parsed.length === 0) {
    console.error(`no feeds found in ${file}`);
    process.exit(1);
  }
  // SSRF guard: never persist a feed URL that resolves to a private/metadata
  // address (blocked entries are skipped with a warning, not fatal).
  const entries = await filterPublicFeeds(parsed);
  await addAll(entries);
} else if (cmd === 'list') {
  const c = await sourcesRepo.count();
  console.log(`${c.enabled}/${c.total} sources enabled`);
  const disabled = await sourcesRepo.listDisabled();
  if (disabled.length > 0) {
    console.log(
      `\n${disabled.length} disabled (auto-disabled on repeated failure — re-enable with "enable <id|all>"):`,
    );
    for (const s of disabled) {
      console.log(`  #${s.id}  ${s.name}  ${s.url}${s.lastError ? `  — ${s.lastError}` : ''}`);
    }
  }
} else if (cmd === 'enable') {
  const target = process.argv[3];
  if (!target) {
    console.error('usage: sources enable <id|all>');
    process.exit(1);
  }
  if (target === 'all') {
    console.log(`re-enabled ${await sourcesRepo.reEnableAll()} disabled source(s)`);
  } else {
    const id = Number(target);
    if (!Number.isInteger(id)) {
      console.error(`invalid id: "${target}" — expected a numeric id or "all"`);
      process.exit(1);
    }
    console.log((await sourcesRepo.reEnable(id)) ? `re-enabled source #${id}` : `no source with id ${id}`);
  }
} else {
  console.error('usage: sources <seed | import <file> | list | enable <id|all>>');
  process.exit(1);
}

process.exit(0);
