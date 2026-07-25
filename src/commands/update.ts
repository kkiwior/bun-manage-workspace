import { loadWorkspace } from "../workspace.ts";
import { readCatalogs, applyUpdates, DEFAULT_CATALOG, type CatalogEntry } from "../catalog.ts";
import {
  fetchMetadata,
  fetchMetadataBun,
  computeCandidate,
  type BumpLevel,
  type UpdateCandidate,
  type FetchLike,
  type PackageMetadata,
} from "../registry.ts";
import { loadRegistryConfig, resolveRegistry } from "../registry-config.ts";
import { pooled } from "../cache.ts";
import { multiselect, type MultiselectItem } from "../tui/multiselect.ts";
import { accent, bold, dim, green, sym, yellow } from "../tui/style.ts";
import type { BumpKind } from "../semver-lite.ts";

export interface UpdateOptions {
  cwd: string;
  level?: BumpLevel;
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

const LEVEL_KEYS: Record<string, BumpLevel> = { p: "patch", m: "minor", l: "latest" };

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
  const metaByName = new Map<string, Promise<PackageMetadata | null>>();
  const fetchOne = (name: string): Promise<PackageMetadata | null> => {
    let pending = metaByName.get(name);
    if (!pending) {
      pending = deps.fetchImpl
        ? (() => {
            const registry = resolveRegistry(name, registryConfig);
            return fetchMetadata(name, deps.fetchImpl!, registry.url, registry.token);
          })()
        : fetchMetadataBun(name, { registry: opts.registry, cwd: ws.rootDir });
      metaByName.set(name, pending);
    }
    return pending;
  };
  const fetched = (
    await pooled(entries, 8, async (entry) => {
      try {
        const meta = await fetchOne(entry.name);
        if (!meta) {
          console.error(`${yellow(sym.warn)} bmw: skipped ${accent(entry.name)} — not found in the registry`);
          return null;
        }
        return { entry, meta };
      } catch (e) {
        console.error(`${yellow(sym.warn)} bmw: skipped ${accent(entry.name)} — ${(e as Error).message}`);
        return null;
      }
    })
  ).filter((x): x is { entry: CatalogEntry; meta: PackageMetadata } => x !== null);

  const candidatesFor = (level: BumpLevel): UpdateCandidate[] =>
    fetched.flatMap(({ entry, meta }) => {
      const candidate = computeCandidate(entry.catalog, entry.name, entry.spec, meta, { level });
      if (!candidate) return [];
      candidate.container = entry.container;
      return [candidate];
    });

  let level: BumpLevel = opts.level ?? "minor";
  const candidates = candidatesFor(level);

  if (candidates.length === 0) {
    console.log(`${green(sym.ok)} All catalog dependencies are up to date.`);
    return 0;
  }

  const toItems = (cs: UpdateCandidate[]): MultiselectItem<UpdateCandidate>[] =>
    formatLabels(cs).map((label, i) => ({ label, value: cs[i]! }));

  let selected: UpdateCandidate[];
  if (opts.all || !process.stdin.isTTY) {
    selected = candidates;
    console.log(bold("To update:"));
    for (const l of formatLabels(candidates)) console.log(`  ${l}`);
  } else {
    const picked = await multiselect(
      () => `Select dependencies to bump ${dim(`(level: ${level})`)}`,
      toItems(candidates),
      {
        footer: "↑/↓ move · space select · a all · p/m/l patch/minor/latest · enter confirm · esc cancel",
        onKey: (key, handle) => {
          const next = LEVEL_KEYS[key];
          if (!next || next === level) return false;
          const nextCandidates = candidatesFor(next);
          if (nextCandidates.length === 0) return true;
          level = next;
          handle.setItems(
            toItems(nextCandidates),
            (item) => `${item.value.catalog}${item.value.name}`,
          );
          return true;
        },
      },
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
