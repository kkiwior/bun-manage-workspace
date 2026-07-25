import { describe, test, expect } from "bun:test";
import { bmw, MONOREPO } from "./helpers.ts";
import pkg from "../package.json";

describe("bmw cli", () => {
  test("--help prints usage and exits 0", async () => {
    const r = await bmw(["--help"], MONOREPO);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Usage");
    expect(r.stdout).toContain("bmw run");
    expect(r.stdout).toContain("bmw update");
  }, 30000);

  test("--version prints the package version", async () => {
    const r = await bmw(["--version"], MONOREPO);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(pkg.version);
  }, 30000);

  test("no arguments prints help and exits 1", async () => {
    const r = await bmw([], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("Usage");
  }, 30000);

  test("unknown command exits 1 with help", async () => {
    const r = await bmw(["frobnicate"], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('unknown command "frobnicate"');
    expect(r.stdout).toContain("Usage");
  }, 30000);

  test("run without a script name is an error", async () => {
    const r = await bmw(["run"], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("missing script name");
  }, 30000);

  test("why without a package name is an error", async () => {
    const r = await bmw(["why"], MONOREPO);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("missing package name");
  }, 30000);
});
