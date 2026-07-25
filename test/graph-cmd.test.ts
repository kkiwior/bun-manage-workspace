import { describe, test, expect } from "bun:test";
import { join } from "node:path";
import { bmw, MONOREPO, pkgDir } from "./helpers.ts";

describe("bmw graph", () => {
  test("prints the dependency tree from the cwd package", async () => {
    const r = await bmw(["graph"], pkgDir("app"));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("@fx/app");
    expect(r.stdout).toContain("@fx/utils");
    expect(r.stdout).toContain("@fx/core");
    expect(r.stdout).toContain("(cycle / already shown)");
  }, 30000);

  test("--all prints every tree from the workspace root", async () => {
    const r = await bmw(["graph", "--all"], MONOREPO);
    expect(r.code).toBe(0);
    for (const name of ["@fx/app", "@fx/web", "@fx/core", "@fx/utils"]) {
      expect(r.stdout).toContain(name);
    }
  }, 30000);

  test("outside a package without --all is an error", async () => {
    const r = await bmw(["graph"], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("not inside a workspace package");
  }, 30000);

  test("marks cycles in the output", async () => {
    const cycle = join(import.meta.dir, "fixtures", "cycle");
    const r = await bmw(["graph"], join(cycle, "packages", "a"));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("(cycle / already shown)");
  }, 30000);
});

describe("bmw why", () => {
  test("shows reverse dependency chains", async () => {
    const r = await bmw(["why", "@fx/utils"], MONOREPO);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Packages depending on");
    expect(r.stdout).toContain("@fx/app → @fx/utils");
    expect(r.stdout).toContain("@fx/web → @fx/utils");
  }, 30000);

  test("no dependents", async () => {
    const r = await bmw(["why", "@fx/app"], MONOREPO);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("No workspace package depends on");
  }, 30000);

  test("unknown package is an error", async () => {
    const r = await bmw(["why", "@fx/ghost"], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("does not exist");
  }, 30000);
});
