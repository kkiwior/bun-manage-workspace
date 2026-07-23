import { describe, test, expect } from "bun:test";
import { fetchMetadata, computeCandidate, REGISTRY_URL } from "../src/registry.ts";

function metaResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const REACT_META = {
  "dist-tags": { latest: "18.3.1" },
  versions: {
    "17.0.2": {},
    "18.2.0": {},
    "18.3.1": {},
    "19.0.0": {},
    "19.0.0-rc.1": {},
  },
};

describe("fetchMetadata", () => {
  test("parses abbreviated metadata and requests the abbreviated format", async () => {
    let seenUrl = "";
    let seenAccept = "";
    const meta = await fetchMetadata("react", async (url, init) => {
      seenUrl = url;
      seenAccept = (init?.headers as Record<string, string>).Accept ?? "";
      return metaResponse(REACT_META);
    });
    expect(seenUrl).toBe(`${REGISTRY_URL}/react`);
    expect(seenAccept).toBe("application/vnd.npm.install-v1+json");
    expect(meta).toEqual({ latest: "18.3.1", versions: Object.keys(REACT_META.versions) });
  });

  test("encodes scoped packages keeping @", async () => {
    let seenUrl = "";
    await fetchMetadata("@scope/pkg", async (url) => {
      seenUrl = url;
      return metaResponse(REACT_META);
    });
    expect(seenUrl).toBe(`${REGISTRY_URL}/@scope%2Fpkg`);
  });

  test("404 -> null", async () => {
    const meta = await fetchMetadata("ghost", async () => metaResponse({}, 404));
    expect(meta).toBeNull();
  });

  test("other HTTP errors -> exception", async () => {
    expect(fetchMetadata("x", async () => metaResponse({}, 500))).rejects.toThrow(/500/);
  });

  test("sends Authorization when a token is provided", async () => {
    let seenAuth = "";
    await fetchMetadata(
      "@scope/pkg",
      async (_url, init) => {
        seenAuth = (init?.headers as Record<string, string>).Authorization ?? "";
        return metaResponse(REACT_META);
      },
      "https://custom.example.com",
      "tok123",
    );
    expect(seenAuth).toBe("Bearer tok123");
  });
});

const META = { latest: "19.0.0", versions: Object.keys(REACT_META.versions) };

describe("computeCandidate", () => {
  test("by default bumps within the current range", () => {
    const c = computeCandidate("", "react", "^18.2.0", META, { latest: false });
    expect(c).toMatchObject({
      currentVersion: "18.2.0",
      newVersion: "18.3.1",
      newSpec: "^18.3.1",
      kind: "minor",
    });
  });

  test("--latest jumps majors", () => {
    const c = computeCandidate("", "react", "^18.2.0", META, { latest: true });
    expect(c).toMatchObject({ newVersion: "19.0.0", newSpec: "^19.0.0", kind: "major" });
  });

  test("skips prereleases when the current version is stable", () => {
    const meta = { latest: "1.3.0-beta.1", versions: ["1.2.0", "1.3.0-beta.1"] };
    const c = computeCandidate("", "x", "^1.2.0", meta, { latest: true });
    expect(c).toBeNull();
  });

  test("allows prereleases when the current version is a prerelease", () => {
    const meta = { latest: "1.3.0-beta.2", versions: ["1.3.0-beta.1", "1.3.0-beta.2"] };
    const c = computeCandidate("", "x", "^1.3.0-beta.1", meta, { latest: false });
    expect(c).toMatchObject({ newVersion: "1.3.0-beta.2", kind: "prerelease" });
  });

  test("tilde keeps the operator and only bumps patches", () => {
    const meta = { latest: "18.3.1", versions: ["18.2.0", "18.2.5", "18.3.1"] };
    const c = computeCandidate("", "react", "~18.2.0", meta, { latest: false });
    expect(c).toMatchObject({ newSpec: "~18.2.5", kind: "patch" });
  });

  test("pinned version: no candidate without --latest, bumped with --latest", () => {
    expect(computeCandidate("", "react", "18.2.0", META, { latest: false })).toBeNull();
    const c = computeCandidate("", "react", "18.2.0", META, { latest: true });
    expect(c).toMatchObject({ newVersion: "19.0.0", newSpec: "19.0.0" });
  });

  test("already up to date -> null", () => {
    expect(computeCandidate("", "react", "^18.3.1", META, { latest: false })).toBeNull();
  });

  test("unsupported range and star -> null", () => {
    expect(computeCandidate("", "react", ">=18.0.0", META, { latest: false })).toBeNull();
    expect(computeCandidate("", "react", "*", META, { latest: false })).toBeNull();
  });
});
