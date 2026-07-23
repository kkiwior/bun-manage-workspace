import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseBunfig, parseNpmrc, resolveRegistry, loadRegistryConfig } from "../src/registry-config.ts";
import { updateCommand } from "../src/commands/update.ts";

describe("parseBunfig", () => {
  test("parses a default registry as string and inline table", () => {
    expect(parseBunfig('[install]\nregistry = "https://r.example.com/"').defaultRegistry).toEqual({
      url: "https://r.example.com",
    });
    const t = parseBunfig('[install]\nregistry = { url = "https://r.example.com/", token = "abc" }');
    expect(t.defaultRegistry).toEqual({ url: "https://r.example.com", token: "abc" });
  });

  test("parses scoped registries", () => {
    const cfg = parseBunfig(
      '[install.scopes]\nmyorg = "https://org.example.com"\n"@other" = { url = "https://other.example.com", token = "tok" }',
    );
    expect(cfg.scopes.get("myorg")).toEqual({ url: "https://org.example.com" });
    expect(cfg.scopes.get("@other")).toEqual({ url: "https://other.example.com", token: "tok" });
  });

  test("expands env variables", () => {
    process.env.BMW_TEST_TOKEN = "secret123";
    const cfg = parseBunfig('[install.scopes]\nmyorg = { url = "https://o.example.com", token = "$BMW_TEST_TOKEN" }');
    expect(cfg.scopes.get("myorg")?.token).toBe("secret123");
    delete process.env.BMW_TEST_TOKEN;
  });

  test("ignores comments and unknown sections", () => {
    const cfg = parseBunfig('# comment\n[cache]\ndir = "x"\n');
    expect(cfg.defaultRegistry).toBeUndefined();
    expect(cfg.scopes.size).toBe(0);
  });
});

describe("parseNpmrc", () => {
  test("parses default, scoped registries and tokens", () => {
    const cfg = parseNpmrc(
      [
        "registry=https://default.example.com/",
        "@myorg:registry=https://org.example.com",
        "//org.example.com/:_authToken=tok1",
        "; comment",
      ].join("\n"),
    );
    expect(cfg.defaultRegistry).toEqual({ url: "https://default.example.com" });
    expect(cfg.scopes.get("@myorg")).toEqual({ url: "https://org.example.com" });
    expect(cfg.tokens.get("org.example.com")).toBe("tok1");
  });
});

describe("resolveRegistry", () => {
  const config = {
    defaultRegistry: { url: "https://default.example.com" },
    scopes: new Map([["@myorg", { url: "https://org.example.com" }]]),
    tokens: new Map([["org.example.com", "tok1"]]),
  };

  test("scoped package uses its scoped registry with host token", () => {
    expect(resolveRegistry("@myorg/lib", config)).toEqual({
      url: "https://org.example.com",
      token: "tok1",
    });
  });

  test("unscoped package uses the default registry", () => {
    expect(resolveRegistry("react", config)).toEqual({ url: "https://default.example.com" });
  });

  test("scope without leading @ also matches", () => {
    const cfg = { ...config, scopes: new Map([["myorg", { url: "https://org.example.com" }]]) };
    expect(resolveRegistry("@myorg/lib", cfg).url).toBe("https://org.example.com");
  });

  test("no config falls back to npmjs", () => {
    expect(resolveRegistry("react", { scopes: new Map(), tokens: new Map() }).url).toBe(
      "https://registry.npmjs.org",
    );
  });
});

describe("loadRegistryConfig", () => {
  let home: string;
  let root: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "bmw-home-"));
    root = mkdtempSync(join(tmpdir(), "bmw-root-"));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  test("precedence: global bunfig < user npmrc < project npmrc < project bunfig", async () => {
    writeFileSync(join(home, ".bunfig.toml"), '[install]\nregistry = "https://global-bunfig.example.com"\n[install.scopes]\na = "https://a-global.example.com"\n');
    writeFileSync(join(home, ".npmrc"), "registry=https://user-npmrc.example.com\n@a:registry=https://a-user.example.com\n");
    writeFileSync(join(root, ".npmrc"), "registry=https://project-npmrc.example.com\n");
    writeFileSync(join(root, "bunfig.toml"), '[install]\nregistry = "https://project-bunfig.example.com"\n');

    const config = await loadRegistryConfig(root, home);
    expect(config.defaultRegistry?.url).toBe("https://project-bunfig.example.com");
    expect(resolveRegistry("@a/lib", config).url).toBe("https://a-user.example.com");
  });

  test("global bunfig is used when nothing overrides it", async () => {
    writeFileSync(join(home, ".bunfig.toml"), '[install]\nregistry = "https://global-bunfig.example.com"\n');
    const config = await loadRegistryConfig(root, home);
    expect(resolveRegistry("react", config).url).toBe("https://global-bunfig.example.com");
  });

  test("no config anywhere falls back to npmjs", async () => {
    const config = await loadRegistryConfig(root, home);
    expect(resolveRegistry("react", config).url).toBe("https://registry.npmjs.org");
  });
});

describe("bmw update — custom registry", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bmw-reg-"));
    mkdirSync(join(dir, "packages", "a"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        catalog: { "fake-dep": "^1.0.0" },
      }),
    );
    writeFileSync(join(dir, "packages", "a", "package.json"), JSON.stringify({ name: "a", version: "1.0.0" }));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const fakeMeta = {
    "dist-tags": { latest: "1.5.0" },
    versions: { "1.0.0": {}, "1.5.0": {} },
  };

  function fakeFetch(urls: string[]) {
    return async (url: string): Promise<Response> => {
      urls.push(url);
      return new Response(JSON.stringify(fakeMeta), { status: 200 });
    };
  }

  test("--registry flag overrides the default registry", async () => {
    const urls: string[] = [];
    const code = await updateCommand(
      { cwd: dir, all: true, registry: "https://custom.example.com" },
      { fetchImpl: fakeFetch(urls) },
    );
    expect(code).toBe(0);
    expect(urls).toEqual(["https://custom.example.com/fake-dep"]);
    const written = JSON.parse(await Bun.file(join(dir, "package.json")).text());
    expect(written.catalog["fake-dep"]).toBe("^1.5.0");
  });

  test("bunfig.toml default registry is respected", async () => {
    writeFileSync(join(dir, "bunfig.toml"), '[install]\nregistry = "https://bunfig.example.com"\n');
    const urls: string[] = [];
    const code = await updateCommand({ cwd: dir, all: true }, { fetchImpl: fakeFetch(urls) });
    expect(code).toBe(0);
    expect(urls).toEqual(["https://bunfig.example.com/fake-dep"]);
  });

  test(".npmrc scoped registry is used for matching scope", async () => {
    writeFileSync(join(dir, ".npmrc"), "@fake:registry=https://scoped.example.com\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        catalog: { "@fake/dep": "^1.0.0" },
      }),
    );
    const urls: string[] = [];
    const code = await updateCommand({ cwd: dir, all: true }, { fetchImpl: fakeFetch(urls) });
    expect(code).toBe(0);
    expect(urls).toEqual(["https://scoped.example.com/@fake%2Fdep"]);
  });
});
