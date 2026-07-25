import { join, resolve } from "node:path";
import { watch, type FSWatcher } from "node:fs";
import { loadWorkspace, findPackageAt, type Workspace, type WorkspacePackage } from "../workspace.ts";
import { buildGraph, resolveFrom, resolveDependents, allNonPrivate, reachable, topoSort, type Graph } from "../graph.ts";
import { RunCache, cacheKey, hashPackageInputs, hashRootInputs, loadIgnorePatterns, isIgnoredPath, pooled, statPackageInputs } from "../cache.ts";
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
  parallel?: boolean;
  watch?: boolean;
  to?: string[];
  from?: string[];
  only?: string[];
  deps?: string[];
  depsCwd?: boolean;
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

interface StepResult {
  code: number;
  ms: number;
}

const ROOT_NAME = "(root)";

function resolveSelector(ws: Workspace, value: string, cwd: string): string {
  if (ws.packages.has(value)) return value;
  const byPath = findPackageAt(ws, resolve(cwd, value));
  if (byPath) return byPath.name;
  throw new Error(`No workspace package matches "${value}" (neither a package name nor a path)`);
}

export function buildPlan(
  ws: Workspace,
  opts: Pick<
    RunOptions,
    "cwd" | "script" | "dependents" | "all" | "noDeps" | "to" | "from" | "only" | "deps" | "depsCwd"
  >,
  graph: Graph = buildGraph(ws.packages),
): RunStep[] {
  const cwdPkg = findPackageAt(ws, opts.cwd);

  const step = (name: string): RunStep => {
    const pkg = ws.packages.get(name)!;
    return { name, dir: pkg.dir, hasScript: opts.script in pkg.scripts, isRoot: false };
  };
  const rootStep = (): RunStep | null =>
    opts.script in ws.rootScripts
      ? { name: ROOT_NAME, dir: ws.rootDir, hasScript: true, isRoot: true }
      : null;

  const selectors =
    (opts.to?.length ?? 0) +
      (opts.from?.length ?? 0) +
      (opts.only?.length ?? 0) +
      (opts.deps?.length ?? 0) >
      0 || opts.depsCwd === true;
  if (selectors) {
    const nodes = new Set<string>();
    for (const value of opts.to ?? []) {
      for (const n of reachable(graph, resolveSelector(ws, value, opts.cwd), "deps")) nodes.add(n);
    }
    for (const value of opts.from ?? []) {
      for (const n of reachable(graph, resolveSelector(ws, value, opts.cwd), "dependents")) {
        nodes.add(n);
      }
    }
    for (const value of opts.only ?? []) {
      nodes.add(resolveSelector(ws, value, opts.cwd));
    }
    const depTargets = (opts.deps ?? []).map((v) => resolveSelector(ws, v, opts.cwd));
    if (opts.depsCwd) {
      if (!cwdPkg) {
        throw new Error("--deps without a package requires cwd inside a workspace package");
      }
      depTargets.push(cwdPkg.name);
    }
    for (const target of depTargets) {
      for (const n of reachable(graph, target, "deps")) {
        if (n !== target) nodes.add(n);
      }
    }
    return topoSort(graph, nodes).map(step);
  }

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
  opts: Pick<
    RunOptions,
    "cwd" | "script" | "all" | "noDeps" | "to" | "from" | "only" | "deps" | "depsCwd"
  >,
  plan: RunStep[],
): void {
  const selectors =
    (opts.to?.length ?? 0) +
      (opts.from?.length ?? 0) +
      (opts.only?.length ?? 0) +
      (opts.deps?.length ?? 0) >
      0 || opts.depsCwd === true;
  if (!opts.all && !selectors) {
    const cwdPkg = findPackageAt(ws, opts.cwd);
    if (cwdPkg && !(opts.script in cwdPkg.scripts)) {
      throw new Error(`Package "${cwdPkg.name}" has no script "${opts.script}"`);
    }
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
  const rootInputs = await hashRootInputs(ws.rootDir);

  const ownHashes = new Map<string, string>();
  const needed = new Set<string>();
  const stack: string[] = [];
  for (const step of plan) {
    if (!step.isRoot && step.hasScript) stack.push(step.name);
  }
  while (stack.length > 0) {
    const name = stack.pop()!;
    if (needed.has(name)) continue;
    needed.add(name);
    for (const dep of graph.deps.get(name) ?? []) stack.push(dep);
  }
  await pooled([...needed], 8, async (name) => {
    const pkg = ws.packages.get(name)!;
    const h = await hashPackageInputs(pkg.dir, await loadIgnorePatterns(ws.rootDir, pkg.dir));
    ownHashes.set(name, h);
  });

  const contentKeys = new Map<string, string>();
  const contentKeyOf = (name: string, visiting: Set<string>): string => {
    const memo = contentKeys.get(name);
    if (memo) return memo;
    if (visiting.has(name)) return `cycle:${name}`;
    visiting.add(name);
    const depKeys: string[] = [];
    for (const dep of graph.deps.get(name) ?? []) {
      depKeys.push(contentKeyOf(dep, visiting));
    }
    visiting.delete(name);
    const key = cacheKey([name, ownHashes.get(name)!, ...depKeys.sort()]);
    contentKeys.set(name, key);
    return key;
  };

  return pooled(plan, 8, async (step): Promise<StepInfo> => {
    if (step.isRoot || !step.hasScript) return { step, key: null, cached: false };
    const depKeys = (graph.deps.get(step.name) ?? []).map((dep) => contentKeyOf(dep, new Set()));
    const key = cacheKey([step.name, opts.script, rootInputs, ownHashes.get(step.name)!, ...depKeys.sort()]);
    const cached = !opts.noCache && (await cache.get(step.name, opts.script)) === key;
    return { step, key, cached };
  });
}

async function pump(stream: ReadableStream<Uint8Array>, prefix: string, write: (s: string) => void): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n")) !== -1) {
      write(prefix + buf.slice(0, idx) + "\n");
      buf = buf.slice(idx + 1);
    }
  }
  buf += decoder.decode();
  if (buf) write(prefix + buf + "\n");
}

