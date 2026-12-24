import { describe, expect, it } from "vitest";
import type { AgentMessage } from "../../shared/pi";
import { fromSnapshot, reduce } from "./reduce";
import { buildRows, groupActivity, recentActivity } from "./rows";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (content: unknown[], stopReason = "toolUse"): AgentMessage =>
  ({ role: "assistant", content, provider: "p", model: "m", usage, stopReason, timestamp: 1 }) as AgentMessage;
const call = (id: string, name: string, args: Record<string, unknown> = {}) => ({ type: "toolCall", id, name, arguments: args });
const result = (id: string, isError = false): AgentMessage =>
  ({ role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text: "out" }], isError, timestamp: 1 }) as AgentMessage;
const view = (messages: AgentMessage[], status: "idle" | "running" = "idle") =>
  fromSnapshot({ agentId: "a", cwd: "/", status, messages, ui: { dialogs: [], statuses: {}, widgets: {} } });

describe("buildRows", () => {
  it("folds consecutive tool calls across assistant messages into one activity row", () => {
    const rows = buildRows(view([
      { role: "user", content: "go", timestamp: 1 },
      assistant([{ type: "thinking", thinking: "plan" }, call("1", "bash", { command: "ls" })]),
      result("1"),
      assistant([call("2", "read", { path: "/a/b.ts" })]),
      result("2", true),
      assistant([{ type: "text", text: "Done." }], "stop"),
    ]));
    expect(rows.map((r) => r.kind)).toEqual(["message", "activity", "text"]);
    const activity = rows[1];
    if (activity.kind !== "activity") throw new Error();
    expect(activity.steps.map((s) => (s.kind === "tool" ? `${s.call.name}:${s.state}` : s.kind))).toEqual([
      "thinking", "bash:done", "read:error",
    ]);
  });

  it("splits activity around prose and marks unfinished calls by run state", () => {
    const messages = [assistant([call("1", "bash"), { type: "text", text: "hm" }, call("2", "bash")])];
    const idle = buildRows(view(messages));
    expect(idle.map((r) => r.kind)).toEqual(["activity", "text", "activity"]);
    const last = idle[2];
    expect(last.kind === "activity" && last.steps[0].kind === "tool" && last.steps[0].state).toBe("error");
    const live = buildRows(view(messages, "running"))[2];
    expect(live.kind === "activity" && live.steps[0].kind === "tool" && live.steps[0].state).toBe("pending");
  });

  it("drops empty thinking-only groups, hidden custom messages and system messages", () => {
    const rows = buildRows(view([
      { role: "system", timestamp: 1 },
      assistant([{ type: "thinking", thinking: "  " }, { type: "text", text: "Hi" }], "stop"),
      { role: "custom", customType: "x", content: "hidden", display: false, timestamp: 1 } as AgentMessage,
    ]));
    expect(rows.map((r) => r.kind)).toEqual(["text"]);
  });

  it("adds a stopped row for aborted or failed replies", () => {
    const rows = buildRows(view([assistant([{ type: "text", text: "par" }], "aborted")]));
    expect(rows.map((r) => r.kind)).toEqual(["text", "stopped"]);
  });

  it("keeps the same activity key from thinking_start through message_end", () => {
    const message = assistant([{ type: "thinking", thinking: "notes" }], "stop");
    let v = reduce(view([], "running"), { type: "message_start", message });
    v = reduce(v, { type: "message_update", usage, assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    const [row] = buildRows(v);
    expect(row).toMatchObject({ kind: "activity", steps: [{ kind: "thinking", streaming: true }] });
    const settled = reduce(v, { type: "message_end", message });
    expect(buildRows(settled)[0]).toMatchObject({ key: row.key, steps: [{ text: "notes", streaming: false }] });
  });

  it("stops animating interrupted tools when the process exits", () => {
    const v = reduce(view([assistant([call("t", "bash")])], "running"), {
      type: "tool_execution_start", toolCallId: "t", toolName: "bash", args: {},
    });
    expect(buildRows(v)[0]).toMatchObject({ steps: [{ state: "running" }] });
    expect(buildRows({ ...v, status: "exited" })[0]).toMatchObject({ steps: [{ state: "error" }] });
    const next = reduce(v, { type: "message_end", message: { role: "user", content: "again", timestamp: 2 } });
    expect(buildRows(next)[0]).toMatchObject({ steps: [{ state: "error" }] });
  });
});

describe("activity timeline", () => {
  it("groups consecutive tools across thoughts, without reordering different tools", () => {
    const [row] = buildRows(view([
      assistant([{ type: "thinking", thinking: "first" }, call("1", "bash")]), result("1"),
      assistant([{ type: "thinking", thinking: "second" }, call("2", "bash")]), result("2", true),
      assistant([call("3", "read"), call("4", "bash")]), result("3"), result("4"),
    ]));
    if (row.kind !== "activity") throw new Error();
    const { groups, thoughts } = groupActivity(row.steps);
    expect(groups.map((tools) => tools.map((s) => s.call.id))).toEqual([["1", "2"], ["3"], ["4"]]);
    expect(thoughts.map((s) => s.text)).toEqual(["first", "second"]);
  });

  it("shows the last three plus earlier failures, running tools and opened steps in place", () => {
    const items = ["done", "error", "running", "done", "opened", "a", "b", "c"];
    expect(recentActivity(items, (s) => ["error", "running", "opened"].includes(s)))
      .toEqual(["error", "running", "opened", "a", "b", "c"]);
  });
});
