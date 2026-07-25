import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hashPackageInputs, hashRootInputs, loadIgnorePatterns, cacheKey, RunCache } from "../src/cache.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmw-cache-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(rel: string, content: string): void {
  const path = join(dir, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

describe("hashPackageInputs", () => {
  test("deterministic for the same content", async () => {
    write("src/index.ts", "export const a = 1;");
    write("package.json", "{}");
    expect(await hashPackageInputs(dir)).toBe(await hashPackageInputs(dir));
  });

  test("content change changes the hash", async () => {
    write("src/index.ts", "v1");
    const h1 = await hashPackageInputs(dir);
    write("src/index.ts", "v2");
    expect(await hashPackageInputs(dir)).not.toBe(h1);
  });

  test("a new file changes the hash", async () => {
    write("src/a.ts", "a");
    const h1 = await hashPackageInputs(dir);
    write("src/b.ts", "b");
    expect(await hashPackageInputs(dir)).not.toBe(h1);
  });

  test("ignores node_modules, dist, build, .git", async () => {
    write("src/index.ts", "x");
    const h1 = await hashPackageInputs(dir);
    write("node_modules/dep/index.js", "dep");
    write("dist/index.js", "out");
    write("build/main.js", "out");
    write(".git/HEAD", "ref");
    expect(await hashPackageInputs(dir)).toBe(h1);
  });

  test("does not ignore a file named 'build' in src", async () => {
    write("src/build.ts", "x");
    const h1 = await hashPackageInputs(dir);
    write("src/build.ts", "y");
    expect(await hashPackageInputs(dir)).not.toBe(h1);
  });

  test("does not ignore a nested source dir named like an output dir", async () => {
    write("src/build/helper.ts", "x");
    const h1 = await hashPackageInputs(dir);
    write("src/build/helper.ts", "y");
    expect(await hashPackageInputs(dir)).not.toBe(h1);
  });

  test("respects ignore patterns (glob)", async () => {
    write("src/index.ts", "x");
    write("src/gen/types.ts", "gen1");
    const h1 = await hashPackageInputs(dir, ["src/gen/**"]);
    const h2 = await hashPackageInputs(dir, []);
    expect(h1).not.toBe(h2);
    write("src/gen/types.ts", "gen2");
    expect(await hashPackageInputs(dir, ["src/gen/**"])).toBe(h1);
  });
});

describe("hashRootInputs", () => {
  test("changes with the root manifest or the lockfile", async () => {
    write("package.json", '{"v":1}');
    const h1 = await hashRootInputs(dir);
    write("bun.lock", "lock1");
    expect(await hashRootInputs(dir)).not.toBe(h1);
    const h2 = await hashRootInputs(dir);
    write("package.json", '{"v":2}');
    expect(await hashRootInputs(dir)).not.toBe(h2);
  });

  test("missing files are fine and deterministic", async () => {
    expect(await hashRootInputs(dir)).toBe(await hashRootInputs(dir));
  });
});

describe("loadIgnorePatterns", () => {
  test("reads .bmwignore from root and package, skips comments", async () => {
    write(".bmwignore", "# comment\n\nsrc/gen/**\n");
    mkdirSync(join(dir, "pkg"), { recursive: true });
    write("pkg/.bmwignore", "*.snap\n");
    const patterns = await loadIgnorePatterns(dir, join(dir, "pkg"));
    expect(patterns).toEqual(["src/gen/**", "*.snap"]);
  });

  test("no files means no patterns", async () => {
    expect(await loadIgnorePatterns(dir, dir)).toEqual([]);
  });
});

describe("cacheKey", () => {
  test("stable and sensitive to parts", () => {
    expect(cacheKey(["a", "b"])).toBe(cacheKey(["a", "b"]));
    expect(cacheKey(["a", "b"])).not.toBe(cacheKey(["a", "c"]));
    expect(cacheKey(["ab"])).not.toBe(cacheKey(["a", "b"]));
  });
});

describe("RunCache", () => {
  test("get returns null when there is no entry", async () => {
    const cache = new RunCache(join(dir, "cache"));
    expect(await cache.get("pkg", "build")).toBeNull();
  });

  test("set/get roundtrip, separate entries per package and script", async () => {
    const cache = new RunCache(join(dir, "cache"));
    await cache.set("@scope/pkg", "build", "key1");
    await cache.set("@scope/pkg", "test", "key2");
    expect(await cache.get("@scope/pkg", "build")).toBe("key1");
    expect(await cache.get("@scope/pkg", "test")).toBe("key2");
    await cache.set("@scope/pkg", "build", "key3");
    expect(await cache.get("@scope/pkg", "build")).toBe("key3");
  });

  test("corrupted entry means null instead of an exception", async () => {
    const cacheDir = join(dir, "cache");
    mkdirSync(join(cacheDir, encodeURIComponent("pkg")), { recursive: true });
    writeFileSync(join(cacheDir, encodeURIComponent("pkg"), "build.json"), "not-json");
    const cache = new RunCache(cacheDir);
    expect(await cache.get("pkg", "build")).toBeNull();
  });
});
