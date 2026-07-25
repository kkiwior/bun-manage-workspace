#!/usr/bin/env bun
import pkg from "../package.json";
import { runCommand } from "./commands/run.ts";
import { updateCommand } from "./commands/update.ts";
import { graphCommand, whyCommand } from "./commands/graph.ts";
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
  ${cmd("help")}             Show this help

${section("bmw run")}
  ${dim("(default)")}        everything starts at once, but each package waits for
                   its workspace dependencies to finish first; at the
                   workspace root — all non-private packages
  ${flag("--to")} <pkg>      the package and its workspace dependencies
  ${flag("--from")} <pkg>    the package and its dependents
  ${flag("--only")} <pkg>    just the package, no dependencies
  ${flag("--dependents")}    also run packages depending on cwd (after it)
  ${flag("--all")}           all non-private packages, regardless of cwd
  ${flag("--no-deps")}       only the cwd package
  ${flag("--parallel")}, ${flag("-p")}  run everything at once, without waiting for deps
  ${flag("--no-cache")}      skip cache reads (entries are still refreshed)
  ${flag("--dry-run")}       print the plan without executing (shows cache hits)

  Selectors (${flag("--to")}/${flag("--from")}/${flag("--only")}) work from any cwd, accept a
  package name or a path (relative or absolute), and can be
  repeated to union several packages.

${section("bmw update")}
  ${dim("(default)")}        bump within existing ranges (^, ~), interactive picker
  ${flag("--latest")}        allow major version jumps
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

const VALUE_FLAGS = new Set(["to", "from", "only", "registry"]);

function parseArgs(argv: string[]): Parsed {
  const flags: Record<string, string | boolean> = {};
  const values: Record<string, string[]> = {};
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (VALUE_FLAGS.has(name)) {
        const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
        if (value === undefined) {
          throw new Error(`Flag --${name} requires a value`);
        }
        (values[name] ??= []).push(value);
      } else if (eq === -1) {
        flags[name] = true;
      } else {
        flags[name] = arg.slice(eq + 1);
      }
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (const ch of arg.slice(1)) flags[ch] = true;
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
      return runCommand({
        cwd,
        script,
        dependents: flags.dependents === true,
        all: flags.all === true,
        noDeps: flags["no-deps"] === true,
        noCache: flags["no-cache"] === true,
        parallel: flags.parallel === true || flags.p === true,
        dryRun: flags["dry-run"] === true,
        to: values.to,
        from: values.from,
        only: values.only,
      });
    }
    case "update":
      return updateCommand({
        cwd,
        latest: flags.latest === true,
        all: flags.all === true,
        registry: values.registry?.at(-1),
      });
    case "graph":
      return graphCommand(cwd, flags.all === true);
    case "why": {
      const name = positionals[0];
      if (!name) {
        fail("missing package name — usage: bmw why <package>");
        return 1;
      }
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
