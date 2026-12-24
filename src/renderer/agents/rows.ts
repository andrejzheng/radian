import type {
  AgentMessage,
  AssistantMessage,
  CustomMessage,
  ToolCall,
  ToolResult,
  ToolResultMessage,
} from "../../shared/pi";
import type { AgentView, Notice } from "./reduce";

export type StepState = "pending" | "running" | "done" | "error";

/** One thing pi did between two pieces of prose: a tool call or a stretch of thinking. */
export type Step =
  | { kind: "tool"; call: ToolCall; state: StepState; result?: ToolResult; durationMs?: number; startedAt?: number }
  | { kind: "thinking"; text: string; streaming?: boolean };

export type ToolStep = Extract<Step, { kind: "tool" }>;

/** Keep tool order, including across turns. Thinking has one disclosure per activity. */
export function groupActivity(steps: Step[]) {
  const thoughts: Extract<Step, { kind: "thinking" }>[] = [];
  const groups: ToolStep[][] = [];
  for (const step of steps) {
    if (step.kind === "thinking") {
      if (step.streaming || step.text.trim()) thoughts.push(step);
      continue;
    }
    const last = groups.at(-1);
    if (last && last[0].call.name === step.call.name) last.push(step);
    else groups.push([step]);
  }
  return { thoughts, groups };
}

/** Older failures, live steps and explicitly opened details must stay in place. */
export function recentActivity<T>(items: T[], pinned: (item: T) => boolean) {
  return items.filter((item, i) => i >= items.length - 3 || pinned(item));
}

export type Row = { key: string } & (
  /** `index` is the message's position in `view.messages`. */
  | { kind: "message"; message: AgentMessage; index: number }
  | { kind: "text"; text: string; streaming: boolean }
  | { kind: "activity"; steps: Step[] }
  | { kind: "stopped"; error?: string }
  | { kind: "notice"; notice: Notice }
  | { kind: "exited"; reason?: string; sessionFile?: string }
);

/**
 * Flattens the conversation into transcript rows. Prose stays on its own rows; consecutive
 * tool calls and thinking — even across assistant messages — collapse into one activity row.
 */
export function buildRows(view: AgentView): Row[] {
  const results = new Map<string, ToolResultMessage>();
  for (const m of view.messages)
    if (m.role === "toolResult") results.set((m as ToolResultMessage).toolCallId, m as ToolResultMessage);
  const running = view.status === "running";
  const lastUser = view.messages.findLastIndex((message) => message.role === "user");

  const rows: Row[] = [];
  let group: { key: string; steps: Step[] } | undefined;
  const flush = () => {
    if (group && group.steps.some((s) => s.kind === "tool" || s.streaming || s.text.trim()))
      rows.push({ kind: "activity", key: group.key, steps: group.steps });
    group = undefined;
  };

  function toolState(id: string, active: boolean): { state: StepState; result?: ToolResultMessage } {
    const result = results.get(id);
    if (result) return { state: result.isError ? "error" : "done", result };
    const run = view.tools[id];
    if (run && run.status !== "running") return { state: run.status };
    // An interrupted call must not come back to life when a new prompt starts.
    if (!active) return { state: "error" };
    return { state: run ? "running" : "pending" };
  }

  function assistant(message: AssistantMessage, index: number, streaming: boolean) {
    const key = `m${index}`;
    const stopped = message.stopReason === "error" || message.stopReason === "aborted";
    const active = running && index > lastUser && !stopped;
    const last = message.content.length - 1;
    message.content.forEach((block, i) => {
      const live = streaming && i === last;
      if (block.type === "text") {
        if (!block.text.trim()) return;
        flush();
        rows.push({ kind: "text", key: `${key}.${i}`, text: block.text, streaming: live });
      } else if (block.type === "thinking" || block.type === "toolCall") {
        group ??= { key: `${key}.${i}.${message.timestamp}`, steps: [] };
        if (block.type === "thinking") group.steps.push({ kind: "thinking", text: block.thinking, streaming: live && active });
        else {
          const { state, result } = toolState(block.id, active);
          const run = view.tools[block.id];
          group.steps.push({
            kind: "tool",
            call: block,
            state,
            result: result ?? run?.result,
            durationMs: run?.durationMs,
            startedAt: run?.startedAt,
          });
        }
      }
    });
    if (stopped) {
      flush();
      rows.push({ kind: "stopped", key: `${key}.stop`, error: message.stopReason === "error" ? (message.errorMessage ?? "The model returned an error.") : undefined });
    }
  }

  view.messages.forEach((message, index) => {
    const key = `m${index}`;
    switch (message.role) {
      case "assistant":
        return assistant(message as AssistantMessage, index, false);
      case "system":
      case "toolResult":
        return;
      case "custom":
        if (!(message as CustomMessage).display) return;
    }
    flush();
    rows.push({ kind: "message", key, message, index });
  });
  // message_end appends at this index. Keep the row mounted when a stream settles.
  if (view.streaming) assistant(view.streaming, view.messages.length, true);
  flush();

  if (view.notice) rows.push({ kind: "notice", key: "notice", notice: view.notice });
  if (view.status === "exited")
    rows.push({ kind: "exited", key: "exited", reason: view.exitReason, sessionFile: view.sessionFile });
  return rows;
}
