import { describe, expect, it } from "vitest";
import type { PiEvent } from "../../shared/pi";
import { fromSnapshot, reduce, type AgentView } from "./reduce";

const base = (): AgentView =>
  fromSnapshot({ agentId: "a", cwd: "/p", status: "idle", messages: [], ui: { dialogs: [], statuses: {}, widgets: {} } });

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
    expect(retrying.notice).toEqual({ text: "Retrying (1/3): 529", tone: "warning" });
    expect(reduce(retrying, { type: "auto_retry_end", success: true, attempt: 2 }).notice).toBeUndefined();
  });

  it("replaces the conversation when pi reloads after an outside change", () => {
    const stale = fold([
      { type: "message_start", message: assistant },
      { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} },
      { type: "queue_update", steering: ["x"], followUp: [] },
    ]);
    const fresh = [{ role: "user", content: "from the terminal", timestamp: 3 }] as const;
    const view = reduce(stale, {
      type: "host_reloaded", reason: "external",
      snapshot: { status: "idle", messages: [...fresh], sessionFile: "/s.jsonl", sessionName: "Renamed", ui: { dialogs: [], statuses: {}, widgets: {} } },
    });
    expect(view).toMatchObject({ status: "idle", messages: fresh, sessionName: "Renamed", tools: {}, streaming: undefined });
    expect(view.queue).toEqual({ steering: [], followUp: [] });
    expect(view.notice).toMatchObject({ text: expect.stringMatching(/Reloaded/), tone: "info" });
  });

  it("warns about an outside change while a run continues", () => {
    expect(reduce(base(), { type: "host_external_change", reloadPending: true }).notice?.text).toMatch(/outside Radian/);
  });

  it("tracks pending extension dialogs until main closes them", () => {
    const confirm = { id: "d1", method: "confirm", title: "Run it?" } as const;
    const select = { id: "d2", method: "select", title: "Pick", options: ["a", "b"], deadline: 5000 } as const;
    let view = fold([
      { type: "host_dialog_opened", dialog: confirm },
      { type: "host_dialog_opened", dialog: select },
    ] as never[]);
    expect(view.ui.dialogs).toEqual([confirm, select]);
    view = reduce(view, { type: "host_dialog_closed", id: "d1", reason: "answered" });
    expect(view.ui.dialogs).toEqual([select]);
    expect(view.notice).toBeUndefined();
    view = reduce(view, { type: "host_dialog_closed", id: "d2", reason: "expired" });
    expect(view.ui.dialogs).toEqual([]);
    expect(view.notice).toMatchObject({ tone: "info", text: expect.stringMatching(/default/) });
  });

  it("keeps extension statuses and widgets by key and drops them when pi exits", () => {
    let view = fold([
      { type: "host_ui_status", key: "git", text: "main" },
      { type: "host_ui_status", key: "todo", text: "2 open" },
      { type: "host_ui_status", key: "todo" },
      { type: "host_ui_widget", key: "w", widget: { lines: ["x"], placement: "belowEditor" } },
      { type: "host_dialog_opened", dialog: { id: "d", method: "input", title: "Name" } },
    ] as never[]);
    expect(view.ui.statuses).toEqual({ git: "main" });
    expect(view.ui.widgets).toEqual({ w: { lines: ["x"], placement: "belowEditor" } });
    view = reduce(view, { type: "host_ui_widget", key: "w" });
    expect(view.ui.widgets).toEqual({});
    view = reduce(view, { type: "host_status", status: "exited", exitReason: "pi exited (code 1)" });
    expect(view.ui).toEqual({ dialogs: [], statuses: {}, widgets: {} });
  });

  it("shows extension notifications with their level", () => {
    expect(reduce(base(), { type: "host_ui_notify", message: "Blocked", level: "error" }).notice).toEqual({ text: "Blocked", tone: "error" });
  });
  it("tracks compaction and marks the compacted point in the conversation", () => {
    let view = fold([{ type: "compaction_start", reason: "manual" }]);
    expect(view).toMatchObject({ compacting: "manual", notice: { text: "Compacting context…" } });
    expect(fold([{ type: "compaction_start", reason: "threshold" }]).compacting).toBe("auto");
    view = reduce(view, {
      type: "compaction_end", reason: "manual", aborted: false,
      result: { summary: "Did things", tokensBefore: 152_000, estimatedTokensAfter: 31_500 },
    }, 1000);
    expect(view.compacting).toBeUndefined();
    expect(view.messages.at(-1)).toEqual({ role: "compactionSummary", summary: "Did things", tokensBefore: 152_000, timestamp: 1000 });
    expect(view.notice?.text).toBe("Compacted context from 152k to about 32k tokens.");
    view = fold([{ type: "compaction_start", reason: "manual" }, { type: "compaction_end", reason: "manual", aborted: true }]);
    expect(view).toMatchObject({ compacting: undefined, messages: [], notice: undefined });
  });
  it("replaces the conversation when the active branch moves", () => {
    const stale = fold([
      { type: "message_start", message: assistant },
      { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: {} },
    ]);
    const other = [{ role: "user", content: "the other version", timestamp: 2 }] as const;
    const view = reduce(stale, { type: "host_navigated", messages: [...other], leafId: "x" });
    expect(view).toMatchObject({ messages: other, streaming: undefined, tools: {} });
  });
});
