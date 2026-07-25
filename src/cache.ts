import { join } from "node:path";
import { mkdir, stat } from "node:fs/promises";

export async function pooled<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const IGNORE_DIRS_ANYWHERE = new Set(["node_modules", ".git", ".turbo", ".bmw-cache"]);
const IGNORE_OUTPUT_DIRS_ROOT = new Set(["dist", "build", "out", ".next", "coverage"]);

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

const IO_CONCURRENCY = 32;

async function listPackageFiles(pkgDir: string, ignorePatterns: string[]): Promise<string[]> {
  const ignores = ignorePatterns.map((p) => new Bun.Glob(p));
  const files: string[] = [];
  for await (const f of new Bun.Glob("**/*").scan({ cwd: pkgDir, dot: true })) {
    const norm = f.replaceAll("\\", "/");
    if (isIgnoredPath(norm)) continue;
    if (ignores.some((g) => g.match(norm))) continue;
    files.push(norm);
  }
  files.sort();
  return files;
}

export async function hashPackageInputs(
  pkgDir: string,
  ignorePatterns: string[] = [],
): Promise<string> {
  const files = await listPackageFiles(pkgDir, ignorePatterns);
  const contents = await pooled(files, IO_CONCURRENCY, async (f) => {
    try {
      return await Bun.file(join(pkgDir, f)).arrayBuffer();
    } catch {
      return null;
    }
  });

  const hasher = new Bun.CryptoHasher("sha256");
  for (let i = 0; i < files.length; i++) {
    hasher.update(files[i]!);
    hasher.update("\0");
    hasher.update(contents[i] ?? "!");
    hasher.update("\0");
  }
  return hasher.digest("hex");
}

export async function statPackageInputs(
  pkgDir: string,
  ignorePatterns: string[] = [],
): Promise<string> {
  const files = await listPackageFiles(pkgDir, ignorePatterns);
  const stats = await pooled(files, IO_CONCURRENCY, async (f) => {
    try {
      const st = await stat(join(pkgDir, f));
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return "!";
    }
  });

  const hasher = new Bun.CryptoHasher("sha256");
  for (let i = 0; i < files.length; i++) {
    hasher.update(files[i]!);
    hasher.update("\0");
    hasher.update(stats[i]!);
    hasher.update("\0");
  }
  return hasher.digest("hex");
}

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
    try {
      const data = (await Bun.file(this.pathFor(name, script)).json()) as { key?: unknown };
      return typeof data.key === "string" ? data.key : null;
    } catch {
      return null;
    }
  }

  async set(name: string, script: string, key: string): Promise<void> {
    const path = this.pathFor(name, script);
    await mkdir(join(this.dir, encodeURIComponent(name)), { recursive: true });
    await Bun.write(path, JSON.stringify({ key }) + "\n");
  }
}
