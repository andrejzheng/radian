import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPiSettings, type CompactionModel } from "./pi/compaction";
import { AutoCompactSettings, readRadianSettings } from "./settings";

const model = { provider: "fake", id: "first", contextWindow: 1_000_000 };
const nextModel = { ...model, id: "new" };
const percent = { kind: "percent", percent: 50 } as const;

describe("AutoCompactSettings", () => {
  let directory: string;
  let settingsFile: string;
  let piFile: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "radian-settings-"));
    settingsFile = join(directory, "radian", "settings.json");
    piFile = join(directory, "pi", "settings.json");
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function setup() {
    const models = vi.fn<() => Promise<readonly CompactionModel[]>>().mockResolvedValue([model]);
    const reloadSessions = vi.fn();
    const settings = new AutoCompactSettings({ settingsFile, piSettingsFile: async () => piFile, models, reloadSessions });
    return { models, reloadSessions, settings };
  }

  it("defaults when missing and saves ownership before scheduling a restart", async () => {
    const { settings, reloadSessions } = setup();
    expect(settings.get()).toEqual({ kind: "auto" });
    expect(readRadianSettings(settingsFile)).toEqual({ autoCompact: { kind: "auto" }, piReserveOverrides: {} });
    await expect(settings.apply()).resolves.toBeNull();
    expect(reloadSessions).not.toHaveBeenCalled();
    reloadSessions.mockImplementation(() => {
      expect(settings.get()).toEqual(percent);
      expect(readRadianSettings(settingsFile).piReserveOverrides).toEqual({ [piFile]: { "fake/first": 500_000 } });
      expect(readPiSettings(piFile)).toEqual({ compaction: { modelOverrides: { "fake/first": { reserveTokens: 500_000 } } } });
    });
    await expect(settings.apply(percent)).resolves.toBeNull();
    expect(reloadSessions).toHaveBeenCalledOnce();
  });

  it("reapplies the saved choice when new models appear and removes its overrides on auto", async () => {
    const { settings, models, reloadSessions } = setup();
    await settings.apply(percent);
    await settings.apply();
    expect(reloadSessions).toHaveBeenCalledOnce();
    models.mockResolvedValue([model, nextModel]);
    await settings.apply();
    expect(readRadianSettings(settingsFile).piReserveOverrides).toEqual({ [piFile]: { "fake/first": 500_000, "fake/new": 500_000 } });
    expect(reloadSessions).toHaveBeenCalledTimes(2);
    await settings.apply({ kind: "auto" });
    expect(readPiSettings(piFile)).toEqual({});
    expect(readRadianSettings(settingsFile)).toEqual({ autoCompact: { kind: "auto" }, piReserveOverrides: {} });
    expect(reloadSessions).toHaveBeenCalledTimes(3);
  });

  it("serializes catalog queries and applies only the newest choice, including a login refresh", async () => {
    const { settings, models, reloadSessions } = setup();
    let completeQuery!: (models: CompactionModel[]) => void;
    models.mockImplementationOnce(() => new Promise((resolve) => { completeQuery = resolve; }));
    models.mockResolvedValue([model, nextModel]);
    const earlier = settings.apply(percent);
    await vi.waitFor(() => expect(models).toHaveBeenCalledOnce());
    const window = { kind: "window", tokens: 200_000 } as const;
    const later = settings.apply(window);
    const refresh = settings.apply();
    expect(models).toHaveBeenCalledOnce();
    expect(settings.get()).toEqual({ kind: "auto" });
    completeQuery([model]);
    await expect(Promise.all([earlier, later, refresh])).resolves.toEqual([null, null, null]);
    expect(models).toHaveBeenCalledTimes(2);
    expect(reloadSessions).toHaveBeenCalledOnce();
    expect(readRadianSettings(settingsFile)).toEqual({ autoCompact: window,
      piReserveOverrides: { [piFile]: { "fake/first": 816_384, "fake/new": 816_384 } } });
  });

  it("keeps each pi setup's ownership, so returning to one can still remove its values", async () => {
    const { settings } = setup();
    const firstPi = piFile;
    await settings.apply(percent);
    piFile = join(directory, "other-pi", "settings.json");
    await settings.apply();
    expect(readRadianSettings(settingsFile).piReserveOverrides).toEqual({
      [firstPi]: { "fake/first": 500_000 },
      [piFile]: { "fake/first": 500_000 },
    });
    await settings.apply({ kind: "auto" });
    expect(readPiSettings(piFile)).toEqual({});
    piFile = firstPi;
    await settings.apply();
    expect(readPiSettings(firstPi)).toEqual({});
    expect(readRadianSettings(settingsFile).piReserveOverrides).toEqual({});
  });

  it.each([
    "{",
    "null",
    '{"autoCompact":{"kind":"auto"}}',
    '{"autoCompact":{"kind":"percent","percent":0},"piReserveOverrides":{}}',
    '{"autoCompact":{"kind":"auto"},"piReserveOverrides":{"/pi/settings.json":{"fake/first":-1}}}',
  ])("leaves malformed Radian settings untouched (%s)", async (text) => {
    settingsFile = join(directory, "settings.json");
    writeFileSync(settingsFile, text);
    const { settings, models } = setup();
    expect(() => settings.get()).toThrow(/Fix Radian's settings\.json/);
    await expect(settings.apply(percent)).rejects.toThrow(/Fix Radian's settings\.json/);
    expect(readFileSync(settingsFile, "utf8")).toBe(text);
    expect(models).not.toHaveBeenCalled();
  });
});
