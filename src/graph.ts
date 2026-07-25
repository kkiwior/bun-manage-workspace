import type { WorkspacePackage } from "./workspace.ts";
import { parse, parseRange, satisfies } from "./semver-lite.ts";

export class CycleError extends Error {
  constructor(public cycle: string[]) {
    super(`Dependency cycle in workspace: ${cycle.join(" -> ")}`);
    this.name = "CycleError";
  }
}

export interface Graph {
  packages: Map<string, WorkspacePackage>;
  deps: Map<string, string[]>;
  dependents: Map<string, string[]>;
}

const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies"] as const;

function linkCheck(spec: string, localVersion: string): string | null {
  if (spec.startsWith("workspace:")) {
    const inner = spec.slice("workspace:".length).trim();
    const local = parse(localVersion);
    if (!local) return `workspace package has invalid version "${localVersion}"`;
    if (inner === "*" || inner === "") return null;
    if (inner === "^" || inner === "~") return null;
    const range = parseRange(inner);
    if (!range) return `unsupported range "${spec}"`;
    if (!satisfies(local, range)) {
      return `workspace version ${localVersion} does not satisfy ${spec}`;
    }
    return null;
  }
  if (spec.startsWith("catalog:")) return "catalog: reference (external package)";
  const range = parseRange(spec);
  if (!range) return `unsupported specifier "${spec}"`;
  const local = parse(localVersion);
  if (!local) return `workspace package has invalid version "${localVersion}"`;
  if (!satisfies(local, range)) return `version ${localVersion} does not satisfy range "${spec}"`;
  return null;
}

export function buildGraph(packages: Map<string, WorkspacePackage>): Graph {
  const deps = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  for (const name of packages.keys()) {
    deps.set(name, []);
    dependents.set(name, []);
  }

  const mismatches: string[] = [];
  for (const pkg of packages.values()) {
    const edges = new Set<string>();
    for (const field of DEP_FIELDS) {
      for (const [depName, spec] of Object.entries(pkg[field])) {
        const target = packages.get(depName);
        if (!target) continue;
        if (depName === pkg.name) continue;
        const reason = linkCheck(spec, target.version);
        if (reason === null) {
          edges.add(depName);
        } else if (spec.startsWith("workspace:")) {
          mismatches.push(`${pkg.name} -> ${depName}: ${reason}`);
        }
      }
    }
    deps.set(pkg.name, [...edges].sort());
  }
  if (mismatches.length > 0) {
    throw new Error("Unsatisfied workspace ranges:\n  " + mismatches.join("\n  "));
  }

  for (const [name, list] of deps) {
    for (const dep of list) dependents.get(dep)!.push(name);
  }
  for (const list of dependents.values()) list.sort();

  return { packages, deps, dependents };
}

function assertKnown(graph: Graph, name: string): void {
  if (!graph.packages.has(name)) {
    throw new Error(`Package "${name}" does not exist in the workspace`);
  }
}

function reach(edges: Map<string, string[]>, name: string): Set<string> {
  const seen = new Set<string>();
  const stack = [name];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of edges.get(cur) ?? []) stack.push(next);
  }
  return seen;
}

function findCycle(deps: Map<string, string[]>, nodes: Set<string>): string[] {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    state.set(node, 1);
    stack.push(node);
    for (const next of deps.get(node) ?? []) {
      if (!nodes.has(next)) continue;
      if (state.get(next) === 1) {
        return [...stack.slice(stack.indexOf(next)), next];
      }
      if (state.get(next) === undefined) {
        const found = visit(next);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(node, 2);
    return null;
  };
  for (const node of nodes) {
    if (state.get(node) === undefined) {
      const found = visit(node);
      if (found) return found;
    }
  }
  return [];
}

export function topoSort(graph: Graph, nodes: Set<string>): string[] {
  const indegree = new Map<string, number>();
  for (const n of nodes) indegree.set(n, 0);
  for (const n of nodes) {
    for (const dep of graph.deps.get(n) ?? []) {
      if (nodes.has(dep)) indegree.set(n, indegree.get(n)! + 1);
    }
  }

  const ready = [...nodes].filter((n) => indegree.get(n) === 0).sort();
  let head = 0;
  const insertSorted = (name: string): void => {
    let lo = head + 1;
    let hi = ready.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ready[mid]! < name) lo = mid + 1;
      else hi = mid;
    }
    ready.splice(lo, 0, name);
  };

  const order: string[] = [];
  for (; head < ready.length; head++) {
    const node = ready[head]!;
    order.push(node);
    for (const dependent of graph.dependents.get(node) ?? []) {
      if (!nodes.has(dependent)) continue;
      const d = indegree.get(dependent)! - 1;
      indegree.set(dependent, d);
      if (d === 0) insertSorted(dependent);
    }
  }

  if (order.length !== nodes.size) {
    throw new CycleError(findCycle(graph.deps, nodes));
  }
  return order;
}

export function resolveFrom(graph: Graph, name: string): string[] {
  assertKnown(graph, name);
  return topoSort(graph, reach(graph.deps, name));
}

export function reachable(graph: Graph, name: string, direction: "deps" | "dependents"): Set<string> {
  assertKnown(graph, name);
  return reach(direction === "deps" ? graph.deps : graph.dependents, name);
}

export function resolveDependents(graph: Graph, name: string): string[] {
  assertKnown(graph, name);
  const all = reach(graph.dependents, name);
  all.delete(name);
  return topoSort(graph, all);
}

export function allNonPrivate(graph: Graph): string[] {
  const nodes = new Set<string>();
  for (const [name, pkg] of graph.packages) {
    if (!pkg.private) nodes.add(name);
  }
  return topoSort(graph, nodes);
}

export function whyChains(graph: Graph, name: string): string[][] {
  assertKnown(graph, name);
  const chains: string[][] = [];
  const walk = (node: string, path: string[]): void => {
    const parents = (graph.dependents.get(node) ?? []).filter((p) => !path.includes(p));
    if (parents.length === 0) {
      if (path.length > 1) chains.push(path);
      return;
    }
    for (const p of parents) walk(p, [...path, p]);
  };
  walk(name, [name]);
  return chains;
}
