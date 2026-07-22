import { describe, test, expect } from "bun:test";
import {
  parse,
  format,
  compare,
  classifyBump,
  parseRange,
  satisfies,
} from "../src/semver-lite.ts";

describe("parse", () => {
  test("parses a plain version", () => {
    expect(parse("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: null });
  });

  test("parses prerelease and ignores build metadata", () => {
    expect(parse("1.2.3-beta.1+build.5")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: "beta.1",
    });
  });

  test("rejects invalid versions", () => {
    expect(parse("1.2")).toBeNull();
    expect(parse("abc")).toBeNull();
    expect(parse("1.2.3.4")).toBeNull();
    expect(parse("v1.2.3")).toBeNull();
  });

  test("format is the inverse of parse", () => {
    expect(format(parse("2.0.1-rc.1")!)).toBe("2.0.1-rc.1");
  });
});

describe("compare", () => {
  test("compares major/minor/patch", () => {
    expect(compare(parse("1.0.0")!, parse("2.0.0")!)).toBeLessThan(0);
    expect(compare(parse("1.2.0")!, parse("1.10.0")!)).toBeLessThan(0);
    expect(compare(parse("1.2.3")!, parse("1.2.3")!)).toBe(0);
    expect(compare(parse("1.2.4")!, parse("1.2.3")!)).toBeGreaterThan(0);
  });

  test("release > prerelease", () => {
    expect(compare(parse("1.0.0")!, parse("1.0.0-rc.1")!)).toBeGreaterThan(0);
    expect(compare(parse("1.0.0-alpha")!, parse("1.0.0-beta")!)).toBeLessThan(0);
    expect(compare(parse("1.0.0-alpha.1")!, parse("1.0.0-alpha.2")!)).toBeLessThan(0);
    expect(compare(parse("1.0.0-alpha.1")!, parse("1.0.0-alpha.1.1")!)).toBeLessThan(0);
    expect(compare(parse("1.0.0-1")!, parse("1.0.0-alpha")!)).toBeLessThan(0);
  });
});

describe("classifyBump", () => {
  test("classifies bump kinds", () => {
    expect(classifyBump(parse("1.2.3")!, parse("2.0.0")!)).toBe("major");
    expect(classifyBump(parse("1.2.3")!, parse("1.3.0")!)).toBe("minor");
    expect(classifyBump(parse("1.2.3")!, parse("1.2.4")!)).toBe("patch");
    expect(classifyBump(parse("1.2.3")!, parse("1.2.3")!)).toBe("none");
    expect(classifyBump(parse("1.2.3-alpha")!, parse("1.2.3-beta")!)).toBe("prerelease");
  });
});

describe("parseRange", () => {
  test("recognizes operators", () => {
    expect(parseRange("^1.2.3")!.operator).toBe("caret");
    expect(parseRange("~1.2.3")!.operator).toBe("tilde");
    expect(parseRange("1.2.3")!.operator).toBe("exact");
    expect(parseRange("*")!.operator).toBe("any");
    expect(parseRange("latest")!.operator).toBe("any");
  });

  test("rejects unsupported ranges", () => {
    expect(parseRange(">=1.2.3")).toBeNull();
    expect(parseRange("1.2.3 || 2.0.0")).toBeNull();
  });
});

describe("satisfies", () => {
  test("caret", () => {
    const r = parseRange("^1.2.3")!;
    expect(satisfies(parse("1.2.3")!, r)).toBe(true);
    expect(satisfies(parse("1.9.9")!, r)).toBe(true);
    expect(satisfies(parse("2.0.0")!, r)).toBe(false);
    expect(satisfies(parse("1.2.2")!, r)).toBe(false);
  });

  test("caret for 0.x", () => {
    const r = parseRange("^0.2.3")!;
    expect(satisfies(parse("0.2.9")!, r)).toBe(true);
    expect(satisfies(parse("0.3.0")!, r)).toBe(false);

    const r0 = parseRange("^0.0.3")!;
    expect(satisfies(parse("0.0.3")!, r0)).toBe(true);
    expect(satisfies(parse("0.0.4")!, r0)).toBe(false);
  });

  test("tilde", () => {
    const r = parseRange("~1.2.3")!;
    expect(satisfies(parse("1.2.9")!, r)).toBe(true);
    expect(satisfies(parse("1.3.0")!, r)).toBe(false);
  });

  test("exact and any", () => {
    const exact = parseRange("1.2.3")!;
    expect(satisfies(parse("1.2.3")!, exact)).toBe(true);
    expect(satisfies(parse("1.2.4")!, exact)).toBe(false);

    const any = parseRange("*")!;
    expect(satisfies(parse("99.0.0")!, any)).toBe(true);
  });
});
