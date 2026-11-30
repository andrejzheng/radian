import { describe, expect, it } from "vitest";
import { BUILTIN_COMMANDS, builtin, matchCommands, parseSlash, slashQuery } from "./commands";

describe("slash commands", () => {
  it("opens the menu only while the whole draft is one /word", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/sk")).toBe("sk");
    expect(slashQuery("/skill:review now")).toBeUndefined();
    expect(slashQuery("hi /x")).toBeUndefined();
    expect(slashQuery("")).toBeUndefined();
  });

  it("splits a sent command into its name and arguments", () => {
    expect(parseSlash("/compact keep the plan")).toEqual({ name: "compact", args: "keep the plan" });
    expect(parseSlash("/new")).toEqual({ name: "new", args: "" });
    expect(parseSlash("/name  my\nfeature ")).toEqual({ name: "name", args: "my\nfeature" });
    expect(parseSlash("plain text")).toBeUndefined();
  });

  it("offers session-only built-ins only in a session", () => {
    expect(builtin("compact", true)?.name).toBe("compact");
    expect(builtin("compact", false)).toBeUndefined();
    expect(builtin("model", false)?.name).toBe("model");
    expect(builtin("settings", true)).toBeUndefined();
  });

  it("lists prefix matches before substring matches and lets pi's own commands win a name", () => {
    const pi = [
      { name: "skill:review", source: "skill" as const },
      { name: "review", source: "prompt" as const },
      { name: "new", description: "an extension's /new", source: "extension" as const },
    ];
    expect(matchCommands(BUILTIN_COMMANDS, pi, "re").map((c) => c.name)).toEqual(["review", "skill:review"]);
    const all = matchCommands(BUILTIN_COMMANDS, pi, "");
    expect(all.filter((c) => c.name === "new")).toEqual([pi[2]]);
    expect(all.map((c) => c.name).slice(0, 2)).toEqual(["compact", "name"]);
  });
});
