export const DEFAULT_CATALOG = "";

export type CatalogContainer = "top" | "workspaces";

export interface CatalogEntry {
  container: CatalogContainer;
  catalog: string;
  name: string;
  spec: string;
}

export interface CatalogUpdate {
  container: CatalogContainer;
  catalog: string;
  name: string;
  newSpec: string;
}

type Manifest = Record<string, unknown>;

function readGroup(
  target: unknown,
  catalogName: string,
  container: CatalogContainer,
  entries: CatalogEntry[],
  seen: Set<string>,
): void {
  if (!target || typeof target !== "object") return;
  for (const [name, spec] of Object.entries(target as Record<string, unknown>)) {
    if (typeof spec !== "string") continue;
    const key = `${catalogName}${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ container, catalog: catalogName, name, spec });
  }
}

function readContainer(
  container: CatalogContainer,
  source: unknown,
  entries: CatalogEntry[],
  seen: Set<string>,
): void {
  if (!source || typeof source !== "object") return;
  const manifest = source as Manifest;
  readGroup(manifest.catalog, DEFAULT_CATALOG, container, entries, seen);
  const catalogs = manifest.catalogs;
  if (!catalogs || typeof catalogs !== "object") return;
  for (const [rawName, group] of Object.entries(catalogs as Record<string, unknown>)) {
    const catalogName = rawName.trim() === "" ? DEFAULT_CATALOG : rawName;
    readGroup(group, catalogName, container, entries, seen);
  }
}

export function readCatalogs(rootManifest: Manifest): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  readContainer("top", rootManifest, entries, seen);
  readContainer("workspaces", rootManifest.workspaces, entries, seen);
  return entries;
}

export function detectIndent(text: string): string {
  const m = /^([ \t]+)\S/m.exec(text);
  return m?.[1] ?? "  ";
}

export async function applyUpdates(
  rootManifestPath: string,
  updates: CatalogUpdate[],
): Promise<void> {
  const file = Bun.file(rootManifestPath);
  const text = await file.text();
  const manifest = JSON.parse(text) as Manifest;

  for (const u of updates) {
    const where = u.container === "workspaces" ? "workspaces." : "";
    const container =
      u.container === "workspaces" ? (manifest.workspaces as Manifest | undefined) : manifest;
    if (!container) {
      throw new Error(`No "workspaces" object in the root package.json`);
    }
    if (u.catalog === DEFAULT_CATALOG) {
      const catalog = container.catalog as Record<string, string> | undefined;
      if (!catalog || !(u.name in catalog)) {
        throw new Error(`No entry "${u.name}" in ${where}catalog`);
      }
      catalog[u.name] = u.newSpec;
    } else {
      const catalogs = container.catalogs as Record<string, Record<string, string>> | undefined;
      const group = catalogs?.[u.catalog];
      if (!group || !(u.name in group)) {
        throw new Error(`No entry "${u.name}" in ${where}catalogs.${u.catalog}`);
      }
      group[u.name] = u.newSpec;
    }
  }

  const indent = detectIndent(text);
  let out = JSON.stringify(manifest, null, indent);
  if (text.endsWith("\n")) out += "\n";
  await Bun.write(rootManifestPath, out);
}
