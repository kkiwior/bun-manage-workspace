import { describe, test, expect } from "bun:test";
import {
  buildGraph,
  topoSort,
  resolveFrom,
  resolveDependents,
  allNonPrivate,
  whyChains,
  CycleError,
} from "../src/graph.ts";
import type { WorkspacePackage } from "../src/workspace.ts";

interface PkgOpts {
  version?: string;
  private?: boolean;
  deps?: Record<string, string>;
  devDeps?: Record<string, string>;
  peerDeps?: Record<string, string>;
}

function pkg(name: string, opts: PkgOpts = {}): WorkspacePackage {
  return {
    name,
    version: opts.version ?? "1.0.0",
    dir: `/ws/${name}`,
    private: opts.private ?? false,
    dependencies: opts.deps ?? {},
    devDependencies: opts.devDeps ?? {},
    peerDependencies: opts.peerDeps ?? {},
    scripts: {},
  };
}

function graphOf(...pkgs: WorkspacePackage[]) {
  return buildGraph(new Map(pkgs.map((p) => [p.name, p])));
}

function diamond() {
  return graphOf(
    pkg("a", { deps: { b: "workspace:*", c: "workspace:*" } }),
    pkg("b", { deps: { d: "workspace:*" } }),
    pkg("c", { deps: { d: "workspace:*" } }),
    pkg("d"),
  );
}

describe("buildGraph", () => {
  test("builds edges for workspace:*", () => {
    const g = graphOf(pkg("a", { deps: { b: "workspace:*" } }), pkg("b"));
    expect(g.deps.get("a")).toEqual(["b"]);
    expect(g.dependents.get("b")).toEqual(["a"]);
  });

  test("supports workspace:^, workspace:~ and workspace:<version>", () => {
    const g = graphOf(
      pkg("a", { deps: { b: "workspace:^", c: "workspace:~", d: "workspace:1.0.0" } }),
      pkg("b"),
      pkg("c"),
      pkg("d"),
    );
    expect(g.deps.get("a")).toEqual(["b", "c", "d"]);
  });

  test("workspace: with an unsatisfied version is an error", () => {
    expect(() =>
      graphOf(pkg("a", { deps: { b: "workspace:2.0.0" } }), pkg("b", { version: "1.0.0" })),
    ).toThrow(/does not satisfy/);
  });

  test("plain semver satisfied by the local version links", () => {
    const g = graphOf(pkg("a", { deps: { b: "^1.0.0" } }), pkg("b", { version: "1.2.0" }));
    expect(g.deps.get("a")).toEqual(["b"]);
  });

  test("plain semver not satisfied means a registry dependency, no edge", () => {
    const g = graphOf(pkg("a", { deps: { b: "^2.0.0" } }), pkg("b", { version: "1.0.0" }));
    expect(g.deps.get("a")).toEqual([]);
  });

  test("catalog: and packages outside the workspace are ignored", () => {
    const g = graphOf(
      pkg("a", { deps: { b: "catalog:", react: "^18.0.0", c: "npm:other@1.0.0" } }),
      pkg("b"),
    );
    expect(g.deps.get("a")).toEqual([]);
  });

  test("includes devDependencies and peerDependencies", () => {
    const g = graphOf(
      pkg("a", { devDeps: { b: "workspace:*" }, peerDeps: { c: "workspace:*" } }),
      pkg("b"),
      pkg("c"),
    );
    expect(g.deps.get("a")).toEqual(["b", "c"]);
  });

  test("semver star links", () => {
    const g = graphOf(pkg("a", { deps: { b: "*" } }), pkg("b"));
    expect(g.deps.get("a")).toEqual(["b"]);
  });
});

describe("resolveFrom (topo from cwd)", () => {
  test("diamond: dependencies before dependents, root last", () => {
    expect(resolveFrom(diamond(), "a")).toEqual(["d", "b", "c", "a"]);
  });

  test("resolves only the reachable subgraph", () => {
    const g = graphOf(
      pkg("a", { deps: { b: "workspace:*" } }),
      pkg("b"),
      pkg("unrelated", { deps: { x: "workspace:*" } }),
      pkg("x"),
    );
    expect(resolveFrom(g, "a")).toEqual(["b", "a"]);
  });

  test("a leaf returns only itself", () => {
    expect(resolveFrom(diamond(), "d")).toEqual(["d"]);
  });

  test("a cycle throws CycleError with a path", () => {
    const g = graphOf(
      pkg("a", { deps: { b: "workspace:*" } }),
      pkg("b", { deps: { c: "workspace:*" } }),
      pkg("c", { deps: { a: "workspace:*" } }),
    );
    try {
      resolveFrom(g, "a");
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CycleError);
      const cycle = (e as CycleError).cycle;
      expect(cycle[0]).toBe(cycle[cycle.length - 1]);
      expect(new Set(cycle)).toEqual(new Set(["a", "b", "c"]));
    }
  });

  test("unknown package throws", () => {
    expect(() => resolveFrom(diamond(), "ghost")).toThrow(/does not exist/);
  });
});

describe("topoSort", () => {
  test("deterministic alphabetical tie-break", () => {
    const g = graphOf(pkg("z"), pkg("m"), pkg("a"), pkg("q"));
    const order = topoSort(g, new Set(["z", "m", "a", "q"]));
    expect(order).toEqual(["a", "m", "q", "z"]);
  });

  test("keeps topo order under alphabetical interleaving", () => {
    const g = graphOf(pkg("b", { deps: { a: "workspace:*" } }), pkg("a"), pkg("c"));
    expect(topoSort(g, new Set(["a", "b", "c"]))).toEqual(["a", "b", "c"]);
  });

  test("edges outside the subgraph are ignored", () => {
    const g = graphOf(pkg("a", { deps: { b: "workspace:*" } }), pkg("b"));
    expect(topoSort(g, new Set(["a"]))).toEqual(["a"]);
  });
});

describe("resolveDependents", () => {
  test("diamond: dependents in topo order, no duplicates", () => {
    const g = diamond();
    expect(resolveDependents(g, "d")).toEqual(["b", "c", "a"]);
    expect(resolveDependents(g, "b")).toEqual(["a"]);
    expect(resolveDependents(g, "a")).toEqual([]);
  });

  test("chain through intermediate packages", () => {
    const g = graphOf(
      pkg("app", { deps: { mid: "workspace:*" } }),
      pkg("mid", { deps: { lib: "workspace:*" } }),
      pkg("lib"),
    );
    expect(resolveDependents(g, "lib")).toEqual(["mid", "app"]);
  });
});

describe("allNonPrivate", () => {
  test("skips private packages, keeps topo order", () => {
    const g = graphOf(
      pkg("app", { deps: { lib: "workspace:*" } }),
      pkg("lib"),
      pkg("tools", { private: true, deps: { lib: "workspace:*" } }),
    );
    expect(allNonPrivate(g)).toEqual(["lib", "app"]);
  });
});

describe("whyChains", () => {
  test("shows chains up to top-level packages", () => {
    const g = graphOf(
      pkg("app", { deps: { mid: "workspace:*" } }),
      pkg("cli", { deps: { mid: "workspace:*" } }),
      pkg("mid", { deps: { lib: "workspace:*" } }),
      pkg("lib"),
    );
    expect(whyChains(g, "lib")).toEqual([
      ["lib", "mid", "app"],
      ["lib", "mid", "cli"],
    ]);
  });

  test("no dependents means an empty list", () => {
    const g = graphOf(pkg("a", { deps: { b: "workspace:*" } }), pkg("b"));
    expect(whyChains(g, "a")).toEqual([]);
  });
});
