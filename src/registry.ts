import {
  parse,
  parseRange,
  compare,
  classifyBump,
  type BumpKind,
  type Semver,
} from "./semver-lite.ts";

export const REGISTRY_URL = "https://registry.npmjs.org";

export interface PackageMetadata {
  latest: string;
  versions: string[];
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export async function fetchMetadata(
  name: string,
  fetchImpl: FetchLike = fetch,
  registryUrl: string = REGISTRY_URL,
  token?: string,
): Promise<PackageMetadata | null> {
  const encoded = encodeURIComponent(name).replace("%40", "@");
  const headers: Record<string, string> = { Accept: "application/vnd.npm.install-v1+json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetchImpl(`${registryUrl}/${encoded}`, { headers });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Registry responded ${res.status} for "${name}"`);
  const data = (await res.json()) as {
    "dist-tags"?: Record<string, string>;
    versions?: Record<string, unknown>;
  };
  return {
    latest: data["dist-tags"]?.latest ?? "",
    versions: Object.keys(data.versions ?? {}),
  };
}

export interface BunInfoResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type BunInfoRunner = (args: string[], cwd: string) => Promise<BunInfoResult>;

const defaultBunInfoRunner: BunInfoRunner = async (args, cwd) => {
  const proc = Bun.spawn(["bun", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
};

/**
 * Fetches metadata via `bun info`, so registry resolution, auth and caching
 * are handled by bun itself (bunfig.toml / .npmrc) — works with custom
 * registries such as Verdaccio out of the box.
 */
export async function fetchMetadataBun(
  name: string,
  opts: { registry?: string; cwd?: string; runner?: BunInfoRunner } = {},
): Promise<PackageMetadata | null> {
  const args = ["info", name, "versions", "--json"];
  if (opts.registry) args.push(`--registry=${opts.registry}`);
  const res = await (opts.runner ?? defaultBunInfoRunner)(args, opts.cwd ?? process.cwd());
  if (res.code !== 0) {
    if (res.stderr.includes("404")) return null;
    throw new Error(res.stderr.trim().split("\n")[0] || `bun info exited with code ${res.code}`);
  }
  const data = JSON.parse(res.stdout) as unknown;
  const versions = Array.isArray(data) ? data.filter((v): v is string => typeof v === "string") : [];
  return { latest: "", versions };
}

export interface UpdateCandidate {
  container?: "top" | "workspaces";
  catalog: string;
  name: string;
  currentSpec: string;
  currentVersion: string;
  newVersion: string;
  newSpec: string;
  kind: BumpKind;
}

function withOperator(operator: string, version: string): string {
  if (operator === "caret") return `^${version}`;
  if (operator === "tilde") return `~${version}`;
  return version;
}

export type BumpLevel = "patch" | "minor" | "latest";

export function computeCandidate(
  catalog: string,
  name: string,
  currentSpec: string,
  meta: PackageMetadata,
  opts: { level: BumpLevel },
): UpdateCandidate | null {
  const range = parseRange(currentSpec);
  if (!range || range.operator === "any" || !range.version) return null;
  const current = range.version;

  const parsed: Semver[] = [];
  for (const v of meta.versions) {
    const p = parse(v);
    if (!p) continue;
    if (p.prerelease && !current.prerelease) continue;
    parsed.push(p);
  }
  if (parsed.length === 0) return null;

  const pool = parsed.filter((v) => {
    if (opts.level === "latest") return true;
    if (v.major !== current.major) return false;
    return opts.level === "minor" || v.minor === current.minor;
  });
  if (pool.length === 0) return null;

  let best = pool[0]!;
  for (const v of pool) {
    if (compare(v, best) > 0) best = v;
  }
  if (compare(best, current) <= 0) return null;

  const newVersion = `${best.major}.${best.minor}.${best.patch}${best.prerelease ? `-${best.prerelease}` : ""}`;
  return {
    catalog,
    name,
    currentSpec,
    currentVersion: `${current.major}.${current.minor}.${current.patch}${current.prerelease ? `-${current.prerelease}` : ""}`,
    newVersion,
    newSpec: withOperator(range.operator, newVersion),
    kind: classifyBump(current, best),
  };
}
