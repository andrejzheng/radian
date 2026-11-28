import type { AgentSnapshot, AgentStatus, HostEvent } from "../../shared/contracts";
import type {
  AgentMessage,
  AssistantMessage,
  AssistantMessageEvent,
  PiEvent,
  PiModel,
  ToolResult,
} from "../../shared/pi";

export interface ToolRun {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: "running" | "done" | "error";
  /** Latest partial or final result. */
  result?: ToolResult;
  /** Epoch ms when Radian saw the execution start, for the live timer. */
  startedAt: number;
  durationMs?: number;
}

export interface AgentView {
  agentId: string;
  cwd: string;
  sessionFile?: string;
  sessionName?: string;
  status: AgentStatus;
  model?: PiModel;
  thinkingLevel?: string;
  /** Completed messages, in order. */
  messages: AgentMessage[];
  /** The assistant message currently streaming, rebuilt from deltas. */
  streaming?: AssistantMessage;
  /** Live tool executions by toolCallId; completed ones also appear as toolResult messages. */
  tools: Record<string, ToolRun>;
  queue: { steering: string[]; followUp: string[] };
  /** Latest transient notice (retry, compaction, cancelled dialog…). */
  notice?: string;
  exitReason?: string;
}

export function fromSnapshot(snapshot: AgentSnapshot): AgentView {
  return {
    agentId: snapshot.agentId,
    cwd: snapshot.cwd,
    sessionFile: snapshot.sessionFile,
    sessionName: snapshot.sessionName,
    status: snapshot.status,
    model: snapshot.model,
    thinkingLevel: snapshot.thinkingLevel,
    messages: snapshot.messages,
    tools: {},
    queue: { steering: [], followUp: [] },
    exitReason: snapshot.exitReason,
  };
}

function applyDelta(message: AssistantMessage, event: AssistantMessageEvent): AssistantMessage {
  const content = [...message.content];
  const i = event.contentIndex;
  const block = content[i];
  switch (event.type) {
    case "text_start":
      content[i] = { type: "text", text: "" };
      break;
    case "thinking_start":
      content[i] = { type: "thinking", thinking: "" };
      break;
    case "text_delta":
      content[i] = { type: "text", text: (block?.type === "text" ? block.text : "") + event.delta };
      break;
    case "thinking_delta":
      content[i] = {
        type: "thinking",
        thinking: (block?.type === "thinking" ? block.thinking : "") + event.delta,
      };
      break;
    case "text_end":
      content[i] = { type: "text", text: event.content };
      break;
    case "thinking_end":
      content[i] = { type: "thinking", thinking: event.content };
      break;
    case "toolcall_start":
      content[i] = { type: "toolCall", id: event.id, name: event.toolName, arguments: {} };
      break;
    case "toolcall_end":
      content[i] = event.toolCall;
      break;
    default:
      // toolcall_delta carries partial JSON; the complete call arrives with toolcall_end.
      return message;
  }
  return { ...message, content };
}

function describe(event: PiEvent | HostEvent): string | undefined {
  switch (event.type) {
    case "auto_retry_start": {
      const e = event as Extract<PiEvent, { type: "auto_retry_start" }>;
      return `Retrying (${e.attempt}/${e.maxAttempts}): ${e.errorMessage}`;
    }
    case "auto_retry_end": {
      const e = event as Extract<PiEvent, { type: "auto_retry_end" }>;
      return e.success ? undefined : `Retry failed: ${e.finalError ?? "unknown error"}`;
    }
    case "compaction_start":
      return "Compacting context…";
    case "compaction_end": {
      const e = event as Extract<PiEvent, { type: "compaction_end" }>;
      return e.errorMessage ? `Compaction failed: ${e.errorMessage}` : undefined;
    }
    case "extension_error": {
      const e = event as Extract<PiEvent, { type: "extension_error" }>;
      return `Extension error: ${e.error}`;
    }
    case "host_ui_cancelled": {
      const e = event as Extract<HostEvent, { type: "host_ui_cancelled" }>;
      return `An extension asked for a ${e.method} dialog${e.title ? ` (“${e.title}”)` : ""}; Radian cannot show it yet, so it was cancelled.`;
    }
  }
}

/** Folds one pi or host event into the view. Unknown events leave it unchanged. */
export function reduce(view: AgentView, event: PiEvent | HostEvent, now = Date.now()): AgentView {
  const notice = describe(event);
  if (notice !== undefined || event.type === "compaction_end" || event.type === "auto_retry_end")
    view = { ...view, notice };

  switch (event.type) {
    case "host_status": {
      const e = event as Extract<HostEvent, { type: "host_status" }>;
      return { ...view, status: e.status, exitReason: e.exitReason ?? view.exitReason };
    }
    case "host_state": {
      const { type: _, ...state } = event as Extract<HostEvent, { type: "host_state" }>;
      return { ...view, ...state };
    }
    case "message_start": {
      const { message } = event as Extract<PiEvent, { type: "message_start" }>;
      return message.role === "assistant"
        ? { ...view, streaming: { ...(message as AssistantMessage), content: [] } }
        : view;
    }
    case "message_update": {
      const { assistantMessageEvent } = event as Extract<PiEvent, { type: "message_update" }>;
      return view.streaming
        ? { ...view, streaming: applyDelta(view.streaming, assistantMessageEvent) }
        : view;
    }
    case "message_end": {
      const { message } = event as Extract<PiEvent, { type: "message_end" }>;
      return {
        ...view,
        messages: [...view.messages, message],
        streaming: message.role === "assistant" ? undefined : view.streaming,
      };
    }
    case "tool_execution_start": {
      const e = event as Extract<PiEvent, { type: "tool_execution_start" }>;
      return {
        ...view,
        tools: { ...view.tools, [e.toolCallId]: { id: e.toolCallId, name: e.toolName, args: e.args, status: "running", startedAt: now } },
      };
    }
    case "tool_execution_update": {
      const e = event as Extract<PiEvent, { type: "tool_execution_update" }>;
      const run = view.tools[e.toolCallId];
      return run ? { ...view, tools: { ...view.tools, [e.toolCallId]: { ...run, result: e.partialResult } } } : view;
    }
    case "tool_execution_end": {
      const e = event as Extract<PiEvent, { type: "tool_execution_end" }>;
      const run = view.tools[e.toolCallId] ?? { id: e.toolCallId, name: e.toolName, args: {}, status: "running", startedAt: now };
      return {
        ...view,
        tools: {
          ...view.tools,
          [e.toolCallId]: { ...run, status: e.isError ? "error" : "done", result: e.result, durationMs: e.durationMs },
        },
      };
    }
    case "queue_update": {
      const e = event as Extract<PiEvent, { type: "queue_update" }>;
      return { ...view, queue: { steering: e.steering, followUp: e.followUp } };
    }
    case "session_info_changed": {
      const e = event as Extract<PiEvent, { type: "session_info_changed" }>;
      return { ...view, sessionName: e.name };
    }
    case "thinking_level_changed": {
      const e = event as Extract<PiEvent, { type: "thinking_level_changed" }>;
      return { ...view, thinkingLevel: e.level };
    }
    case "agent_settled":
      // A settled run cannot still be streaming; drop any partial pi never closed.
      return { ...view, streaming: undefined, notice: view.notice?.startsWith("Compacting") ? undefined : view.notice };
    default:
      return view;
  }
}
