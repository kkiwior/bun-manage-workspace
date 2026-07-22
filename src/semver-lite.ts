export interface Semver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parse(version: string): Semver | null {
  const m = VERSION_RE.exec(version.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? null,
  };
}

export function format(v: Semver): string {
  return `${v.major}.${v.minor}.${v.patch}${v.prerelease ? `-${v.prerelease}` : ""}`;
}

function compareIdentifiers(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compare(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === null && b.prerelease === null) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  const aParts = a.prerelease.split(".");
  const bParts = b.prerelease.split(".");
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const x = aParts[i];
    const y = bParts[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const c = compareIdentifiers(x, y);
    if (c !== 0) return c;
  }
  return 0;
}

export type BumpKind = "major" | "minor" | "patch" | "prerelease" | "none";

export function classifyBump(from: Semver, to: Semver): BumpKind {
  if (compare(from, to) === 0) return "none";
  if (to.major !== from.major) return "major";
  if (to.minor !== from.minor) return "minor";
  if (to.patch !== from.patch) return "patch";
  return "prerelease";
}

export interface Range {
  operator: "caret" | "tilde" | "exact" | "any";
  version: Semver | null;
}

export function parseRange(spec: string): Range | null {
  const s = spec.trim();
  if (s === "*" || s === "" || s.toLowerCase() === "latest") return { operator: "any", version: null };
  if (s.startsWith("^")) {
    const v = parse(s.slice(1));
    return v ? { operator: "caret", version: v } : null;
  }
  if (s.startsWith("~")) {
    const v = parse(s.slice(1));
    return v ? { operator: "tilde", version: v } : null;
  }
  const v = parse(s);
  return v ? { operator: "exact", version: v } : null;
}

export function satisfies(version: Semver, range: Range): boolean {
  if (range.operator === "any") return true;
  const base = range.version!;
  if (compare(version, base) < 0) return false;
  switch (range.operator) {
    case "exact":
      return compare(version, base) === 0;
    case "tilde":
      return version.major === base.major && version.minor === base.minor;
    case "caret":
      if (base.major > 0) return version.major === base.major;
      if (base.minor > 0) return version.major === 0 && version.minor === base.minor;
      return version.major === 0 && version.minor === 0 && version.patch === base.patch;
  }
}