async function runStep(step: RunStep, script: string): Promise<StepResult> {
  const start = performance.now();
  const proc = Bun.spawn(["bun", "run", script], {
    cwd: step.dir,
    stdio: ["inherit", "pipe", "pipe"],
  });
  const prefix = `${gray(step.name)} ${gray("│")} `;
  await Promise.all([
    pump(proc.stdout, prefix, (s) => process.stdout.write(s)),
    pump(proc.stderr, prefix, (s) => process.stderr.write(s)),
  ]);
  const code = await proc.exited;
  return { code, ms: performance.now() - start };
}

async function executePlan(
  ws: Workspace,
  graph: Graph,
  plan: RunStep[],
  opts: RunOptions,
  cache: RunCache,
): Promise<number> {
  const infos = await withCacheInfo(ws, graph, plan, opts, cache);

  let ran = 0;
  let hits = 0;
  let skipped = 0;
  let blocked = 0;
  let firstFailure: number | null = null;
  const t0 = performance.now();

  const tasks = new Map<string, Promise<StepResult>>();

  const gated = async (info: StepInfo): Promise<StepResult> => {
    const { step } = info;
    if (!step.hasScript) {
      skipped++;
      console.log(`${gray(sym.skip)} ${gray(`${step.name} — no script "${opts.script}", skipped`)}`);
      return { code: 0, ms: 0 };
    }
    if (info.cached) {
      hits++;
      console.log(`${green(sym.ok)} ${accent(step.name)} ${dim("— unchanged (cache), skipped")}`);
      return { code: 0, ms: 0 };
    }
    if (!opts.parallel) {
      const deps = (graph.deps.get(step.name) ?? []).filter((d) => tasks.has(d));
      const depResults = await Promise.all(deps.map((d) => tasks.get(d)!));
      if (depResults.some((r) => r.code !== 0)) {
        blocked++;
        console.log(`${gray(sym.skip)} ${gray(`${step.name} — skipped (dependency failed)`)}`);
        return { code: 1, ms: 0 };
      }
    }
    console.log(`\n${cyan(sym.run)} ${accent(step.name)} ${dim(`— bun run ${opts.script}`)}`);
    const res = await runStep(step, opts.script);
    if (res.code !== 0) {
      if (firstFailure === null) firstFailure = res.code;
      console.error(
        `${red(sym.fail)} ${red(bold(step.name))} ${dim(`— "${opts.script}" exited with code ${res.code}, aborted`)}`,
      );
    } else {
      ran++;
      console.log(`${green(sym.ok)} ${accent(step.name)} ${dim(`— done in ${formatDuration(res.ms)}`)}`);
      if (info.key !== null) await cache.set(step.name, opts.script, info.key);
    }
    return res;
  };

  const root = infos.find((i) => i.step.isRoot) ?? null;
  for (const info of infos) {
    if (info.step.isRoot) continue;
    tasks.set(info.step.name, gated(info));
  }
  await Promise.all(tasks.values());

  if (firstFailure !== null) {
    console.error(`\n${red(sym.fail)} ${red(bold("Aborted"))} ${dim("— a script failed")}`);
    return firstFailure;
  }

  if (root) {
    console.log(`\n${cyan(sym.run)} ${accent(root.step.name)} ${dim(`— bun run ${opts.script}`)}`);
    const res = await runStep(root.step, opts.script);
    if (res.code !== 0) {
      console.error(
        `${red(sym.fail)} ${red(bold(root.step.name))} ${dim(`— "${opts.script}" exited with code ${res.code}, aborted`)}`,
      );
      return res.code;
    }
    ran++;
  }

  const blockedPart = blocked > 0 ? `, ${blocked} blocked` : "";
  console.log(
    `\n${green(sym.ok)} ${bold("Done")} ${dim(`— ${ran} ran, ${hits} cached, ${skipped} skipped${blockedPart} in ${formatDuration(performance.now() - t0)}`)}`,
  );
  return 0;
}

