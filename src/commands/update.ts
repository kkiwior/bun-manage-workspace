import { loadWorkspace } from "../workspace.ts";
import { readCatalogs, applyUpdates, DEFAULT_CATALOG } from "../catalog.ts";
import { fetchMetadata, computeCandidate, type UpdateCandidate, type FetchLike } from "../registry.ts";
import { loadRegistryConfig, resolveRegistry } from "../registry-config.ts";
import { multiselect } from "../tui/multiselect.ts";
import { accent, bold, dim, green, sym, yellow } from "../tui/style.ts";
import type { BumpKind } from "../semver-lite.ts";

export interface UpdateOptions {
  cwd: string;
  latest?: boolean;
  all?: boolean;
  registry?: string;
}

const KIND_COLOR: Record<BumpKind, string> = {
  major: "\x1b[31m",
  minor: "\x1b[36m",
  patch: "\x1b[32m",
  prerelease: "\x1b[33m",
  none: "",
};
const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";

function catalogLabel(c: UpdateCandidate): string {
  return c.catalog === DEFAULT_CATALOG ? "catalog" : `catalog:${c.catalog}`;
}

function formatLabels(candidates: UpdateCandidate[]): string[] {
  const nameW = Math.max(...candidates.map((c) => c.name.length));
  const catW = Math.max(...candidates.map((c) => catalogLabel(c).length));
  const specW = Math.max(...candidates.map((c) => c.currentSpec.length));
  return candidates.map((c) => {
    const color = KIND_COLOR[c.kind] || "";
    return (
      `${BOLD}${c.name.padEnd(nameW)}${RESET}` +
      `  ${DIM}${catalogLabel(c).padEnd(catW)}${RESET}` +
      `  ${c.currentSpec.padEnd(specW)}` +
      ` ${DIM}→${RESET} ${color}${BOLD}${c.newSpec}${RESET}` +
      `  ${DIM}${c.kind}${RESET}`
    );
  });
}

async function pooled<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function updateCommand(
  opts: UpdateOptions,
  deps: { fetchImpl?: FetchLike } = {},
): Promise<number> {
  const ws = await loadWorkspace(opts.cwd);
  const entries = readCatalogs(ws.rootManifest);
  if (entries.length === 0) {
    console.log(dim("No catalogs in the root package.json"));
    return 0;
  }

  const registryConfig = await loadRegistryConfig(ws.rootDir);
  if (opts.registry) {
    registryConfig.defaultRegistry = { url: opts.registry.replace(/\/+$/, "") };
  }

  console.log(dim(`Checking ${entries.length} catalog dependencies…`));
  const candidates = (
    await pooled(entries, 8, async (entry) => {
      try {
        const registry = resolveRegistry(entry.name, registryConfig);
        const meta = await fetchMetadata(entry.name, deps.fetchImpl ?? fetch, registry.url, registry.token);
        if (!meta) {
          console.error(`${yellow(sym.warn)} bmw: skipped ${accent(entry.name)} — not found in the registry`);
          return null;
        }
        const candidate = computeCandidate(entry.catalog, entry.name, entry.spec, meta, {
          latest: opts.latest ?? false,
        });
        if (candidate) candidate.container = entry.container;
        return candidate;
      } catch (e) {
        console.error(`${yellow(sym.warn)} bmw: skipped ${accent(entry.name)} — ${(e as Error).message}`);
        return null;
      }
    })
  ).filter((c): c is UpdateCandidate => c !== null);

  if (candidates.length === 0) {
    console.log(`${green(sym.ok)} All catalog dependencies are up to date.`);
    return 0;
  }

  const labels = formatLabels(candidates);
  let selected: UpdateCandidate[];
  if (opts.all || !process.stdin.isTTY) {
    selected = candidates;
    console.log(bold("To update:"));
    for (const l of labels) console.log(`  ${l}`);
  } else {
    const picked = await multiselect(
      "Select dependencies to bump",
      candidates.map((c, i) => ({ label: labels[i]!, value: c })),
    );
    if (picked === null) {
      console.log(dim("Cancelled."));
      return 0;
    }
    selected = picked;
  }

  if (selected.length === 0) {
    console.log(dim("Nothing selected."));
    return 0;
  }

  await applyUpdates(
    ws.rootManifestPath,
    selected.map((c) => ({
      container: c.container ?? "top",
      catalog: c.catalog,
      name: c.name,
      newSpec: c.newSpec,
    })),
  );
  console.log(
    `\n${green(sym.ok)} Updated ${bold(String(selected.length))} ${selected.length === 1 ? "entry" : "entries"} in ${dim(ws.rootManifestPath)}`,
  );
  console.log(dim("Run `bun install` to update the lockfile."));
  return 0;
}
