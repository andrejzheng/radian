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

  const rows: Row[] = [];
  let group: { key: string; steps: Step[] } | undefined;
  const flush = () => {
    if (group && group.steps.some((s) => s.kind === "tool" || s.text.trim()))
      rows.push({ kind: "activity", key: group.key, steps: group.steps });
    group = undefined;
  };

  function toolState(id: string): { state: StepState; result?: ToolResultMessage } {
    const result = results.get(id);
    if (result) return { state: result.isError ? "error" : "done", result };
    const run = view.tools[id];
    if (run) return { state: run.status };
    // No result and nothing running means the call was interrupted.
    return { state: running ? "pending" : "error" };
  }

  function assistant(message: AssistantMessage, key: string, streaming: boolean) {
    const last = message.content.length - 1;
    message.content.forEach((block, i) => {
      const live = streaming && i === last;
      if (block.type === "text") {
        if (!block.text.trim()) return;
        flush();
        rows.push({ kind: "text", key: `${key}.${i}`, text: block.text, streaming: live });
      } else if (block.type === "thinking" || block.type === "toolCall") {
        group ??= { key: `${key}.${i}`, steps: [] };
        if (block.type === "thinking") group.steps.push({ kind: "thinking", text: block.thinking, streaming: live });
        else {
          const { state, result } = toolState(block.id);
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
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      flush();
      rows.push({ kind: "stopped", key: `${key}.stop`, error: message.stopReason === "error" ? (message.errorMessage ?? "The model returned an error.") : undefined });
    }
  }

  view.messages.forEach((message, index) => {
    const key = `m${index}`;
    switch (message.role) {
      case "assistant":
        return assistant(message as AssistantMessage, key, false);
      case "system":
      case "toolResult":
        return;
      case "custom":
        if (!(message as CustomMessage).display) return;
    }
    flush();
    rows.push({ kind: "message", key, message, index });
  });
  if (view.streaming) assistant(view.streaming, "live", true);
  flush();

  if (view.notice) rows.push({ kind: "notice", key: "notice", notice: view.notice });
  if (view.status === "exited")
    rows.push({ kind: "exited", key: "exited", reason: view.exitReason, sessionFile: view.sessionFile });
  return rows;
}
