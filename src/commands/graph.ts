import { loadWorkspace, findPackageAt } from "../workspace.ts";
import { buildGraph, whyChains, type Graph } from "../graph.ts";
import { accent, bold, cyan, dim, gray, magenta, yellow } from "../tui/style.ts";

function printTree(graph: Graph, root: string, out: string[]): void {
  const seen = new Set<string>([root]);
  const walk = (name: string, prefix: string): void => {
    const deps = graph.deps.get(name) ?? [];
    deps.forEach((dep, i) => {
      const last = i === deps.length - 1;
      const branch = last ? "└── " : "├── ";
      const linePrefix = `${prefix}${gray(branch)}`;
      if (seen.has(dep)) {
        out.push(`${linePrefix}${cyan(dep)} ${yellow(dim("(cycle / already shown)"))}`);
        return;
      }
      out.push(`${linePrefix}${cyan(dep)}`);
      seen.add(dep);
      walk(dep, prefix + (last ? "    " : `${gray("│")}   `));
    });
  };
  out.push(accent(root));
  walk(root, "");
}

export async function graphCommand(cwd: string, all: boolean): Promise<number> {
  const ws = await loadWorkspace(cwd);
  const graph = buildGraph(ws.packages);
  const out: string[] = [];

  if (all) {
    const roots = [...graph.packages.keys()]
      .filter((n) => (graph.dependents.get(n) ?? []).length === 0)
      .sort();
    if (roots.length === 0) {
      console.log("No packages without dependents (cycle spanning the whole graph?)");
      return 1;
    }
    for (const root of roots) printTree(graph, root, out);
  } else {
    const pkg = findPackageAt(ws, cwd);
    if (!pkg) {
      console.log("cwd is not inside a workspace package (use --all at the root)");
      return 1;
    }
    printTree(graph, pkg.name, out);
  }

  console.log(out.join("\n"));
  return 0;
}

export async function whyCommand(cwd: string, name: string): Promise<number> {
  const ws = await loadWorkspace(cwd);
  const graph = buildGraph(ws.packages);
  const chains = whyChains(graph, name);

  if (chains.length === 0) {
    console.log(`No workspace package depends on ${accent(name)}`);
    return 0;
  }
  console.log(`${bold("Packages depending on")} ${magenta(bold(name))}${bold(":")}`);
  for (const chain of chains) {
    const styled = [...chain].reverse().map((p) => (p === name ? magenta(bold(p)) : cyan(p)));
    console.log(`  ${styled.join(` ${dim("→")} `)}`);
  }
  return 0;
}
