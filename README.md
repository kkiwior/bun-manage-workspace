# bun-manage-workspace

A CLI for managing [bun](https://bun.sh) workspaces — filling the gaps in bun's
native workspace support. Zero runtime dependencies, bun-only.

Available as both `bun-manage-workspace` and the short alias `bmw`.

## Why

Bun's workspace tooling is limited:

- `bun update --interactive` does not touch **catalogs** (`catalog` / `catalogs`
  in the root `package.json`) — `bmw update` does.
- There is no built-in way to run a script across a dependency subtree — e.g.
  build every workspace dependency of the app you're working on before building
  the app itself — `bmw run` does exactly that, with caching.

## Installation

```sh
bun install -g bun-manage-workspace
```

or run it without installing:

```sh
bunx bun-manage-workspace <command>
bunx bmw <command>
```

Requires bun. Works inside any repository whose root `package.json` declares
`workspaces`.

## Commands

### `bmw run <script> [flags]`

Runs a `package.json` script across the workspace dependency graph. By default
**everything starts at once, but each package waits for its workspace
dependencies to finish first** — a package's script spawns the moment all of
its in-plan dependencies have completed, with no global wave barriers.
If a package fails, everything that (transitively) depends on it is blocked
(skipped) and the run aborts with its exit code.

| Mode | What runs |
| --- | --- |
| default (inside a package) | all transitive workspace dependencies of the cwd package, then the package itself |
| default (at the workspace root) | all non-private packages |
| `--to`, `-t <pkg>` | the package and its workspace dependencies (from any cwd, repeatable) |
| `--from`, `-f <pkg>` | the package and its dependents (from any cwd, repeatable) |
| `--only`, `-o <pkg>` | just the package, no dependencies (repeatable) |
| `--deps`, `-d [pkg]` | only the package's dependencies, without the package itself (default: cwd package) |
| `--dependents`, `-D` | default plan plus the packages that (transitively) depend on cwd, after it |
| `--all`, `-a` | all non-private packages, regardless of cwd |
| `--no-deps` | only the cwd package |
| `--parallel`, `-p` | run everything at once, without waiting for dependencies |
| `--no-cache`, `-C` | skip cache reads (entries are still refreshed) |
| `--dry-run`, `-n` | print the plan without executing (shows cache hits) |

Selectors accept a package name **or a path** (relative to cwd or absolute):
`bmw run build --to packages/api` works the same as `--to @acme/api`.
Values also work attached (`-t@acme/api`, `-t=@acme/api`) and boolean short
flags cluster (`-an` = `--all --dry-run`).

Repeated selectors union: `bmw run build --to @acme/api --to @acme/web` builds
both apps and everything they need.

Packages without the script are skipped with a note. In the default
cwd-relative mode the script must exist in the cwd package.

```sh
bmw run build                  # build deps, then the current package
bmw run build --dependents     # ...and everything that depends on it
bmw run test --all             # run "test" across the whole workspace
bmw run build --dry-run        # show the plan
```

#### Cache

Results are cached in `<root>/node_modules/.cache/bmw/run/`. The cache key is
the script name + a hash of the package's files + the content keys of its
workspace dependencies, so a change in a dependency invalidates its dependents
automatically. Cache hits are skipped: `▸ @acme/core — unchanged (cache), skipped`.

Hashed files exclude `node_modules`, `.git`, `dist`, `build`, `out`, `.next`,
`coverage` and friends. Add custom ignore globs (one per line, `#` comments) to
a `.bmwignore` file in the workspace root and/or in a package directory.
Override the cache location with the `BMW_CACHE_DIR` environment variable.

### `bmw update [flags]`

Interactive updater for catalog dependencies — like `bun update --interactive`,
but for `catalog` / `catalogs` in the root `package.json`.

Arrow keys to move, `space` to select (nothing is selected by default), `a` to
toggle all, `enter` to confirm, `esc` to cancel. Entries are grouped with
aligned columns and colored by bump kind (major red, minor cyan, patch green,
prerelease yellow).

| Flag | Effect |
| --- | --- |
| default | bump within existing ranges (`^`, `~`), interactive picker |
| `--latest` | allow major version jumps |
| `--all` | non-interactive, update everything (automatic outside a TTY) |
| `--registry <url>` | override the default npm registry |

Custom registries are respected automatically, from lowest to highest
precedence: the global `~/.bunfig.toml`, the user-level `~/.npmrc`, the
project `.npmrc` (`registry=`, `@scope:registry=`, `//host/:_authToken=`) and
the project `bunfig.toml` (`[install] registry`, `[install.scopes]`) in the
workspace root. Scoped registries apply to matching `@scope` packages; bearer
tokens are sent when configured.

Only the root `package.json` is modified; formatting (indentation, trailing
newline, key order) is preserved. Run `bun install` afterwards to update the
lockfile.

### `bmw cache [clean]`

Shows the cache location, entry count and size. `bmw cache clean` removes all
cached run results — the next `bmw run` rebuilds everything from scratch.
Respects `BMW_CACHE_DIR`.

### `bmw graph [--all]`

Prints the workspace dependency tree from the cwd package, or every tree in the
workspace with `--all`. Cycles and already-shown packages are marked.

### `bmw why <package>`

Shows the reverse dependency chains leading to `<package>` — who depends on it
and through what.

```sh
bmw why @acme/core
# Packages depending on "@acme/core":
#   @acme/app → @acme/utils → @acme/core
#   @acme/web → @acme/core
```

## Workspace linking rules

A dependency on another workspace package links (joins the graph) when its
specifier is `workspace:*` / `workspace:^` / `workspace:~` / `workspace:<range>`
or a plain semver range satisfied by the local version. `catalog:` references
and unsatisfied ranges are treated as external (registry) dependencies.
A `workspace:` specifier that doesn't match the local version is a
configuration error and aborts with a clear message.

## Development

```sh
git clone <repo> && cd bun-manage-workspace
bun install
bun test            # unit + integration tests (fixture monorepo)
bun x tsc --noEmit  # typecheck
bun run src/cli.ts --help
```

## Publishing

Publishing is handled by GitHub Actions via npm 

## License

MIT
