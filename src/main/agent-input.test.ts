import { describe, expect, it } from "vitest";
import { agentInput } from "./agent-input";

describe("agent IPC input", () => {
  it("accepts the contract shapes and preserves string values", () => {
    expect(agentInput.open({ file: "/a.jsonl" })).toEqual({ file: "/a.jsonl" });
    expect(agentInput.create({ cwd: "/project" })).toEqual({ cwd: "/project" });
    expect(agentInput.create({})).toEqual({});
    expect(agentInput.agent({ agentId: "a" })).toEqual({ agentId: "a" });
    expect(agentInput.setModel({ agentId: "a", provider: "p", modelId: "m" })).toEqual({
      agentId: "a", provider: "p", modelId: "m",
    });
    expect(agentInput.setThinkingLevel({ agentId: "a", level: "high" })).toEqual({ agentId: "a", level: "high" });
    expect(agentInput.prompt({ agentId: "a", message: "  keep spaces\n" })).toEqual({
      agentId: "a", message: "  keep spaces\n", streamingBehavior: undefined,
    });
    expect(agentInput.none(undefined)).toBeUndefined();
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
    expect(() => agentInput.none({})).toThrow("does not take any input");
  });

  it.each([{ value: "" }, { value: "  keep spaces\n" }, { confirmed: false }, { confirmed: true }, { cancelled: true }])(
    "accepts a dialog answer %j",
    (answer) => {
      const input = { agentId: "a", dialogId: "d", answer };
      expect(agentInput.answerDialog(input)).toStrictEqual(input);
    },
  );

  it.each([
    undefined, null, false, "value", [], {}, { value: 1 }, { confirmed: "false" }, { cancelled: false },
    { value: "", confirmed: true }, { value: "", extra: undefined }, { cancelled: true, value: undefined },
  ])("rejects a malformed dialog answer %j", (answer) => {
    expect(() => agentInput.answerDialog({ agentId: "a", dialogId: "d", answer })).toThrow();
  });

  it("requires both dialog command IDs and rejects extra input fields", () => {
    const answer = { cancelled: true };
    expect(() => agentInput.answerDialog({ agentId: " ", dialogId: "d", answer })).toThrow('"agentId"');
    expect(() => agentInput.answerDialog({ agentId: "a", dialogId: 1, answer })).toThrow('"dialogId"');
    expect(() => agentInput.answerDialog({ agentId: "a", answer })).toThrow('"dialogId"');
    expect(() => agentInput.answerDialog({ agentId: "a", dialogId: "d", answer, other: true }))
      .toThrow("unexpected field");
  });
  it("accepts images, alone or with text, and rejects anything that is not base64 of a known type", () => {
    const image = { data: "aGk=", mimeType: "image/png" };
    expect(agentInput.prompt({ agentId: "a", message: "", images: [image] })).toEqual({ agentId: "a", message: "", images: [image] });
    expect(agentInput.prompt({ agentId: "a", message: "look", images: [] }).images).toEqual([]);
    expect(() => agentInput.prompt({ agentId: "a", message: "", images: [] })).toThrow('"message"');
    expect(() => agentInput.prompt({ agentId: "a", message: "x", images: [{ ...image, mimeType: "image/svg+xml" }] })).toThrow("Image type");
    expect(() => agentInput.prompt({ agentId: "a", message: "x", images: [{ ...image, data: "not base64!" }] })).toThrow("base64");
    expect(() => agentInput.prompt({ agentId: "a", message: "x", images: [{ ...image, extra: 1 }] })).toThrow("unexpected");
    expect(() => agentInput.prompt({ agentId: "a", message: "x", images: Array(11).fill(image) })).toThrow("at most 10");
    expect(() => agentInput.prompt({ agentId: "a", message: "x", images: [{ ...image, data: "A".repeat(20 * 1024 * 1024 + 4) }] })).toThrow("too large");
  });
  it("accepts optional compaction instructions and drops blank ones", () => {
    expect(agentInput.compact({ agentId: "a" })).toEqual({ agentId: "a" });
    expect(agentInput.compact({ agentId: "a", instructions: "  " })).toEqual({ agentId: "a" });
    expect(agentInput.compact({ agentId: "a", instructions: "focus" })).toEqual({ agentId: "a", instructions: "focus" });
    expect(() => agentInput.compact({ agentId: "a", instructions: 1 })).toThrow('"instructions"');
  });
  it("accepts branch navigation inputs and drops blank instructions", () => {
    const input = { agentId: "a", targetId: "entry" };
    expect(agentInput.navigate(input)).toStrictEqual(input);
    expect(agentInput.navigate({ ...input, summarize: false, instructions: " \n " }))
      .toStrictEqual({ ...input, summarize: false });
    expect(agentInput.navigate({ ...input, summarize: true, instructions: "  preserve\n" }))
      .toStrictEqual({ ...input, summarize: true, instructions: "  preserve\n" });
  });

  it.each([
    [{ agentId: "" }, "agentId"],
    [{ targetId: undefined }, "targetId"],
    [{ targetId: [] }, "targetId"],
    [{ targetId: " \t " }, "targetId"],
    [{ summarize: "true" }, "summarize"],
    [{ summarize: null }, "summarize"],
    [{ instructions: true }, "instructions"],
    [{ instructions: null }, "instructions"],
    [{ extra: undefined }, "unexpected field"],
  ])("rejects invalid branch navigation fields %j", (invalid, field) => {
    expect(() => agentInput.navigate({ agentId: "a", targetId: "entry", ...invalid })).toThrow(field);
  });
});
