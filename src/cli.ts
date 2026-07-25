#!/usr/bin/env bun
import pkg from "../package.json";
import { bold, dim, cyan, green, yellow, magenta, red, sym } from "./tui/style.ts";

const section = (s: string): string => bold(yellow(s));
const cmd = (s: string): string => cyan(s);
const flag = (s: string): string => green(s);

const fail = (msg: string): void => {
  console.error(`${red(sym.fail)} bmw: ${msg}`);
};

const HELP = `
${bold(magenta("bmw"))} ${dim(`v${pkg.version}`)} — Bun Multi-Workspace CLI

${section("Usage")}
  ${cmd("bmw")} <command> [flags]

${section("Commands")}
  ${cmd("run")} <script>     Run a package.json script across the dependency graph
  ${cmd("update")}           Interactively bump catalog dependencies
  ${cmd("graph")} [--all]    Print the workspace dependency tree
  ${cmd("why")} <package>    Show which packages depend on <package>
  ${cmd("cache")} [clean]    Show cache stats, or clear it with "clean"
  ${cmd("help")}             Show this help

${section("bmw run")}
  ${dim("(default)")}        everything starts at once, but each package waits for
                   its workspace dependencies to finish first; at the
                   workspace root — all non-private packages
  ${flag("--to")}, ${flag("-t")} <pkg>    the package and its workspace dependencies
  ${flag("--from")}, ${flag("-f")} <pkg>  the package and its dependents
  ${flag("--only")}, ${flag("-o")} <pkg>  just the package, no dependencies
  ${flag("--deps")}, ${flag("-d")} [pkg]  only the package's dependencies (default: cwd)
  ${flag("--dependents")}, ${flag("-D")}  also run packages depending on cwd (after it)
  ${flag("--all")}, ${flag("-a")}         all non-private packages, regardless of cwd
  ${flag("--no-deps")}       only the cwd package
  ${flag("--parallel")}, ${flag("-p")}    run everything at once, without waiting for deps
  ${flag("--no-cache")}, ${flag("-C")}    skip cache reads (entries are still refreshed)
  ${flag("--dry-run")}, ${flag("-n")}     print the plan without executing (shows cache hits)
  ${flag("--watch")}, ${flag("-w")}       re-run the plan whenever a package in it changes

  Selectors (${flag("--to")}/${flag("--from")}/${flag("--only")}/${flag("--deps")}) work from any cwd, accept a
  package name or a path (relative or absolute), and can be
  repeated to union several packages.

${section("bmw update")}
  ${dim("(default)")}        bump within the current major, interactive picker
                   (press ${flag("p")} / ${flag("m")} / ${flag("l")} in the picker to switch between
                   patch-only, within-major and latest)
  ${flag("--level")} <lvl>   non-interactive bump level: patch, minor or latest
  ${flag("--all")}           non-interactive, update everything (automatic outside TTY)
  ${flag("--registry")} <url>  override the default npm registry
                   (scoped/default registries from bunfig.toml and .npmrc
                   are respected automatically)
`;

interface Parsed {
  command: string | undefined;
  positionals: string[];
  flags: Record<string, string | boolean>;
  values: Record<string, string[]>;
}

const VALUE_FLAGS = new Set(["to", "from", "only", "registry", "level"]);
const OPTIONAL_VALUE_FLAGS = new Set(["deps"]);
const SHORT_VALUE: Record<string, string> = { t: "to", f: "from", o: "only", d: "deps" };
const SHORT_BOOL: Record<string, string> = {
  a: "all",
  p: "parallel",
  D: "dependents",
  n: "dry-run",
  C: "no-cache",
  w: "watch",
  h: "help",
  v: "version",
};

function pushValue(values: Record<string, string[]>, name: string, value: string): void {
  (values[name] ??= []).push(value);
}

