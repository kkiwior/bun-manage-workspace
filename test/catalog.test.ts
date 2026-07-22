import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readCatalogs, detectIndent, applyUpdates, DEFAULT_CATALOG } from "../src/catalog.ts";

describe("readCatalogs", () => {
  test("reads the default and named catalogs", () => {
    const entries = readCatalogs({
      catalog: { react: "^18.2.0" },
      catalogs: { tools: { typescript: "^5.4.0", eslint: "9.0.0" } },
    });
    expect(entries).toEqual([
      { catalog: DEFAULT_CATALOG, name: "react", spec: "^18.2.0" },
      { catalog: "tools", name: "typescript", spec: "^5.4.0" },
      { catalog: "tools", name: "eslint", spec: "9.0.0" },
    ]);
  });

  test("no catalogs means an empty list", () => {
    expect(readCatalogs({ name: "x" })).toEqual([]);
  });
});

describe("detectIndent", () => {
  test("detects spaces and tabs", () => {
    expect(detectIndent('{\n  "a": 1\n}')).toBe("  ");
    expect(detectIndent('{\n    "a": 1\n}')).toBe("    ");
    expect(detectIndent('{\n\t"a": 1\n}')).toBe("\t");
  });

  test("defaults to two spaces for single-line JSON", () => {
    expect(detectIndent('{"a":1}')).toBe("  ");
  });
});

describe("applyUpdates", () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bmw-catalog-"));
    path = join(dir, "package.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("updates default and named catalogs, preserving formatting", async () => {
    writeFileSync(
      path,
      JSON.stringify(
        {
          name: "root",
          catalog: { react: "^18.2.0", vue: "^3.4.0" },
          catalogs: { tools: { typescript: "^5.4.0" } },
        },
        null,
        4,
      ) + "\n",
    );
    await applyUpdates(path, [
      { catalog: DEFAULT_CATALOG, name: "react", newSpec: "^18.3.1" },
      { catalog: "tools", name: "typescript", newSpec: "^5.5.3" },
    ]);
    const out = readFileSync(path, "utf8");
    expect(out.endsWith("\n")).toBe(true);
    expect(out).toContain('\n    "catalog"');
    const parsed = JSON.parse(out);
    expect(parsed.catalog).toEqual({ react: "^18.3.1", vue: "^3.4.0" });
    expect(parsed.catalogs.tools.typescript).toBe("^5.5.3");
    expect(parsed.name).toBe("root");
  });

  test("preserves tabs and a missing trailing newline", async () => {
    writeFileSync(path, '{\n\t"catalog": {\n\t\t"react": "^18.2.0"\n\t}\n}');
    await applyUpdates(path, [{ catalog: DEFAULT_CATALOG, name: "react", newSpec: "^19.0.0" }]);
    const out = readFileSync(path, "utf8");
    expect(out.endsWith("\n")).toBe(false);
    expect(out).toContain('\n\t"catalog"');
    expect(JSON.parse(out).catalog.react).toBe("^19.0.0");
  });

  test("throws for a missing entry", async () => {
    writeFileSync(path, JSON.stringify({ catalog: { react: "^18.0.0" } }));
    expect(
      applyUpdates(path, [{ catalog: DEFAULT_CATALOG, name: "vue", newSpec: "^3.0.0" }]),
    ).rejects.toThrow(/No entry/);
  });
});
