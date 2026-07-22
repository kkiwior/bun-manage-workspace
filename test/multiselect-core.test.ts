import { describe, test, expect } from "bun:test";
import { createState, reduce, selectedItems } from "../src/tui/multiselect-core.ts";

describe("multiselect-core", () => {
  test("an empty item set throws", () => {
    expect(() => createState([])).toThrow();
  });

  test("nothing checked by default, cursor at the start", () => {
    const s = createState(["a", "b", "c"]);
    expect(s.cursor).toBe(0);
    expect(s.checked).toEqual([false, false, false]);
    expect(selectedItems(s)).toEqual([]);
  });

  test("initiallyChecked=true checks everything", () => {
    const s = createState(["a", "b"], true);
    expect(s.checked).toEqual([true, true]);
  });

  test("cursor wraps at the ends", () => {
    let s = createState(["a", "b", "c"]);
    s = reduce(s, "up");
    expect(s.cursor).toBe(2);
    s = reduce(s, "down");
    expect(s.cursor).toBe(0);
    s = reduce(reduce(s, "down"), "down");
    expect(s.cursor).toBe(2);
  });

  test("toggle flips only the item under the cursor", () => {
    let s = createState(["a", "b", "c"]);
    s = reduce(s, "down");
    s = reduce(s, "toggle");
    expect(s.checked).toEqual([false, true, false]);
    expect(selectedItems(s)).toEqual(["b"]);
  });

  test("toggleAll checks all when not all checked, otherwise unchecks", () => {
    let s = createState(["a", "b"]);
    s = reduce(s, "toggleAll");
    expect(s.checked).toEqual([true, true]);
    s = reduce(s, "toggleAll");
    expect(s.checked).toEqual([false, false]);
    s = reduce(s, "toggle");
    s = reduce(s, "toggleAll");
    expect(s.checked).toEqual([true, true]);
  });

  test("reduce does not mutate the previous state", () => {
    const s1 = createState(["a", "b"]);
    const s2 = reduce(s1, "toggle");
    expect(s1.checked).toEqual([false, false]);
    expect(s2.checked).toEqual([true, false]);
  });
});
