export const DEFAULT_CATALOG = "";

export interface CatalogEntry {
  catalog: string;
  name: string;
  spec: string;
}

export interface CatalogUpdate {
  catalog: string;
  name: string;
  newSpec: string;
}

type Manifest = Record<string, unknown>;

export function readCatalogs(rootManifest: Manifest): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const catalog = rootManifest.catalog;
  if (catalog && typeof catalog === "object") {
    for (const [name, spec] of Object.entries(catalog as Record<string, unknown>)) {
      if (typeof spec === "string") entries.push({ catalog: DEFAULT_CATALOG, name, spec });
    }
  }
  const catalogs = rootManifest.catalogs;
  if (catalogs && typeof catalogs === "object") {
    for (const [catalogName, group] of Object.entries(catalogs as Record<string, unknown>)) {
      if (!group || typeof group !== "object") continue;
      for (const [name, spec] of Object.entries(group as Record<string, unknown>)) {
        if (typeof spec === "string") entries.push({ catalog: catalogName, name, spec });
      }
    }
  }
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
    if (u.catalog === DEFAULT_CATALOG) {
      const catalog = manifest.catalog as Record<string, string> | undefined;
      if (!catalog || !(u.name in catalog)) {
        throw new Error(`No entry "${u.name}" in catalog`);
      }
      catalog[u.name] = u.newSpec;
    } else {
      const catalogs = manifest.catalogs as Record<string, Record<string, string>> | undefined;
      const group = catalogs?.[u.catalog];
      if (!group || !(u.name in group)) {
        throw new Error(`No entry "${u.name}" in catalogs.${u.catalog}`);
      }
      group[u.name] = u.newSpec;
    }
  }

  const indent = detectIndent(text);
  let out = JSON.stringify(manifest, null, indent);
  if (text.endsWith("\n")) out += "\n";
  await Bun.write(rootManifestPath, out);
}
