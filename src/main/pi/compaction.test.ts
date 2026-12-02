import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSync, lockSync } from "proper-lockfile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAutoCompact, effectiveAutoCompactAt, parseAutoCompactSetting, readPiSettings, writePiAutoCompact } from "./compaction";

const large = { provider: "fake", id: "large", contextWindow: 1_000_000 };
const medium = { provider: "fake", id: "medium", contextWindow: 100_000 };
const auto = { kind: "auto" } as const;
const window = { kind: "window", tokens: 200_000 } as const;
const percent = { kind: "percent", percent: 50 } as const;

describe("parseAutoCompactSetting", () => {
  it.each([auto, window, percent, { kind: "window", tokens: 100_000 }, { kind: "window", tokens: 1_000_000 },
    { kind: "percent", percent: 10 }, { kind: "percent", percent: 100 }])("accepts %j", (value) => {
    expect(parseAutoCompactSetting(value)).toEqual(value);
  });

  it.each([null, [[]], "auto", { kind: "other" }, { kind: "auto", percent: 0 }, { kind: "window" },
    { kind: "window", tokens: 99_999 }, { kind: "window", tokens: 1_000_001 }, { kind: "window", tokens: "200000" },
    { kind: "percent", percent: 9 }, { kind: "percent", percent: 101 }, { kind: "percent", percent: 30.5 },
    { kind: "percent", percent: NaN }])("rejects %j", (value) => {
    expect(() => parseAutoCompactSetting(value)).toThrow(/Invalid auto-compact setting/);
  });
});

