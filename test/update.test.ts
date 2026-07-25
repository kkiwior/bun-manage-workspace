import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { updateCommand } from "../src/commands/update.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmw-update-"));
  mkdirSync(join(dir, "packages", "a"), { recursive: true });
  writeFileSync(join(dir, "packages", "a", "package.json"), JSON.stringify({ name: "a", version: "1.0.0" }));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeRoot(manifest: Record<string, unknown>): void {
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
}

function fakeFetch(body: unknown) {
  return async (): Promise<Response> => new Response(JSON.stringify(body), { status: 200 });
}

describe("bmw update — flow", () => {
  test("no catalogs exits 0 with a message", async () => {
    writeRoot({ name: "root", private: true, workspaces: ["packages/*"] });
    let called = false;
    const code = await updateCommand(
      { cwd: dir, all: true },
      {
        fetchImpl: async () => {
          called = true;
          return new Response("{}", { status: 200 });
        },
      },
    );
    expect(code).toBe(0);
    expect(called).toBe(false);
  });

  test("everything up to date writes nothing", async () => {
    writeRoot({
      name: "root",
      private: true,
      workspaces: ["packages/*"],
      catalog: { dep: "^1.0.0" },
    });
    const code = await updateCommand(
      { cwd: dir, all: true },
      { fetchImpl: fakeFetch({ "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} } }) },
    );
    expect(code).toBe(0);
    const written = JSON.parse(await Bun.file(join(dir, "package.json")).text());
    expect(written.catalog.dep).toBe("^1.0.0");
  });

  test("latest level bumps a pinned version across majors", async () => {
    writeRoot({
      name: "root",
      private: true,
      workspaces: ["packages/*"],
      catalog: { dep: "1.0.0" },
    });
    const code = await updateCommand(
      { cwd: dir, all: true, level: "latest" },
      { fetchImpl: fakeFetch({ "dist-tags": { latest: "2.0.0" }, versions: { "1.0.0": {}, "2.0.0": {} } }) },
    );
    expect(code).toBe(0);
    const written = JSON.parse(await Bun.file(join(dir, "package.json")).text());
    expect(written.catalog.dep).toBe("2.0.0");
  });

  test("writes back into a workspaces-nested catalog", async () => {
    writeRoot({
      name: "root",
      private: true,
      workspaces: {
        packages: ["packages/*"],
        catalog: { dep: "^1.0.0" },
      },
    });
    const code = await updateCommand(
      { cwd: dir, all: true },
      { fetchImpl: fakeFetch({ "dist-tags": { latest: "1.2.0" }, versions: { "1.0.0": {}, "1.2.0": {} } }) },
    );
    expect(code).toBe(0);
    const written = JSON.parse(await Bun.file(join(dir, "package.json")).text());
    expect(written.workspaces.catalog.dep).toBe("^1.2.0");
    expect(written.workspaces.packages).toEqual(["packages/*"]);
    expect(written.catalog).toBeUndefined();
  });
});
