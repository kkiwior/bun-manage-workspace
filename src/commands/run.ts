import { join } from "node:path";
import { loadWorkspace, findPackageAt, type Workspace } from "../workspace.ts";
import { buildGraph, resolveFrom, resolveDependents, allNonPrivate, type Graph } from "../graph.ts";
import { RunCache, cacheKey, hashPackageInputs, loadIgnorePatterns } from "../cache.ts";
import { accent, bold, cyan, dim, gray, green, red, sym, formatDuration } from "../tui/style.ts";

export interface RunOptions {
  cwd: string;
  script: string;
  dependents?: boolean;
  all?: boolean;
  noDeps?: boolean;
  dryRun?: boolean;
  noCache?: boolean;
  cacheDir?: string;
}

export interface RunStep {
  name: string;
  dir: string;
  hasScript: boolean;
  isRoot: boolean;
}

interface StepInfo {
  step: RunStep;
  key: string | null;
  cached: boolean;
}

const ROOT_NAME = "(root)";

export function buildPlan(
  ws: Workspace,
  opts: Pick<RunOptions, "cwd" | "script" | "dependents" | "all" | "noDeps">,
): RunStep[] {
  const graph: Graph = buildGraph(ws.packages);
  const cwdPkg = findPackageAt(ws, opts.cwd);

  const step = (name: string): RunStep => {
    const pkg = ws.packages.get(name)!;
    return { name, dir: pkg.dir, hasScript: opts.script in pkg.scripts, isRoot: false };
  };
  const rootStep = (): RunStep | null =>
    opts.script in ws.rootScripts
      ? { name: ROOT_NAME, dir: ws.rootDir, hasScript: true, isRoot: true }
      : null;

  if (opts.all) {
    const steps = allNonPrivate(graph).map(step);
    const root = rootStep();
    if (root) steps.push(root);
    return steps;
  }

  if (!cwdPkg) {
    if (opts.noDeps) {
      const root = rootStep();
      return root ? [root] : [];
    }
    const steps = allNonPrivate(graph).map(step);
    const root = rootStep();
    if (root) steps.push(root);
    return steps;
  }

  if (opts.noDeps) return [step(cwdPkg.name)];

  const order = resolveFrom(graph, cwdPkg.name);
  if (opts.dependents) {
    const seen = new Set(order);
    for (const name of resolveDependents(graph, cwdPkg.name)) {
      if (!seen.has(name)) {
        seen.add(name);
        order.push(name);
      }
    }
  }
  return order.map(step);
}

export function validatePlan(
  ws: Workspace,
  opts: Pick<RunOptions, "cwd" | "script" | "all" | "noDeps">,
  plan: RunStep[],
): void {
  if (opts.all) return;
  const cwdPkg = findPackageAt(ws, opts.cwd);
  if (cwdPkg && !(opts.script in cwdPkg.scripts)) {
    throw new Error(`Package "${cwdPkg.name}" has no script "${opts.script}"`);
  }
  const runnable = plan.filter((s) => s.hasScript);
  if (runnable.length === 0) {
    throw new Error(`No package in the plan has script "${opts.script}"`);
  }
}

function formatPlan(infos: StepInfo[], script: string): string {
  return infos
    .map(({ step, cached }) => {
      if (!step.hasScript) return `  ${gray(sym.skip)} ${gray(`${step.name} (no "${script}" — skipped)`)}`;
      if (cached) return `  ${green(sym.ok)} ${accent(step.name)} ${dim("(cache)")}`;
      return `  ${cyan(sym.run)} ${accent(step.name)}`;
    })
    .join("\n");
}

async function withCacheInfo(
  ws: Workspace,
  graph: Graph,
  plan: RunStep[],
  opts: RunOptions,
  cache: RunCache,
): Promise<StepInfo[]> {
  const contentKeys = new Map<string, string>();
  const ownHashes = new Map<string, string>();

  const ownHashOf = async (name: string): Promise<string> => {
    let h = ownHashes.get(name);
    if (h === undefined) {
      const pkg = ws.packages.get(name)!;
      h = await hashPackageInputs(pkg.dir, await loadIgnorePatterns(ws.rootDir, pkg.dir));
      ownHashes.set(name, h);
    }
    return h;
  };

  const contentKeyOf = async (name: string, visiting: Set<string>): Promise<string> => {
    const memo = contentKeys.get(name);
    if (memo) return memo;
    if (visiting.has(name)) return `cycle:${name}`;
    visiting.add(name);
    const depKeys: string[] = [];
    for (const dep of graph.deps.get(name) ?? []) {
      depKeys.push(await contentKeyOf(dep, visiting));
    }
    visiting.delete(name);
    const key = cacheKey([name, await ownHashOf(name), ...depKeys.sort()]);
    contentKeys.set(name, key);
    return key;
  };

  const infos: StepInfo[] = [];
  for (const step of plan) {
    if (step.isRoot || !step.hasScript) {
      infos.push({ step, key: null, cached: false });
      continue;
    }
    const depKeys: string[] = [];
    for (const dep of graph.deps.get(step.name) ?? []) {
      depKeys.push(await contentKeyOf(dep, new Set()));
    }
    const key = cacheKey([step.name, opts.script, await ownHashOf(step.name), ...depKeys.sort()]);
    const cached = !opts.noCache && (await cache.get(step.name, opts.script)) === key;
    infos.push({ step, key, cached });
  }
  return infos;
}

export async function runCommand(opts: RunOptions): Promise<number> {
  const ws = await loadWorkspace(opts.cwd);
  const plan = buildPlan(ws, opts);
  validatePlan(ws, opts, plan);

  const cache = new RunCache(
    opts.cacheDir ??
      process.env.BMW_CACHE_DIR ??
      join(ws.rootDir, "node_modules", ".cache", "bmw", "run"),
  );
  const infos = await withCacheInfo(ws, buildGraph(ws.packages), plan, opts, cache);

  if (opts.dryRun) {
    console.log(`${bold(`Plan for "${opts.script}":`)}`);
    console.log(formatPlan(infos, opts.script));
    return 0;
  }

  let ran = 0;
  let hits = 0;
  let skipped = 0;
  const t0 = performance.now();

  for (const { step, key, cached } of infos) {
    if (!step.hasScript) {
      skipped++;
      console.log(`${gray(sym.skip)} ${gray(`${step.name} — no script "${opts.script}", skipped`)}`);
      continue;
    }
    if (cached) {
      hits++;
      console.log(`${green(sym.ok)} ${accent(step.name)} ${dim("— unchanged (cache), skipped")}`);
      continue;
    }
    console.log(`\n${cyan(sym.run)} ${accent(step.name)} ${dim(`— bun run ${opts.script}`)}`);
    const start = performance.now();
    const proc = Bun.spawn(["bun", "run", opts.script], {
      cwd: step.dir,
      stdio: ["inherit", "inherit", "inherit"],
    });
    const code = await proc.exited;
    if (code !== 0) {
      console.error(
        `\n${red(sym.fail)} ${red(bold(step.name))} ${dim(`— "${opts.script}" exited with code ${code}, aborted`)}`,
      );
      return code;
    }
    ran++;
    console.log(`${green(sym.ok)} ${accent(step.name)} ${dim(`— done in ${formatDuration(performance.now() - start)}`)}`);
    if (key !== null) await cache.set(step.name, opts.script, key);
  }

  console.log(
    `\n${green(sym.ok)} ${bold("Done")} ${dim(`— ${ran} ran, ${hits} cached, ${skipped} skipped in ${formatDuration(performance.now() - t0)}`)}`,
  );
  return 0;
}
