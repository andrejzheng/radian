import { describe, expect, it } from "vitest";
import type { PiEvent } from "../../shared/pi";
import { fromSnapshot, reduce, type AgentView } from "./reduce";

const base = (): AgentView =>
  fromSnapshot({ agentId: "a", cwd: "/p", status: "idle", messages: [] });

const assistant = {
  role: "assistant",
  content: [],
  provider: "p",
  model: "m",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "pending",
  timestamp: 1,
} as const;

const fold = (events: PiEvent[], view = base()) => events.reduce((v, e) => reduce(v, e, 1000), view);
const update = (assistantMessageEvent: unknown): PiEvent =>
  ({ type: "message_update", usage: assistant.usage, assistantMessageEvent }) as PiEvent;

describe("reduce", () => {
  it("rebuilds a streaming assistant message from deltas", () => {
    const view = fold([
      { type: "message_start", message: assistant },
      update({ type: "thinking_start", contentIndex: 0 }),
      update({ type: "thinking_delta", contentIndex: 0, delta: "hm" }),
      update({ type: "text_start", contentIndex: 1 }),
      update({ type: "text_delta", contentIndex: 1, delta: "Hel" }),
      update({ type: "text_delta", contentIndex: 1, delta: "lo" }),
      update({ type: "toolcall_start", contentIndex: 2, id: "t1", toolName: "bash" }),
      update({ type: "toolcall_delta", contentIndex: 2, delta: "{\"comm" }),
    ]);
    expect(view.streaming?.content).toEqual([
      { type: "thinking", thinking: "hm" },
      { type: "text", text: "Hello" },
      { type: "toolCall", id: "t1", name: "bash", arguments: {} },
    ]);
    expect(view.messages).toEqual([]);
  });

  it("replaces the partial with the authoritative message on message_end", () => {
    const final = { ...assistant, content: [{ type: "text", text: "Done" }], stopReason: "stop" } as const;
    const view = fold([
      { type: "message_start", message: assistant },
      update({ type: "text_delta", contentIndex: 0, delta: "Do" }),
      { type: "message_end", message: final },
    ]);
    expect(view.streaming).toBeUndefined();
    expect(view.messages).toEqual([final]);
  });

  it("appends user messages on message_end only", () => {
    const user = { role: "user", content: "hi", timestamp: 1 } as const;
    expect(fold([{ type: "message_start", message: user }]).messages).toEqual([]);
    expect(fold([{ type: "message_start", message: user }, { type: "message_end", message: user }]).messages).toEqual([user]);
  });

  it("tracks tool executions from start to end", () => {
    const view = fold([
      { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "ls" } },
      { type: "tool_execution_update", toolCallId: "t1", toolName: "bash", partialResult: { content: [{ type: "text", text: "a" }] } },
      { type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: { content: [{ type: "text", text: "a\nb" }] }, isError: true, durationMs: 5 },
    ]);
    expect(view.tools.t1).toEqual({
      id: "t1", name: "bash", args: { command: "ls" }, status: "error", startedAt: 1000,
      result: { content: [{ type: "text", text: "a\nb" }] }, durationMs: 5,
    });
  });

  it("applies host status and state", () => {
    const view = [
      { type: "host_status", status: "running" } as const,
      { type: "host_state", sessionFile: "/s.jsonl", thinkingLevel: "high" } as const,
    ].reduce((v, e) => reduce(v, e), base());
    expect(view).toMatchObject({ status: "running", sessionFile: "/s.jsonl", thinkingLevel: "high" });
  });

  it("drops an unfinished partial when the run settles and ignores unknown events", () => {
    const view = fold([
      { type: "message_start", message: assistant },
      { type: "something_new", payload: 1 },
      { type: "agent_settled", aborted: true },
    ]);
    expect(view.streaming).toBeUndefined();
  });

  it("shows and clears transient notices", () => {
    const retrying = fold([{ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 10, errorMessage: "529" }]);
    expect(retrying.notice).toBe("Retrying (1/3): 529");
    expect(reduce(retrying, { type: "auto_retry_end", success: true, attempt: 2 }).notice).toBeUndefined();
  });
});
