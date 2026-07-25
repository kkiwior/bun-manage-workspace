import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const MONOREPO = join(import.meta.dir, "fixtures", "monorepo");
const pkgDir = (name: string) => join(MONOREPO, "packages", name);

let tmp: string;
let logPath: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "bmw-run-"));
  logPath = join(tmp, "build.log");
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

async function bmw(args: string[], cwd: string, extraEnv: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "run", CLI, ...args], {
    cwd,
    env: {
      ...process.env,
      BMW_FIXTURE_LOG: logPath,
      BMW_CACHE_DIR: join(tmp, "cache"),
      ...extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

function logLines(): string[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean);
}

async function waitFor(cond: () => boolean, ms = 20000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("waitFor timeout");
    await new Promise((r) => setTimeout(r, 50));
  }
}

function expectWaveOrder(actual: string[], waves: string[][]): void {
  expect(actual.length).toBe(waves.flat().length);
  let i = 0;
  for (const wave of waves) {
    expect([...actual.slice(i, i + wave.length)].sort()).toEqual([...wave].sort());
    i += wave.length;
  }
}

describe("bmw run — integration on the monorepo fixture", () => {
  test("default: deps-first from cwd in topo order (diamond)", async () => {
    const r = await bmw(["run", "build"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils", "app"]);
  }, 30000);

  test("devDependencies and peerDependencies enter the plan", async () => {
    const r = await bmw(["run", "build"], pkgDir("web"));
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils", "web"]);
  }, 30000);

  test("--no-deps: only the cwd package", async () => {
    const r = await bmw(["run", "build", "--no-deps"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["app"]);
  }, 30000);

  test("--dependents: deps, then cwd, then dependents (topo waves, no duplicates)", async () => {
    const r = await bmw(["run", "build", "--dependents"], pkgDir("core"));
    expect(r.code).toBe(0);
    expectWaveOrder(logLines(), [["core"], ["libpriv", "utils"], ["app", "web"]]);
    expect(r.stdout).toContain("@fx/fail");
    expect(r.stdout).toContain("skipped");
  }, 30000);

  test("--all: all non-private packages in topo order, from any cwd", async () => {
    const r = await bmw(["run", "build", "--all"], pkgDir("app"));
    expect(r.code).toBe(0);
    expectWaveOrder(logLines(), [["core"], ["utils"], ["app", "web"]]);
  }, 30000);

  test("root mode: from the workspace root builds all non-private packages", async () => {
    const r = await bmw(["run", "build"], MONOREPO);
    expect(r.code).toBe(0);
    expectWaveOrder(logLines(), [["core"], ["utils"], ["app", "web"]]);
  }, 30000);

  test("independent packages run in parallel", async () => {
    const start = performance.now();
    const r = await bmw(["run", "buildslow", "--all"], MONOREPO);
    const elapsed = performance.now() - start;
    expect(r.code).toBe(0);
    expectWaveOrder(logLines(), [["app", "web"]]);
    expect(elapsed).toBeLessThan(1100);
  }, 30000);

  test("--dry-run: prints the plan, executes nothing", async () => {
    const r = await bmw(["run", "build", "--dry-run"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Plan");
    expect(r.stdout).toContain("@fx/core");
    expect(r.stdout).toContain("@fx/app");
    expect(logLines()).toEqual([]);
  }, 30000);

  test("fail-fast: an error in a dep aborts, cwd never runs", async () => {
    const r = await bmw(["run", "buildfail"], pkgDir("afterfail"));
    expect(r.code).toBe(1);
    expect(logLines()).toEqual([]);
    expect(r.stderr).toContain("aborted");
  }, 30000);

  test("dependents of a failed package are blocked, unrelated branches still run", async () => {
    const r = await bmw(["run", "buildfail", "--all"], MONOREPO);
    expect(r.code).toBe(1);
    expect(logLines()).toEqual(["web"]);
    expect(r.stdout).toContain("@fx/afterfail — skipped (dependency failed)");
  }, 30000);

  test("--parallel: runs without waiting for deps", async () => {
    const r = await bmw(["run", "buildfail", "--parallel"], pkgDir("afterfail"));
    expect(r.code).toBe(1); // fail still fails
    expect(logLines()).toEqual(["afterfail"]); // but cwd ran anyway — no waiting
  }, 30000);

  test("-p is an alias for --parallel", async () => {
    const r = await bmw(["run", "buildfail", "-p"], pkgDir("afterfail"));
    expect(r.code).toBe(1);
    expect(logLines()).toEqual(["afterfail"]);
  }, 30000);

  test("missing script in the cwd package is an error", async () => {
    const r = await bmw(["run", "build"], pkgDir("noscript"));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('has no script "build"');
  }, 30000);

  test("packages without the script are skipped (note on stdout)", async () => {
    const r = await bmw(["run", "buildfail"], pkgDir("afterfail"));
    expect(r.stdout).toContain("@fx/core");
    expect(r.stdout).toContain("skipped");
  }, 30000);
});

describe("bmw run — selectors", () => {
  test("--to builds the package and its dependencies, from any cwd", async () => {
    const r = await bmw(["run", "build", "--to", "@fx/utils"], MONOREPO);
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);
  }, 30000);

  test("--to=value form works", async () => {
    const r = await bmw(["run", "build", "--to=@fx/utils"], MONOREPO);
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);
  }, 30000);

  test("--from builds the package and its dependents", async () => {
    const r = await bmw(["run", "build", "--from", "@fx/utils"], MONOREPO);
    expect(r.code).toBe(0);
    expectWaveOrder(logLines(), [["utils"], ["app", "web"]]);
  }, 30000);

  test("--only builds just the package, no dependencies", async () => {
    const r = await bmw(["run", "build", "--only", "@fx/utils"], MONOREPO);
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["utils"]);
  }, 30000);

  test("repeated selectors union the plans", async () => {
    const r = await bmw(["run", "build", "--to", "@fx/utils", "--only", "@fx/web"], MONOREPO);
    expect(r.code).toBe(0);
    expectWaveOrder(logLines(), [["core"], ["utils", "web"]]);
  }, 30000);

  test("unknown package is an error", async () => {
    const r = await bmw(["run", "build", "--to", "@fx/ghost"], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("No workspace package matches");
  }, 30000);

  test("--to accepts a relative path", async () => {
    const r = await bmw(["run", "build", "--to", "packages/utils"], MONOREPO);
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);
  }, 30000);

  test("--to accepts a path relative to a package cwd", async () => {
    const r = await bmw(["run", "build", "--to", "../utils"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);
  }, 30000);

  test("--from and --only accept absolute paths", async () => {
    const from = await bmw(["run", "build", "--from", pkgDir("utils")], MONOREPO);
    expect(from.code).toBe(0);
    expectWaveOrder(logLines(), [["utils"], ["app", "web"]]);

    rmSync(logPath, { force: true });
    const only = await bmw(["run", "build", "--only", pkgDir("utils"), "--no-cache"], MONOREPO);
    expect(only.code).toBe(0);
    expect(logLines()).toEqual(["utils"]);
  }, 30000);

  test("a path outside any package is an error", async () => {
    const r = await bmw(["run", "build", "--to", ".."], pkgDir("app"));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("No workspace package matches");
  }, 30000);
});

describe("bmw run — --deps and aliases", () => {
  test("--deps bare builds only the dependencies of the cwd package", async () => {
    const r = await bmw(["run", "build", "--deps"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]); // app itself never runs
  }, 30000);

  test("--deps=<pkg> builds only the dependencies of that package", async () => {
    const r = await bmw(["run", "build", "--deps=@fx/app"], MONOREPO);
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);
  }, 30000);

  test("--deps <pkg> space form works after the script name", async () => {
    const r = await bmw(["run", "build", "--deps", "@fx/web"], MONOREPO);
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);
  }, 30000);

  test("--deps accepts a path", async () => {
    const r = await bmw(["run", "build", "--deps=packages/app"], MONOREPO);
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);
  }, 30000);

  test("--deps bare at the workspace root is an error", async () => {
    const r = await bmw(["run", "build", "--deps"], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("requires cwd inside a workspace package");
  }, 30000);

  test("-d is an alias for --deps", async () => {
    const r = await bmw(["run", "build", "-d"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);
  }, 30000);

  test("-t / -f / -o aliases with values", async () => {
    const r = await bmw(["run", "build", "-t", "@fx/utils"], MONOREPO);
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils"]);

    rmSync(logPath, { force: true });
    const attached = await bmw(["run", "build", "-o@fx/utils", "-C"], MONOREPO);
    expect(attached.code).toBe(0);
    expect(logLines()).toEqual(["utils"]);

    rmSync(logPath, { force: true });
    const from = await bmw(["run", "build", "-f=@fx/utils", "-C"], MONOREPO);
    expect(from.code).toBe(0);
    expectWaveOrder(logLines(), [["utils"], ["app", "web"]]);
  }, 30000);

  test("-a and -n aliases, boolean cluster", async () => {
    const r = await bmw(["run", "build", "-an"], MONOREPO);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Plan"); // dry-run
    expect(r.stdout).toContain("@fx/web"); // --all coverage
    expect(logLines()).toEqual([]);
  }, 30000);

  test("-C alias skips the cache", async () => {
    await bmw(["run", "build"], pkgDir("app"));
    rmSync(logPath, { force: true });
    const r = await bmw(["run", "build", "-C"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils", "app"]);
  }, 30000);

  test("-D alias for --dependents", async () => {
    const r = await bmw(["run", "build", "-D"], pkgDir("core"));
    expect(r.code).toBe(0);
    expectWaveOrder(logLines(), [["core"], ["libpriv", "utils"], ["app", "web"]]);
  }, 30000);
});

describe("bmw run — cache", () => {
  const touchPath = join(MONOREPO, "packages", "core", ".bmw-touch");

  afterEach(() => {
    rmSync(touchPath, { force: true });
  });

  test("second run without changes means everything from cache", async () => {
    const first = await bmw(["run", "build"], pkgDir("app"));
    expect(first.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils", "app"]);

    rmSync(logPath, { force: true });
    const second = await bmw(["run", "build"], pkgDir("app"));
    expect(second.code).toBe(0);
    expect(logLines()).toEqual([]);
    expect(second.stdout).toContain("cache");
    expect(second.stdout).not.toContain("bun run build");
  }, 30000);

  test("a change in a dep invalidates it and its dependents", async () => {
    await bmw(["run", "build"], pkgDir("app"));
    rmSync(logPath, { force: true });

    writeFileSync(touchPath, "change in core");
    const r = await bmw(["run", "build"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils", "app"]);
  }, 30000);

  test("a change only in utils: core from cache, utils and app rebuilt", async () => {
    await bmw(["run", "build"], pkgDir("app"));
    rmSync(logPath, { force: true });

    const utilsTouch = join(MONOREPO, "packages", "utils", ".bmw-touch");
    writeFileSync(utilsTouch, "change");
    try {
      const r = await bmw(["run", "build"], pkgDir("app"));
      expect(r.code).toBe(0);
      expect(logLines()).toEqual(["utils", "app"]);
      expect(r.stdout).toContain("@fx/core — unchanged (cache)");
    } finally {
      rmSync(utilsTouch, { force: true });
    }
  }, 30000);

  test("--no-cache skips reads but refreshes the entry", async () => {
    await bmw(["run", "build"], pkgDir("app"));
    rmSync(logPath, { force: true });

    const forced = await bmw(["run", "build", "--no-cache"], pkgDir("app"));
    expect(forced.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils", "app"]);

    rmSync(logPath, { force: true });
    const after = await bmw(["run", "build"], pkgDir("app"));
    expect(after.code).toBe(0);
    expect(logLines()).toEqual([]);
  }, 30000);

  test("--dry-run shows cache hits", async () => {
    await bmw(["run", "build"], pkgDir("app"));
    const r = await bmw(["run", "build", "--dry-run"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("@fx/core (cache)");
    expect(r.stdout).toContain("@fx/app (cache)");
  }, 30000);

  test("a change outside the plan does not invalidate the plan cache", async () => {
    await bmw(["run", "build"], pkgDir("app"));
    rmSync(logPath, { force: true });

    const webTouch = join(MONOREPO, "packages", "web", ".bmw-touch");
    writeFileSync(webTouch, "change");
    try {
      const r = await bmw(["run", "build"], pkgDir("app"));
      expect(r.code).toBe(0);
      expect(logLines()).toEqual([]);
    } finally {
      rmSync(webTouch, { force: true });
    }
  }, 30000);
});

describe("bmw cache", () => {
  test("status and clean", async () => {
    await bmw(["run", "build"], pkgDir("app"));

    const status = await bmw(["cache"], MONOREPO);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain("3 entries");

    const clean = await bmw(["cache", "clean"], MONOREPO);
    expect(clean.code).toBe(0);
    expect(clean.stdout).toContain("Removed 3 entries");

    rmSync(logPath, { force: true });
    const rerun = await bmw(["run", "build"], pkgDir("app"));
    expect(rerun.code).toBe(0);
    expect(logLines()).toEqual(["core", "utils", "app"]);
  }, 30000);

  test("clean on an empty cache", async () => {
    const r = await bmw(["cache", "clean"], MONOREPO);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("already empty");
  }, 30000);

  test("a change in a nested source dir named like an output dir re-runs", async () => {
    const nested = join(MONOREPO, "packages", "utils", "src", "build", "helper.ts");
    try {
      mkdirSync(join(nested, ".."), { recursive: true });
      writeFileSync(nested, "v1");
      await bmw(["run", "build"], pkgDir("app"));
      writeFileSync(nested, "v2");
      const r = await bmw(["run", "build"], pkgDir("app"));
      expect(logLines()).toEqual(["core", "utils", "app", "utils", "app"]);
      expect(r.stdout).toContain("1 cached");
    } finally {
      rmSync(join(MONOREPO, "packages", "utils", "src"), { recursive: true, force: true });
    }
  }, 30000);

  test("a lockfile change invalidates the whole workspace cache", async () => {
    const lock = join(MONOREPO, "bun.lock");
    try {
      writeFileSync(lock, "lock v1");
      await bmw(["run", "build"], pkgDir("app"));
      const cached = await bmw(["run", "build"], pkgDir("app"));
      expect(cached.stdout).toContain("3 cached");
      writeFileSync(lock, "lock v2");
      const rerun = await bmw(["run", "build"], pkgDir("app"));
      expect(rerun.stdout).toContain("3 ran, 0 cached");
      expect(logLines()).toEqual(["core", "utils", "app", "core", "utils", "app"]);
    } finally {
      rmSync(lock, { force: true });
    }
  }, 30000);

  test("unknown subcommand is an error", async () => {
    const r = await bmw(["cache", "nuke"], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("unknown cache subcommand");
  }, 30000);
});

describe("bmw run — watch", () => {
  test("--watch re-runs the plan when a package changes", async () => {
    const utilsTouch = join(MONOREPO, "packages", "utils", ".bmw-touch");
    const proc = Bun.spawn(["bun", "run", CLI, "run", "build", "--watch"], {
      cwd: pkgDir("app"),
      env: { ...process.env, BMW_FIXTURE_LOG: logPath, BMW_CACHE_DIR: join(tmp, "cache") },
      stdout: "pipe",
      stderr: "pipe",
    });
    let stdout = "";
    void (async () => {
      for await (const chunk of proc.stdout) stdout += new TextDecoder().decode(chunk);
    })();
    void new Response(proc.stderr).text();
    try {
      await waitFor(() => logLines().length === 3, 60000);
      // The log's 3rd line is written before the watchers are up; touching a
      // file in that gap would miss the fs event. Wait for the ready marker.
      await waitFor(() => stdout.includes("Ctrl+C to stop"), 60000);
      writeFileSync(utilsTouch, "change");
      await waitFor(() => logLines().length === 5, 60000);
      expect(logLines()).toEqual(["core", "utils", "app", "utils", "app"]);
    } finally {
      proc.kill();
      await proc.exited;
      rmSync(utilsTouch, { force: true });
    }
  }, 150000);
});

describe("bmw run — graph errors and root script", () => {
  const CYCLE = join(import.meta.dir, "fixtures", "cycle");
  const MISMATCH = join(import.meta.dir, "fixtures", "mismatch");
  const ROOTSCRIPT = join(import.meta.dir, "fixtures", "rootscript");

  test("a dependency cycle aborts with a readable error", async () => {
    const r = await bmw(["run", "build"], join(CYCLE, "packages", "a"), {
      BMW_CACHE_DIR: join(tmp, "cache"),
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Dependency cycle");
  }, 30000);

  test("an unsatisfied workspace: range aborts with a readable error", async () => {
    const r = await bmw(["run", "build"], join(MISMATCH, "packages", "a"), {
      BMW_CACHE_DIR: join(tmp, "cache"),
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Unsatisfied workspace ranges");
    expect(r.stderr).toContain("@mm/a -> @mm/b");
  }, 30000);

  test("root with its own script runs last in root mode", async () => {
    const r = await bmw(["run", "build"], ROOTSCRIPT, {
      BMW_FIXTURE_LOG: logPath,
      BMW_CACHE_DIR: join(tmp, "cache"),
    });
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["one", "rootscript"]);
  }, 30000);

  test("--all from a package also runs the root script last", async () => {
    const r = await bmw(["run", "build", "--all"], join(ROOTSCRIPT, "packages", "one"), {
      BMW_FIXTURE_LOG: logPath,
      BMW_CACHE_DIR: join(tmp, "cache"),
    });
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["one", "rootscript"]);
  }, 30000);

  test("--no-deps at the root runs only the root script", async () => {
    const r = await bmw(["run", "build", "--no-deps"], ROOTSCRIPT, {
      BMW_FIXTURE_LOG: logPath,
      BMW_CACHE_DIR: join(tmp, "cache"),
    });
    expect(r.code).toBe(0);
    expect(logLines()).toEqual(["rootscript"]);
  }, 30000);
});