function parseArgs(argv: string[]): Parsed {
  const flags: Record<string, string | boolean> = {};
  const values: Record<string, string[]> = {};
  const positionals: string[] = [];

  const takeValue = (name: string, inline: string | undefined, i: number): { value?: string; next: number } => {
    if (inline !== undefined) return { value: inline, next: i };
    const candidate = argv[i + 1];
    const optional = OPTIONAL_VALUE_FLAGS.has(name);
    if (candidate === undefined || candidate.startsWith("-")) {
      if (optional) return { next: i };
      throw new Error(`Flag --${name} requires a value`);
    }
    if (optional && positionals.length === 0) return { next: i };
    return { value: candidate, next: i + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      if (VALUE_FLAGS.has(name) || OPTIONAL_VALUE_FLAGS.has(name)) {
        const { value, next } = takeValue(name, inline, i);
        if (value !== undefined) pushValue(values, name, value);
        else flags[name] = true;
        i = next;
      } else if (eq === -1) {
        flags[name] = true;
      } else {
        flags[name] = inline ?? true;
      }
    } else if (arg.startsWith("-") && arg.length > 1) {
      let rest = arg.slice(1);
      while (rest.length > 0) {
        const ch = rest[0]!;
        rest = rest.slice(1);
        if (SHORT_VALUE[ch]) {
          const name = SHORT_VALUE[ch];
          const inline = rest.startsWith("=") ? rest.slice(1) : rest.length > 0 ? rest : undefined;
          const { value, next } = takeValue(name, inline, i);
          if (value !== undefined) pushValue(values, name, value);
          else flags[name] = true;
          i = next;
          break;
        }
        if (SHORT_BOOL[ch]) flags[SHORT_BOOL[ch]] = true;
        else flags[ch] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { command: positionals.shift(), positionals, flags, values };
}

async function main(): Promise<number> {
  const { command, positionals, flags, values } = parseArgs(process.argv.slice(2));
  const cwd = process.cwd();

  if (flags.v || flags.version || command === "version") {
    console.log(pkg.version);
    return 0;
  }
  if (flags.h || flags.help || command === "help" || command === undefined) {
    console.log(HELP);
    return command === undefined && !flags.h && !flags.help ? 1 : 0;
  }

  switch (command) {
    case "run": {
      const script = positionals[0];
      if (!script) {
        fail("missing script name — usage: bmw run <script>");
        return 1;
      }
      const { runCommand } = await import("./commands/run.ts");
      return runCommand({
        cwd,
        script,
        dependents: flags.dependents === true,
        all: flags.all === true,
        noDeps: flags["no-deps"] === true,
        noCache: flags["no-cache"] === true,
        parallel: flags.parallel === true,
        watch: flags.watch === true,
        dryRun: flags["dry-run"] === true,
        to: values.to,
        from: values.from,
        only: values.only,
        deps: values.deps,
        depsCwd: flags.deps === true,
      });
    }
    case "update": {
      const level = values.level?.at(-1);
      if (level !== undefined && level !== "patch" && level !== "minor" && level !== "latest") {
        fail(`invalid --level "${level}" (expected patch, minor or latest)`);
        return 1;
      }
      const { updateCommand } = await import("./commands/update.ts");
      return updateCommand({
        cwd,
        level,
        all: flags.all === true,
        registry: values.registry?.at(-1),
      });
    }
    case "graph": {
      const { graphCommand } = await import("./commands/graph.ts");
      return graphCommand(cwd, flags.all === true);
    }
    case "cache": {
      const { cacheCommand } = await import("./commands/cache.ts");
      return cacheCommand(cwd, positionals[0]);
    }
    case "why": {
      const name = positionals[0];
      if (!name) {
        fail("missing package name — usage: bmw why <package>");
        return 1;
      }
      const { whyCommand } = await import("./commands/graph.ts");
      return whyCommand(cwd, name);
    }
    default:
      fail(`unknown command "${command}"`);
      console.log(HELP);
      return 1;
  }
}

try {
  process.exit(await main());
} catch (e) {
  fail((e as Error).message);
  process.exit(1);
}