async function startWatch(
  ws: Workspace,
  graph: Graph,
  plan: RunStep[],
  opts: RunOptions,
  cache: RunCache,
): Promise<never> {
  const pkgs = plan
    .filter((s) => !s.isRoot)
    .map((s) => ws.packages.get(s.name)!)
    .filter((p): p is WorkspacePackage => p !== undefined);
  const ignorePatterns = new Map<string, string[]>();
  const ignoreGlobs = new Map<string, Bun.Glob[]>();
  for (const pkg of pkgs) {
    const patterns = await loadIgnorePatterns(ws.rootDir, pkg.dir);
    ignorePatterns.set(pkg.name, patterns);
    ignoreGlobs.set(pkg.name, patterns.map((p) => new Bun.Glob(p)));
  }
  const isIgnored = (pkg: WorkspacePackage, rel: string): boolean =>
    isIgnoredPath(rel) || (ignoreGlobs.get(pkg.name) ?? []).some((g) => g.match(rel));

  let running = false;
  let queued = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const rerun = async (): Promise<void> => {
    running = true;
    await executePlan(ws, graph, plan, opts, cache);
    console.log(dim("Watching for changes…"));
    running = false;
    if (queued) {
      queued = false;
      void rerun();
    }
  };
  const onChange = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (running) queued = true;
      else void rerun();
    }, 150);
  };

  let polling = false;
  const watchers: FSWatcher[] = [];
  const startPolling = (): void => {
    if (polling) return;
    polling = true;
    for (const w of watchers) w.close();
    const fingerprints = new Map<string, string>();
    let inFlight = false;
    const check = async (): Promise<void> => {
      await pooled(pkgs, 8, async (pkg) => {
        const fp = await statPackageInputs(pkg.dir, ignorePatterns.get(pkg.name) ?? []);
        const prev = fingerprints.get(pkg.name);
        fingerprints.set(pkg.name, fp);
        if (prev !== undefined && prev !== fp) onChange();
      });
    };
    void check();
    setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void check().finally(() => {
        inFlight = false;
      });
    }, 1000);
    console.log(dim("Watching for changes (polling)… (Ctrl+C to stop)"));
  };

  for (const pkg of pkgs) {
    try {
      const w = watch(pkg.dir, { recursive: true }, (_event, filename) => {
        if (filename) {
          const rel = filename.replaceAll("\\", "/");
          if (isIgnored(pkg, rel)) return;
        }
        onChange();
      });
      w.on("error", startPolling);
      watchers.push(w);
    } catch {
      startPolling();
      break;
    }
  }
  if (!polling) console.log(dim("Watching for changes… (Ctrl+C to stop)"));

  return new Promise<never>(() => {});
}

export async function runCommand(opts: RunOptions): Promise<number> {
  const ws = await loadWorkspace(opts.cwd);
  const graph = buildGraph(ws.packages);
  const plan = buildPlan(ws, opts, graph);
  validatePlan(ws, opts, plan);

  const cache = new RunCache(
    opts.cacheDir ??
      process.env.BMW_CACHE_DIR ??
      join(ws.rootDir, "node_modules", ".cache", "bmw", "run"),
  );

  if (opts.dryRun) {
    const infos = await withCacheInfo(ws, graph, plan, opts, cache);
    console.log(`${bold(`Plan for "${opts.script}":`)}`);
    console.log(formatPlan(infos, opts.script));
    return 0;
  }

  const code = await executePlan(ws, graph, plan, opts, cache);
  if (!opts.watch) return code;
  return startWatch(ws, graph, plan, opts, cache);
}
