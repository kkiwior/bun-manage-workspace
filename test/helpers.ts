import { join } from "node:path";

export const CLI = join(import.meta.dir, "..", "src", "cli.ts");
export const MONOREPO = join(import.meta.dir, "fixtures", "monorepo");
export const pkgDir = (name: string): string => join(MONOREPO, "packages", name);

export async function bmw(
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "run", CLI, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}
