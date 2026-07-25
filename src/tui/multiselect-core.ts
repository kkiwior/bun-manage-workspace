export interface MultiselectState<T> {
  items: T[];
  cursor: number;
  checked: boolean[];
}

export type MultiselectAction = "up" | "down" | "toggle" | "toggleAll";

export function createState<T>(items: T[], initiallyChecked = false): MultiselectState<T> {
  if (items.length === 0) throw new Error("Multiselect requires at least one item");
  return { items, cursor: 0, checked: items.map(() => initiallyChecked) };
}

export function reduce<T>(
  state: MultiselectState<T>,
  action: MultiselectAction,
): MultiselectState<T> {
  const n = state.items.length;
  switch (action) {
    case "up":
      return { ...state, cursor: (state.cursor - 1 + n) % n };
    case "down":
      return { ...state, cursor: (state.cursor + 1) % n };
    case "toggle": {
      const checked = [...state.checked];
      checked[state.cursor] = !checked[state.cursor];
      return { ...state, checked };
    }
    case "toggleAll": {
      const target = !state.checked.every(Boolean);
      return { ...state, checked: state.checked.map(() => target) };
    }
  }
}

export function selectedItems<T>(state: MultiselectState<T>): T[] {
  return state.items.filter((_, i) => state.checked[i]);
}

/**
 * Swaps the item list (e.g. after a filter change), preserving checked
 * entries by key and clamping the cursor.
 */
export function replaceItems<T>(
  state: MultiselectState<T>,
  items: T[],
  keyOf: (item: T) => string,
): MultiselectState<T> {
  if (items.length === 0) throw new Error("Multiselect requires at least one item");
  const selected = new Set(state.items.filter((_, i) => state.checked[i]).map(keyOf));
  return {
    items,
    cursor: Math.min(state.cursor, items.length - 1),
    checked: items.map((i) => selected.has(keyOf(i))),
  };
}
