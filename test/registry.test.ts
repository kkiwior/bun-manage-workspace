import { describe, test, expect } from "bun:test";
import { fetchMetadata, fetchMetadataBun, computeCandidate, REGISTRY_URL, type BunInfoRunner } from "../src/registry.ts";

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

describe("fetchMetadataBun", () => {
  const okRunner =
    (body: unknown): BunInfoRunner =>
    async () => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });

  test("parses the versions array from bun info", async () => {
    const meta = await fetchMetadataBun("react", { runner: okRunner(["18.2.0", "18.3.1"]) });
    expect(meta).toEqual({ latest: "", versions: ["18.2.0", "18.3.1"] });
  });

  test("passes the registry override to bun info", async () => {
    let seenArgs: string[] = [];
    await fetchMetadataBun("react", {
      registry: "http://localhost:4873",
      runner: async (args) => {
        seenArgs = args;
        return { code: 0, stdout: "[]", stderr: "" };
      },
    });
    expect(seenArgs).toContain("--registry=http://localhost:4873");
    expect(seenArgs.slice(0, 3)).toEqual(["info", "react", "versions"]);
  });

  test("404 on stderr -> null", async () => {
    const runner: BunInfoRunner = async () => ({
      code: 1,
      stdout: "",
      stderr: "404 Not Found: https://registry.example.com/ghost",
    });
    expect(await fetchMetadataBun("ghost", { runner })).toBeNull();
  });

  test("other failures -> exception with the first stderr line", async () => {
    const runner: BunInfoRunner = async () => ({
      code: 1,
      stdout: "",
      stderr: "401 Unauthorized: bad token\nmore details",
    });
    expect(fetchMetadataBun("x", { runner })).rejects.toThrow("401 Unauthorized: bad token");
  });
});

describe("computeCandidate", () => {
  test("minor level bumps within the current major", () => {
    const c = computeCandidate("", "react", "^18.2.0", META, { level: "minor" });
    expect(c).toMatchObject({
      currentVersion: "18.2.0",
      newVersion: "18.3.1",
      newSpec: "^18.3.1",
      kind: "minor",
    });
  });

  test("patch level bumps only within the current minor", () => {
    const meta = { latest: "18.3.1", versions: ["18.2.0", "18.2.5", "18.3.1", "19.0.0"] };
    const c = computeCandidate("", "react", "^18.2.0", meta, { level: "patch" });
    expect(c).toMatchObject({ newVersion: "18.2.5", newSpec: "^18.2.5", kind: "patch" });
  });

  test("latest level jumps majors", () => {
    const c = computeCandidate("", "react", "^18.2.0", META, { level: "latest" });
    expect(c).toMatchObject({ newVersion: "19.0.0", newSpec: "^19.0.0", kind: "major" });
  });

  test("skips prereleases when the current version is stable", () => {
    const meta = { latest: "1.3.0-beta.1", versions: ["1.2.0", "1.3.0-beta.1"] };
    const c = computeCandidate("", "x", "^1.2.0", meta, { level: "latest" });
    expect(c).toBeNull();
  });

  test("allows prereleases when the current version is a prerelease", () => {
    const meta = { latest: "1.3.0-beta.2", versions: ["1.3.0-beta.1", "1.3.0-beta.2"] };
    const c = computeCandidate("", "x", "^1.3.0-beta.1", meta, { level: "minor" });
    expect(c).toMatchObject({ newVersion: "1.3.0-beta.2", kind: "prerelease" });
  });

  test("keeps the tilde operator at every level", () => {
    const meta = { latest: "18.3.1", versions: ["18.2.0", "18.2.5", "18.3.1"] };
    const patch = computeCandidate("", "react", "~18.2.0", meta, { level: "patch" });
    expect(patch).toMatchObject({ newSpec: "~18.2.5", kind: "patch" });
    const minor = computeCandidate("", "react", "~18.2.0", meta, { level: "minor" });
    expect(minor).toMatchObject({ newSpec: "~18.3.1", kind: "minor" });
  });

  test("pinned version: null at patch level, bumped at minor and latest", () => {
    expect(computeCandidate("", "react", "18.2.0", META, { level: "patch" })).toBeNull();
    const minor = computeCandidate("", "react", "18.2.0", META, { level: "minor" });
    expect(minor).toMatchObject({ newVersion: "18.3.1", newSpec: "18.3.1" });
    const latest = computeCandidate("", "react", "18.2.0", META, { level: "latest" });
    expect(latest).toMatchObject({ newVersion: "19.0.0", newSpec: "19.0.0" });
  });

  test("already up to date -> null", () => {
    expect(computeCandidate("", "react", "^18.3.1", META, { level: "minor" })).toBeNull();
  });

  test("unsupported range and star -> null", () => {
    expect(computeCandidate("", "react", ">=18.0.0", META, { level: "minor" })).toBeNull();
    expect(computeCandidate("", "react", "*", META, { level: "minor" })).toBeNull();
  });
});
