import { describe, expect, it } from "vitest";
import { startupDefaults } from "./settings";

describe("startupDefaults", () => {
  it("reads the startup model, thinking level and per-model levels from pi settings", () => {
    expect(startupDefaults({
      defaultProvider: "deepseek",
      defaultModel: "deepseek-flash",
      defaultThinkingLevel: "high",
      modelThinkingLevels: { "deepseek/deepseek-flash": "max", broken: 3 },
    })).toEqual({
      model: { provider: "deepseek", id: "deepseek-flash" },
      thinkingLevel: "high",
      modelThinkingLevels: { "deepseek/deepseek-flash": "max" },
    });
  });

  it("leaves the model to pi and uses pi's default level when settings are missing or malformed", () => {
    expect(startupDefaults(undefined)).toEqual({ thinkingLevel: "medium", modelThinkingLevels: {} });
    expect(startupDefaults({ defaultModel: "sonnet", defaultThinkingLevel: 1, modelThinkingLevels: [] })).toEqual({
      model: { id: "sonnet" }, thinkingLevel: "medium", modelThinkingLevels: {},
    });
  });
});
