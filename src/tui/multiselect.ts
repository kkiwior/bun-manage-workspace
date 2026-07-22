import {
  createState,
  reduce,
  selectedItems,
  type MultiselectState,
} from "./multiselect-core.ts";

export interface MultiselectItem<T> {
  label: string;
  hint?: string;
  value: T;
}

const ESC = "\x1b[";
const HIDE_CURSOR = `${ESC}?25l`;
const SHOW_CURSOR = `${ESC}?25h`;
const CLEAR_LINE = `${ESC}2K`;

const CYAN = `${ESC}36m`;
const DIM = `${ESC}2m`;
const RESET = `${ESC}0m`;

function render<T>(message: string, state: MultiselectState<MultiselectItem<T>>): string {
  const lines = state.items.map((item, i) => {
    const pointer = i === state.cursor ? `${CYAN}❯${RESET}` : " ";
    const box = state.checked[i] ? `${CYAN}[x]${RESET}` : "[ ]";
    const hint = item.hint ? ` ${DIM}${item.hint}${RESET}` : "";
    return `${pointer} ${box} ${item.label}${hint}`;
  });
  const footer = `${DIM}↑/↓ move · space select · a all · enter confirm · esc cancel${RESET}`;
  return [`${CYAN}?${RESET} ${message}`, ...lines, footer].join("\n");
}

export async function multiselect<T>(
  message: string,
  items: MultiselectItem<T>[],
  opts: { initiallyChecked?: boolean } = {},
): Promise<T[] | null> {
  if (!process.stdin.isTTY) {
    throw new Error("Interactive mode requires a TTY (use --all in CI)");
  }

  const stdin = process.stdin;
  const stdout = process.stdout;
  let state = createState(items, opts.initiallyChecked ?? false);
  const lineCount = items.length + 2;

  const paint = (first: boolean): void => {
    if (!first) stdout.write(`\r${ESC}${lineCount - 1}A`);
    const lines = render(message, state).split("\n");
    for (const [i, line] of lines.entries()) {
      stdout.write(`${CLEAR_LINE}\r${line}`);
      if (i < lines.length - 1) stdout.write("\n");
    }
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
    const onData = (data: Buffer): void => {
      const key = data.toString("utf8");
      if (key === "\x03" || key === "\x1b") return finish(null);
      if (key === "\r" || key === "\n") return finish(selectedItems(state).map((i) => i.value));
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
