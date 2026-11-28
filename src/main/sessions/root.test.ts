import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSessionRoot, resolveSessionRoot } from "./root";

describe("resolveSessionRoot", () => {
  const home = join(tmpdir(), "radian-home");
  const selected = join(home, "selected");
  const agent = join(home, "agent");
  const defaultRoot = join(home, ".pi", "agent", "sessions");

  it("prefers the session environment override to settings and the agent override", () => {
    expect(resolveSessionRoot({
      PI_CODING_AGENT_SESSION_DIR: selected,
      PI_CODING_AGENT_DIR: agent,
    }, home, { sessionDir: join(home, "configured") })).toBe(selected);
    expect(resolveSessionRoot({ PI_CODING_AGENT_SESSION_DIR: "~/selected" }, home, {})).toBe(selected);
  });

  it.each([selected, "~/selected"])("accepts the setting %s", (sessionDir) => {
    expect(resolveSessionRoot({
      PI_CODING_AGENT_SESSION_DIR: "",
      PI_CODING_AGENT_DIR: agent,
    }, home, { sessionDir })).toBe(selected);
  });

  it.each(["relative/sessions", "", 42])("ignores the setting %s", (sessionDir) => {
    expect(resolveSessionRoot({}, home, { sessionDir })).toBe(defaultRoot);
  });

  it("expands a bare ~ setting to the home directory like pi does", () => {
    expect(resolveSessionRoot({}, home, { sessionDir: "~" })).toBe(home);
  });

  it.each([agent, "~/agent"])("uses the agent override %s for the fallback", (override) => {
    expect(resolveSessionRoot({ PI_CODING_AGENT_DIR: override }, home, undefined))
      .toBe(join(agent, "sessions"));
  });

  it("uses the default for empty environment overrides and absent settings", () => {
    expect(resolveSessionRoot({
      PI_CODING_AGENT_SESSION_DIR: "",
      PI_CODING_AGENT_DIR: "",
    }, home, undefined)).toBe(defaultRoot);
    expect(resolveSessionRoot({}, home, null)).toBe(defaultRoot);
  });
});

describe("readSessionRoot", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "radian-root-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("reads settings from the selected agent directory", async () => {
    const agent = join(home, "agent");
    await mkdir(agent);
    await writeFile(join(agent, "settings.json"), JSON.stringify({ sessionDir: "~/other" }));
    await expect(readSessionRoot({ PI_CODING_AGENT_DIR: "~/agent" }, home))
      .resolves.toBe(join(home, "other"));
  });

  it("falls back when settings are missing or broken", async () => {
    const agent = join(home, ".pi", "agent");
    const expected = join(agent, "sessions");
    await expect(readSessionRoot({}, home)).resolves.toBe(expected);
    await mkdir(agent, { recursive: true });
    await writeFile(join(agent, "settings.json"), "{");
    await expect(readSessionRoot({}, home)).resolves.toBe(expected);
  });
});