describe("applyAutoCompact", () => {
  it("subtracts the base reserve from a window cap and leaves smaller windows alone", () => {
    expect(applyAutoCompact({}, [large, medium], window, {})).toEqual({
      settings: { compaction: { modelOverrides: { "fake/large": { reserveTokens: 816_384 } } } },
      owned: { "fake/large": 816_384 }, changed: true,
    });
    const withBase = { compaction: { reserveTokens: 25_000 } };
    expect(applyAutoCompact(withBase, [large], window, {}).owned).toEqual({ "fake/large": 825_000 });
  });

  it("rounds percent targets down and never increases pi's own threshold", () => {
    const odd = { ...large, contextWindow: 1_000_003 };
    const result = applyAutoCompact({}, [odd], { kind: "percent", percent: 67 }, {});
    expect(effectiveAutoCompactAt(result.settings, odd)).toBe(670_002);
    expect(applyAutoCompact({}, [large], { kind: "percent", percent: 100 }, {})).toEqual({
      settings: {}, owned: {}, changed: false,
    });
  });

  it("enforces the minimum threshold and skips models whose own threshold is already lower", () => {
    const small = { ...large, id: "small", contextWindow: 64_000 };
    const unknown = { ...large, id: "unknown", contextWindow: 0 };
    const result = applyAutoCompact({}, [medium, small, unknown], { kind: "percent", percent: 10 }, {});
    expect(result.owned).toEqual({ "fake/medium": 50_000 });
    expect(effectiveAutoCompactAt(result.settings, medium)).toBe(50_000);
  });

  it("replaces only values Radian owns and preserves other settings and override fields", () => {
    const original = {
      theme: "dark", defaultModel: "large",
      compaction: { enabled: false, keepRecentTokens: 20_000, modelOverrides: {
        "fake/large": { reserveTokens: 400_000, keepRecentTokens: 15_000 },
        "fake/medium": { reserveTokens: 7_000 },
        "fake/older": { reserveTokens: 10_000 },
        "fake/custom": { keepRecentTokens: 2_000 },
      } },
    };
    const snapshot = structuredClone(original);
    const result = applyAutoCompact(original, [large, medium], percent,
      { "fake/large": 400_000, "fake/medium": 9_000, "fake/older": 10_000 });
    expect(result).toEqual({
      settings: { ...original, compaction: { ...original.compaction, modelOverrides: {
        "fake/large": { reserveTokens: 500_000, keepRecentTokens: 15_000 },
        "fake/medium": { reserveTokens: 7_000 },
        "fake/custom": { keepRecentTokens: 2_000 },
      } } },
      owned: { "fake/large": 500_000 }, changed: true,
    });
    expect(original).toEqual(snapshot);
  });

  it("preserves a user-owned zero reserve and adds a reserve to keepRecentTokens-only overrides", () => {
    const settings = { compaction: { modelOverrides: {
      "fake/large": { reserveTokens: 0 }, "fake/medium": { keepRecentTokens: 9_000 },
    } } };
    expect(applyAutoCompact(settings, [large, medium], percent, {})).toEqual({
      settings: { compaction: { modelOverrides: {
        "fake/large": { reserveTokens: 0 }, "fake/medium": { keepRecentTokens: 9_000, reserveTokens: 50_000 },
      } } },
      owned: { "fake/medium": 50_000 }, changed: true,
    });
  });

  it("removes owned reserves on auto and prunes only the emptied objects", () => {
    const result = applyAutoCompact({}, [large, medium], window, {});
    expect(applyAutoCompact(result.settings, [], auto, result.owned)).toEqual({ settings: {}, owned: {}, changed: true });
    const settings = { compaction: { enabled: false, modelOverrides: {
      "fake/large": { reserveTokens: 100_000, keepRecentTokens: 1_000 }, "fake/medium": { reserveTokens: 25_000 },
    } } };
    expect(applyAutoCompact(settings, [], auto, { "fake/large": 100_000, "fake/medium": 10_000 })).toEqual({
      settings: { compaction: { enabled: false, modelOverrides: {
        "fake/large": { keepRecentTokens: 1_000 }, "fake/medium": { reserveTokens: 25_000 },
      } } },
      owned: {}, changed: true,
    });
  });

  it("reports no change when the same setting reproduces the same overrides", () => {
    const result = applyAutoCompact({}, [large, medium], percent, {});
    expect(applyAutoCompact(result.settings, [large, medium], percent, result.owned))
      .toEqual({ ...result, changed: false });
  });

  it.each([null, [[]], { compaction: [] }, { compaction: new Date() }, { compaction: { modelOverrides: null } },
    { compaction: { modelOverrides: { "fake/large": null } } }, { compaction: { reserveTokens: null } },
    { compaction: { keepRecentTokens: -1 } }, { compaction: { reserveTokens: Number.MAX_SAFE_INTEGER + 1 } },
    { compaction: { modelOverrides: { "fake/large": { reserveTokens: 1.5 } } } },
    { compaction: { modelOverrides: { "fake/large": { keepRecentTokens: "1000" } } } }])("rejects invalid pi settings %j", (settings) => {
    expect(() => applyAutoCompact(settings, [large], percent, {})).toThrow(/Fix pi's settings\.json/);
    expect(() => effectiveAutoCompactAt(settings, large)).toThrow(/Fix pi's settings\.json/);
  });
});

it("reports the effective model override, global reserve, or pi default when enabled", () => {
  expect(effectiveAutoCompactAt({}, large)).toBe(983_616);
  expect(effectiveAutoCompactAt({ compaction: { reserveTokens: 40_000 } }, large)).toBe(960_000);
  expect(effectiveAutoCompactAt({ compaction: {
    reserveTokens: 40_000, modelOverrides: { "fake/large": { reserveTokens: 200_000 } },
  } }, large)).toBe(800_000);
  expect(effectiveAutoCompactAt({ compaction: { enabled: false } }, large)).toBeUndefined();
});

describe("pi settings file", () => {
  let directory: string;
  let file: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "radian-pi-settings-"));
    file = join(directory, "settings.json");
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("writes a missing file under pi's lock and preserves exact bytes when reapplied", () => {
    expect(readPiSettings(file)).toEqual({});
    const saveOwned = vi.fn(() => expect(checkSync(file, { realpath: false })).toBe(true));
    expect(writePiAutoCompact(file, [large], percent, {}, saveOwned)).toBe(true);
    const owned = { "fake/large": 500_000 };
    const settings = { compaction: { modelOverrides: { "fake/large": { reserveTokens: 500_000 } } } };
    expect(saveOwned).toHaveBeenCalledWith(owned);
    expect(readFileSync(file, "utf8")).toBe(JSON.stringify(settings, null, 2));
    const reformatted = JSON.stringify(settings) + "\n";
    writeFileSync(file, reformatted);
    expect(writePiAutoCompact(file, [large], percent, owned, saveOwned)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(reformatted);
  });

  it("does not change a file held by pi or overwrite malformed JSON", () => {
    const text = "{broken";
    writeFileSync(file, text);
    const saveOwned = vi.fn();
    const release = lockSync(file, { realpath: false });
    try {
      expect(() => writePiAutoCompact(file, [large], percent, {}, saveOwned)).toThrow(/already being held/);
    } finally {
      release();
    }
    expect(() => readPiSettings(file)).toThrow(/valid JSON/);
    expect(() => writePiAutoCompact(file, [large], percent, {}, saveOwned)).toThrow(/valid JSON/);
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(saveOwned).not.toHaveBeenCalled();
    expect(checkSync(file, { realpath: false })).toBe(false);
  });

  it("restores pi's original bytes if saving ownership fails", () => {
    const before = '{"theme":"dark"}\n';
    writeFileSync(file, before);
    expect(() => writePiAutoCompact(file, [large], percent, {}, () => {
      expect(readFileSync(file, "utf8")).toContain("500000");
      throw new Error("Radian settings could not be written");
    })).toThrow("Radian settings could not be written");
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});
