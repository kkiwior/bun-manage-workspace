import {
  createState,
  reduce,
  replaceItems,
  selectedItems,
  type MultiselectState,
} from "./multiselect-core.ts";

export interface MultiselectItem<T> {
  label: string;
  hint?: string;
  value: T;
}

export interface MultiselectHandle<T> {
  /** Swap the item list, keeping checked entries matched by keyOf. */
  setItems(items: MultiselectItem<T>[], keyOf: (item: MultiselectItem<T>) => string): void;
}

export interface MultiselectOptions<T> {
  initiallyChecked?: boolean;
  footer?: string;
  /** Custom keys; return true when the key was handled. */
  onKey?: (key: string, handle: MultiselectHandle<T>) => boolean;
}

const ESC = "\x1b[";
const HIDE_CURSOR = `${ESC}?25l`;
const SHOW_CURSOR = `${ESC}?25h`;
const CLEAR_LINE = `${ESC}2K`;

const CYAN = `${ESC}36m`;
const DIM = `${ESC}2m`;
const RESET = `${ESC}0m`;

const DEFAULT_FOOTER = "↑/↓ move · space select · a all · enter confirm · esc cancel";

function render<T>(
  message: string,
  state: MultiselectState<MultiselectItem<T>>,
  footer: string,
): string {
  const lines = state.items.map((item, i) => {
    const pointer = i === state.cursor ? `${CYAN}❯${RESET}` : " ";
    const box = state.checked[i] ? `${CYAN}[x]${RESET}` : "[ ]";
    const hint = item.hint ? ` ${DIM}${item.hint}${RESET}` : "";
    return `${pointer} ${box} ${item.label}${hint}`;
  });
  return [`${CYAN}?${RESET} ${message}`, ...lines, `${DIM}${footer}${RESET}`].join("\n");
}

export async function multiselect<T>(
  message: string | (() => string),
  items: MultiselectItem<T>[],
  opts: MultiselectOptions<T> = {},
): Promise<T[] | null> {
  if (!process.stdin.isTTY) {
    throw new Error("Interactive mode requires a TTY (use --all in CI)");
  }

  const stdin = process.stdin;
  const stdout = process.stdout;
  let state = createState(items, opts.initiallyChecked ?? false);
  let prevLines = 0;

  const paint = (first: boolean): void => {
    if (!first) stdout.write(`\r${ESC}${prevLines - 1}A`);
    const text = typeof message === "function" ? message() : message;
    const lines = render(text, state, opts.footer ?? DEFAULT_FOOTER).split("\n");
    for (const [i, line] of lines.entries()) {
      stdout.write(`${CLEAR_LINE}\r${line}`);
      if (i < lines.length - 1) stdout.write("\n");
    }
    // clear leftover lines when the new render is shorter than the previous one
    if (prevLines > lines.length) {
      for (let i = lines.length; i < prevLines; i++) stdout.write(`\n${CLEAR_LINE}\r`);
      stdout.write(`${ESC}${prevLines - lines.length}A`);
    }
    prevLines = lines.length;
  };

  return new Promise((resolve) => {
    const cleanup = (): void => {
      stdin.setRawMode(false);
      stdin.removeListener("data", onData);
      stdin.pause();
      stdout.write(SHOW_CURSOR);
    };
    const finish = (result: T[] | null): void => {
      paint(false);
      stdout.write("\n");
      cleanup();
      resolve(result);
    };
    const handle: MultiselectHandle<T> = {
      setItems: (next, keyOf) => {
        state = replaceItems(state, next, keyOf);
      },
    };
    const onData = (data: Buffer): void => {
      const key = data.toString("utf8");
      if (key === "\x03" || key === "\x1b") return finish(null);
      if (key === "\r" || key === "\n") return finish(selectedItems(state).map((i) => i.value));
      if (opts.onKey?.(key, handle)) {
        paint(false);
        return;
      }
      if (key === `${ESC}A` || key === "k") state = reduce(state, "up");
      else if (key === `${ESC}B` || key === "j") state = reduce(state, "down");
      else if (key === " ") state = reduce(state, "toggle");
      else if (key === "a") state = reduce(state, "toggleAll");
      else return;
      paint(false);
    };

    stdout.write(HIDE_CURSOR);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
    paint(true);
  });
}
