import { describe, expect, it } from "vitest";
import { agentInput } from "./agent-input";

describe("agent IPC input", () => {
  it("accepts the contract shapes and preserves string values", () => {
    expect(agentInput.open({ file: "/a.jsonl" })).toEqual({ file: "/a.jsonl" });
    expect(agentInput.create({ cwd: "/project" })).toEqual({ cwd: "/project" });
    expect(agentInput.agent({ agentId: "a" })).toEqual({ agentId: "a" });
    expect(agentInput.setModel({ agentId: "a", provider: "p", modelId: "m" })).toEqual({
      agentId: "a", provider: "p", modelId: "m",
    });
    expect(agentInput.setThinkingLevel({ agentId: "a", level: "high" })).toEqual({ agentId: "a", level: "high" });
    expect(agentInput.prompt({ agentId: "a", message: "  keep spaces\n" })).toEqual({
      agentId: "a", message: "  keep spaces\n", streamingBehavior: undefined,
    });
    expect(agentInput.pickDirectory(undefined)).toBeUndefined();
  });

  it.each(["steer", "followUp"])("accepts streaming behavior %s", (streamingBehavior) => {
    expect(agentInput.prompt({ agentId: "a", message: "hello", streamingBehavior }).streamingBehavior)
      .toBe(streamingBehavior);
  });

  it.each(["follow_up", "", null, 1, true, {}])("rejects invalid streaming behavior %j", (streamingBehavior) => {
    expect(() => agentInput.prompt({ agentId: "a", message: "hello", streamingBehavior }))
      .toThrow('"streamingBehavior" must be "steer" or "followUp"');
  });

  it.each([undefined, null, false, "a", [], {}])("rejects malformed agent input %j", (input) => {
    expect(() => agentInput.agent(input)).toThrow();
  });

  it("rejects missing, empty, and wrongly typed fields and unexpected keys", () => {
    expect(() => agentInput.open({ file: " " })).toThrow('"file"');
    expect(() => agentInput.create({ cwd: 1 })).toThrow('"cwd"');
    expect(() => agentInput.agent({ agentId: "" })).toThrow('"agentId"');
    expect(() => agentInput.setModel({ agentId: "a", modelId: "m" })).toThrow('"provider"');
    expect(() => agentInput.setModel({ agentId: "a", provider: "p", modelId: [] })).toThrow('"modelId"');
    expect(() => agentInput.setThinkingLevel({ agentId: "a", level: "\t" })).toThrow('"level"');
    expect(() => agentInput.prompt({ agentId: "a", message: {} })).toThrow('"message"');
    expect(() => agentInput.prompt({ agentId: "a", message: "  " })).toThrow('"message"');
    expect(() => agentInput.open({ file: "/a.jsonl", cwd: "/other" })).toThrow("unexpected field");
    expect(() => agentInput.pickDirectory({})).toThrow("does not take any input");
  });
});
