import { join } from "node:path";

// Ignored at any depth — these are never build inputs.
const IGNORE_DIRS_ANYWHERE = new Set(["node_modules", ".git", ".turbo", ".bmw-cache"]);

// Ignored only at the package root — typical build outputs. A source
// directory named e.g. "build" deeper in the tree (src/build/…) IS hashed.
const IGNORE_OUTPUT_DIRS_ROOT = new Set(["dist", "build", "out", ".next", "coverage"]);

/** Tells whether a package-relative path (forward slashes) is a cache input. */
export function isIgnoredPath(rel: string): boolean {
  const segs = rel.split("/");
  if (segs.some((seg) => IGNORE_DIRS_ANYWHERE.has(seg))) return true;
  return segs.length > 1 && IGNORE_OUTPUT_DIRS_ROOT.has(segs[0]!);
}

export async function loadIgnorePatterns(rootDir: string, pkgDir: string): Promise<string[]> {
  const patterns: string[] = [];
  for (const dir of [rootDir, pkgDir]) {
    const file = Bun.file(join(dir, ".bmwignore"));
    if (!(await file.exists())) continue;
    for (const line of (await file.text()).split("\n")) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("#")) patterns.push(trimmed);
    }
  }
  return patterns;
}

export async function hashPackageInputs(
  pkgDir: string,
  ignorePatterns: string[] = [],
): Promise<string> {
  const ignores = ignorePatterns.map((p) => new Bun.Glob(p));
  const files: string[] = [];
  for await (const f of new Bun.Glob("**/*").scan({ cwd: pkgDir, dot: true })) {
    const norm = f.replaceAll("\\", "/");
    if (isIgnoredPath(norm)) continue;
    if (ignores.some((g) => g.match(norm))) continue;
    files.push(norm);
  }
  files.sort();

  const hasher = new Bun.CryptoHasher("sha256");
  for (const f of files) {
    hasher.update(f);
    hasher.update("\0");
    hasher.update(await Bun.file(join(pkgDir, f)).arrayBuffer());
    hasher.update("\0");
  }
  return hasher.digest("hex");
}

/**
 * Hashes workspace-root files that affect every package's build: the root
 * manifest (catalog versions) and the lockfile (resolved dependency
 * versions). Without this, `bun install` after a dependency bump would leave
 * stale "unchanged" cache entries.
 */
export async function hashRootInputs(rootDir: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const f of ["package.json", "bun.lock", "bun.lockb", "bunfig.toml"]) {
    const file = Bun.file(join(rootDir, f));
    if (!(await file.exists())) continue;
    hasher.update(f);
    hasher.update("\0");
    hasher.update(await file.arrayBuffer());
    hasher.update("\0");
  }
  return hasher.digest("hex");
}

export function cacheKey(parts: string[]): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(parts.join("\0"));
  return hasher.digest("hex");
}

export class RunCache {
  constructor(private dir: string) {}

  private pathFor(name: string, script: string): string {
    return join(this.dir, encodeURIComponent(name), `${encodeURIComponent(script)}.json`);
  }

  async get(name: string, script: string): Promise<string | null> {
    const file = Bun.file(this.pathFor(name, script));
    if (!(await file.exists())) return null;
    try {
      const data = (await file.json()) as { key?: unknown };
      return typeof data.key === "string" ? data.key : null;
    } catch {
      return null;
    }
  }

  async set(name: string, script: string, key: string): Promise<void> {
    const path = this.pathFor(name, script);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(this.dir, encodeURIComponent(name)), { recursive: true });
    await Bun.write(path, JSON.stringify({ key }) + "\n");
  }
}
