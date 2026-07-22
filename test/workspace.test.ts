import { describe, test, expect } from "bun:test";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { findRootDir, loadWorkspace, findPackageAt } from "../src/workspace.ts";

const MONOREPO = join(import.meta.dir, "fixtures", "monorepo");
const OUTSIDE = mkdtempSync(join(tmpdir(), "bmw-outside-"));

describe("findRootDir", () => {
  test("finds the root from the root itself", async () => {
    expect(await findRootDir(MONOREPO)).toBe(MONOREPO);
  });

  test("finds the root from a nested package dir", async () => {
    const deep = join(MONOREPO, "packages", "app", "src", "deep");
    expect(await findRootDir(deep)).toBe(MONOREPO);
  });

  test("returns null outside a workspace", async () => {
    expect(await findRootDir(OUTSIDE)).toBeNull();
  });
});

describe("loadWorkspace", () => {
  test("discovers all packages via globs", async () => {
    const ws = await loadWorkspace(MONOREPO);
    expect([...ws.packages.keys()].sort()).toEqual([
      "@fx/afterfail",
      "@fx/app",
      "@fx/core",
      "@fx/fail",
      "@fx/noscript",
      "@fx/private",
      "@fx/utils",
      "@fx/web",
    ]);
  });

  test("loads package metadata", async () => {
    const ws = await loadWorkspace(MONOREPO);
    const app = ws.packages.get("@fx/app")!;
    expect(app.version).toBe("1.0.0");
    expect(app.private).toBe(false);
    expect(app.dependencies["@fx/utils"]).toBe("workspace:^");
    expect(app.scripts.build).toBeDefined();

    const priv = ws.packages.get("@fx/private")!;
    expect(priv.private).toBe(true);

    const noscript = ws.packages.get("@fx/noscript")!;
    expect(noscript.scripts.build).toBeUndefined();
  });

  test("root manifest contains catalogs", async () => {
    const ws = await loadWorkspace(MONOREPO);
    expect(ws.rootPrivate).toBe(true);
    expect((ws.rootManifest.catalog as Record<string, string>).react).toBe("^18.2.0");
  });

  test("supports workspaces as an object", async () => {
    const ws = await loadWorkspace(join(import.meta.dir, "fixtures", "objform"));
    expect([...ws.packages.keys()]).toEqual(["@obj/one"]);
  });

  test("throws outside a workspace", async () => {
    expect(loadWorkspace(OUTSIDE)).rejects.toThrow(/No workspace root/);
  });
});

describe("findPackageAt", () => {
  test("finds the package containing cwd", async () => {
    const ws = await loadWorkspace(MONOREPO);
    expect(findPackageAt(ws, join(MONOREPO, "packages", "app"))?.name).toBe("@fx/app");
    expect(findPackageAt(ws, join(MONOREPO, "packages", "app", "src"))?.name).toBe("@fx/app");
  });

  test("returns null at the workspace root", async () => {
    const ws = await loadWorkspace(MONOREPO);
    expect(findPackageAt(ws, MONOREPO)).toBeNull();
  });

  test("returns null outside the workspace", async () => {
    const ws = await loadWorkspace(MONOREPO);
    expect(findPackageAt(ws, OUTSIDE)).toBeNull();
  });
});
