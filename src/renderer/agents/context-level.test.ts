import { describe, expect, it } from "vitest";
import { autoCompactLabel, contextLevel, parseAutoCompactInput } from "./context-level";

describe("contextLevel", () => {
  it("stays quiet until 20k before the threshold, then counts down like Claude Code", () => {
    // 200k window, pi's default reserve: compacts at 183,616.
    expect(contextLevel(150_000, 200_000, 183_616)).toEqual({ level: "ok" });
    expect(contextLevel(163_616, 200_000, 183_616)).toEqual({ level: "warn", percentLeft: 11 });
    expect(contextLevel(190_000, 200_000, 183_616)).toEqual({ level: "warn", percentLeft: 0 });
  });

  it("uses a proportional buffer for small windows", () => {
    expect(contextLevel(10_000, 32_768, 16_384)).toEqual({ level: "ok" });
    expect(contextLevel(14_000, 32_768, 16_384).level).toBe("warn");
  });

  it("warns against the full window when automatic compaction is off", () => {
    expect(contextLevel(185_000, 200_000, undefined)).toEqual({ level: "low", percentLeft: 8 });
  });

  it("says nothing while usage is unknown after a compaction", () => {
    expect(contextLevel(null, 200_000, 183_616)).toEqual({ level: "ok" });
  });
});

describe("parseAutoCompactInput", () => {
  it("reads windows and shares", () => {
    expect(parseAutoCompactInput("300k")).toEqual({ kind: "window", tokens: 300_000 });
    expect(parseAutoCompactInput(" 1.5M ")).toEqual({ kind: "window", tokens: 1_500_000 });
    expect(parseAutoCompactInput("250,000")).toEqual({ kind: "window", tokens: 250_000 });
    expect(parseAutoCompactInput("60%")).toEqual({ kind: "percent", percent: 60 });
    expect(parseAutoCompactInput("soon")).toBeUndefined();
  });

  it("labels each kind", () => {
    expect(autoCompactLabel({ kind: "auto" })).toBe("pi default");
    expect(autoCompactLabel({ kind: "window", tokens: 200_000 })).toBe("200k window");
    expect(autoCompactLabel({ kind: "percent", percent: 70 })).toBe("70% of window");
  });
});
