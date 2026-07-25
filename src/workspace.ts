import { join, resolve, dirname, relative, isAbsolute } from "node:path";
import { pooled } from "./cache.ts";

export interface WorkspacePackage {
  name: string;
  version: string;
  dir: string;
  private: boolean;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  scripts: Record<string, string>;
}

export interface Workspace {
  rootDir: string;
  rootManifestPath: string;
  rootManifest: Record<string, unknown>;
  rootPrivate: boolean;
  rootScripts: Record<string, string>;
  packages: Map<string, WorkspacePackage>;
}

interface RawManifest {
  name?: string;
  version?: string;
  private?: boolean;
  workspaces?: string[] | { packages?: string[] };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

function workspaceGlobs(manifest: RawManifest): string[] {
  const ws = manifest.workspaces;
  if (Array.isArray(ws)) return ws;
  if (ws && Array.isArray(ws.packages)) return ws.packages;
  return [];
}

async function readJson(path: string): Promise<RawManifest | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  try {
    return (await file.json()) as RawManifest;
  } catch {
    return null;
  }
}

export async function findRootDir(start: string): Promise<string | null> {
  let dir = resolve(start);
  for (;;) {
    const manifest = await readJson(join(dir, "package.json"));
    if (manifest && manifest.workspaces !== undefined && workspaceGlobs(manifest).length > 0) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function toPackage(dir: string, manifest: RawManifest): WorkspacePackage | null {
  if (!manifest.name) return null;
  return {
    name: manifest.name,
    version: manifest.version ?? "0.0.0",
    dir,
    private: manifest.private === true,
    dependencies: manifest.dependencies ?? {},
    devDependencies: manifest.devDependencies ?? {},
    peerDependencies: manifest.peerDependencies ?? {},
    scripts: manifest.scripts ?? {},
  };
}

export async function loadWorkspace(start: string): Promise<Workspace> {
  const rootDir = await findRootDir(start);
  if (!rootDir) {
    throw new Error(`No workspace root (package.json with "workspaces") found above: ${start}`);
  }
  const rootManifestPath = join(rootDir, "package.json");
  const rootManifest = (await readJson(rootManifestPath))!;
  const packages = new Map<string, WorkspacePackage>();

  const seen = new Set<string>();
  const manifestPaths: string[] = [];
  for (const pattern of workspaceGlobs(rootManifest)) {
    const glob = new Bun.Glob(join(pattern, "package.json").replaceAll("\\", "/"));
    for await (const match of glob.scan({ cwd: rootDir, absolute: true })) {
      if (match.replaceAll("\\", "/").split("/").includes("node_modules")) continue;
      if (seen.has(match)) continue;
      seen.add(match);
      manifestPaths.push(match);
    }
  }
  const manifests = await pooled(manifestPaths, 16, (path) => readJson(path));
  for (let i = 0; i < manifestPaths.length; i++) {
    const manifest = manifests[i];
    if (!manifest) continue;
    const pkg = toPackage(dirname(manifestPaths[i]!), manifest);
    if (pkg) packages.set(pkg.name, pkg);
  }

  return {
    rootDir,
    rootManifestPath,
    rootManifest: rootManifest as Record<string, unknown>,
    rootPrivate: rootManifest.private === true,
    rootScripts: rootManifest.scripts ?? {},
    packages,
  };
}

export function findPackageAt(ws: Workspace, cwd: string): WorkspacePackage | null {
  const target = resolve(cwd);
  let best: WorkspacePackage | null = null;
  for (const pkg of ws.packages.values()) {
    const dir = resolve(pkg.dir);
    const rel = relative(dir, target);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
      if (!best || dir.length > resolve(best.dir).length) best = pkg;
    }
  }
  return best;
}
