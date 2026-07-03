// The testable core of the sources CLI (src/cli/sources.ts): pure command
// dispatch with all IO injected. It returns buffered stdout/stderr lines and an
// exit code instead of touching console/process, so the branch logic (usage
// errors, id validation, the seed/import/list/enable commands) is unit-tested
// without a real registry, filesystem, or network. The thin CLI wires the real
// repo/fs/parsers in and flushes the buffers.
import type { NewSource } from '../db/sources-repository.js';

/** Just the source fields the `list` command prints — the real Source row is a superset. */
export interface DisabledSourceView {
  id: number;
  name: string;
  url: string;
  lastError: string | null;
}

export interface SourcesDeps {
  repo: {
    add(entry: NewSource): Promise<boolean>;
    count(): Promise<{ total: number; enabled: number }>;
    listDisabled(): Promise<DisabledSourceView[]>;
    reEnable(id: number): Promise<boolean>;
    reEnableAll(): Promise<number>;
  };
  /** The curated [name, url] seed list. */
  curatedFeeds: ReadonlyArray<readonly [string, string]>;
  /** Read a feed/OPML file as UTF-8 text (throws if unreadable). */
  readFile(path: string): string;
  parseFeedInput(text: string): NewSource[];
  /** SSRF guard: drop feed URLs that resolve to private/metadata addresses. */
  filterPublicFeeds(entries: NewSource[]): Promise<NewSource[]>;
}

export interface CliResult {
  code: number;
  out: string[];
  err: string[];
}

async function addAll(entries: NewSource[], deps: SourcesDeps): Promise<string> {
  let added = 0;
  for (const entry of entries) {
    if (await deps.repo.add(entry)) added++;
  }
  const c = await deps.repo.count();
  return `added ${added}/${entries.length} new — registry now ${c.enabled}/${c.total} enabled`;
}

/**
 * Run one `sources <cmd> [arg]` invocation. `args` is argv past the script name
 * (args[0] = command). Never throws for user errors — those return code 1 with an
 * `err` message; only a genuinely broken dependency (fs/network) rejects.
 */
export async function runSourcesCommand(args: string[], deps: SourcesDeps): Promise<CliResult> {
  const out: string[] = [];
  const err: string[] = [];
  const cmd = args[0];

  if (cmd === 'seed') {
    out.push(
      await addAll(
        deps.curatedFeeds.map(([name, url]) => ({ name, url })),
        deps,
      ),
    );
    return { code: 0, out, err };
  }

  if (cmd === 'import') {
    const file = args[1];
    if (!file) {
      err.push('usage: sources import <file.opml|file.txt>');
      return { code: 1, out, err };
    }
    const text = deps.readFile(file);
    const parsed = deps.parseFeedInput(text);
    if (parsed.length === 0) {
      err.push(`no feeds found in ${file}`);
      return { code: 1, out, err };
    }
    const entries = await deps.filterPublicFeeds(parsed);
    out.push(await addAll(entries, deps));
    return { code: 0, out, err };
  }

  if (cmd === 'list') {
    const c = await deps.repo.count();
    out.push(`${c.enabled}/${c.total} sources enabled`);
    const disabled = await deps.repo.listDisabled();
    if (disabled.length > 0) {
      out.push(`\n${disabled.length} disabled (auto-disabled on repeated failure — re-enable with "enable <id|all>"):`);
      for (const s of disabled) {
        out.push(`  #${s.id}  ${s.name}  ${s.url}${s.lastError ? `  — ${s.lastError}` : ''}`);
      }
    }
    return { code: 0, out, err };
  }

  if (cmd === 'enable') {
    const target = args[1];
    if (!target) {
      err.push('usage: sources enable <id|all>');
      return { code: 1, out, err };
    }
    if (target === 'all') {
      out.push(`re-enabled ${await deps.repo.reEnableAll()} disabled source(s)`);
      return { code: 0, out, err };
    }
    const id = Number(target);
    if (!Number.isInteger(id)) {
      err.push(`invalid id: "${target}" — expected a numeric id or "all"`);
      return { code: 1, out, err };
    }
    out.push((await deps.repo.reEnable(id)) ? `re-enabled source #${id}` : `no source with id ${id}`);
    return { code: 0, out, err };
  }

  err.push('usage: sources <seed | import <file> | list | enable <id|all>>');
  return { code: 1, out, err };
}
