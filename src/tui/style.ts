const enabled = process.stdout.isTTY === true;

const wrap =
  (code: string) =>
  (s: string): string =>
    enabled ? `\x1b[${code}m${s}\x1b[0m` : s;

export const bold = wrap("1");
export const dim = wrap("2");
export const red = wrap("31");
export const green = wrap("32");
export const yellow = wrap("33");
export const cyan = wrap("36");
export const magenta = wrap("35");
export const gray = wrap("90");

export const accent = (s: string): string => cyan(bold(s));
export const heading = (s: string): string => bold(yellow(s));

export const sym = {
  ok: enabled ? "✔" : "[ok]",
  fail: enabled ? "✖" : "[fail]",
  run: "▸",
  skip: "·",
  warn: "!",
  arrow: "→",
};

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
