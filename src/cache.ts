import { join } from "node:path";

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  ".bmw-cache",
  "coverage",
]);

export const CACHE_IGNORE_DIRS: ReadonlySet<string> = IGNORE_DIRS;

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
    if (norm.split("/").some((seg) => IGNORE_DIRS.has(seg))) continue;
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
