import { join } from "node:path";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { loadWorkspace } from "../workspace.ts";
import { accent, bold, dim, gray, green, sym, yellow } from "../tui/style.ts";

export function cacheRoot(rootDir: string): string {
  return process.env.BMW_CACHE_DIR ?? join(rootDir, "node_modules", ".cache", "bmw");
}

interface CacheStats {
  entries: number;
  bytes: number;
}

async function stats(dir: string): Promise<CacheStats> {
  let entries = 0;
  let bytes = 0;
  for await (const path of new Bun.Glob("**/*.json").scan({ cwd: dir, absolute: true })) {
    entries++;
    bytes += Bun.file(path).size;
  }
  return { entries, bytes };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export async function cacheCommand(cwd: string, subcommand: string | undefined): Promise<number> {
  const ws = await loadWorkspace(cwd);
  const root = cacheRoot(ws.rootDir);

  if (subcommand === undefined || subcommand === "status") {
    if (!existsSync(root)) {
      console.log(`${dim("Cache:")} ${accent(root)} ${dim("(empty)")}`);
      return 0;
    }
    const { entries, bytes } = await stats(root);
    console.log(`${bold("Cache:")} ${accent(root)}`);
    console.log(`  ${entries} ${entries === 1 ? "entry" : "entries"}, ${formatBytes(bytes)}`);
    console.log(dim(`Clear with: bmw cache clean`));
    return 0;
  }

  if (subcommand === "clean") {
    if (!existsSync(root)) {
      console.log(`${green(sym.ok)} Cache is already empty ${dim(`(${root})`)}`);
      return 0;
    }
    const { entries, bytes } = await stats(root);
    await rm(root, { recursive: true, force: true });
    console.log(
      `${green(sym.ok)} Removed ${bold(String(entries))} ${entries === 1 ? "entry" : "entries"} (${formatBytes(bytes)}) from ${dim(root)}`,
    );
    return 0;
  }

  console.error(`${yellow(sym.warn)} bmw: unknown cache subcommand "${subcommand}" — use: bmw cache [clean]`);
  return 1;
}
