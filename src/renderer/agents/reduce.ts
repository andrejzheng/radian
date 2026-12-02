import type { AgentSnapshot, AgentStatus, ExtensionUi, HostEvent } from "../../shared/contracts";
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

/** `info` reports normal behavior (a reload, compaction); `warning` needs attention; `error` reports a failure. */
export interface Notice {
  text: string;
  tone: "info" | "warning" | "error";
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
  /** Latest transient notice (retry, compaction, reload, cancelled dialog…). */
  notice?: Notice;
  exitReason?: string;
  /** Extension dialogs, statuses and widgets. */
  ui: ExtensionUi;
  /**
   * Set between compaction_start and compaction_end. pi refuses prompts only during manual
   * compaction; automatic compaction mid-run still accepts steering and follow-ups.
   */
  compacting?: "manual" | "auto";
  /** Bumped whenever the active branch may have moved, so an older session tree is not used. */
  branchRevision: number;
}

const emptyUi = (): ExtensionUi => ({ dialogs: [], statuses: {}, widgets: {} });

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
    ui: snapshot.ui,
    branchRevision: 0,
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

/** 1234 → "1.2k", 1234567 → "1.2M". */
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

const info = (text: string): Notice => ({ text, tone: "info" });
const warning = (text: string): Notice => ({ text, tone: "warning" });

function describe(event: PiEvent | HostEvent): Notice | undefined {
  switch (event.type) {
    case "auto_retry_start": {
      const e = event as Extract<PiEvent, { type: "auto_retry_start" }>;
      return warning(`Retrying (${e.attempt}/${e.maxAttempts}): ${e.errorMessage}`);
    }
    case "auto_retry_end": {
      const e = event as Extract<PiEvent, { type: "auto_retry_end" }>;
      return e.success ? undefined : warning(`Retry failed: ${e.finalError ?? "unknown error"}`);
    }
    case "compaction_start":
      return info("Compacting context…");
    case "compaction_end": {
      const e = event as Extract<PiEvent, { type: "compaction_end" }>;
      // pi already prefixes some of its messages.
      if (e.errorMessage) return warning(/^compaction failed/i.test(e.errorMessage) ? e.errorMessage : `Compaction failed: ${e.errorMessage}`);
      if (!e.result) return undefined;
      const after = e.result.estimatedTokensAfter;
      return info(`Compacted context from ${tokens(e.result.tokensBefore)}${after === undefined ? "" : ` to about ${tokens(after)}`} tokens.`);
    }
    case "extension_error": {
      const e = event as Extract<PiEvent, { type: "extension_error" }>;
      return warning(`Extension error: ${e.error}`);
    }
    case "host_external_change":
      return info("This session also changed outside Radian, for example in the pi terminal app. Radian will reload it when pi finishes here.");
    case "host_reloaded": {
      const e = event as Extract<HostEvent, { type: "host_reloaded" }>;
      // A settings reload only restarts pi; the conversation is unchanged.
      return e.reason === "external" ? info("Reloaded with changes made outside Radian.") : undefined;
    }
    case "host_dialog_closed": {
      const e = event as Extract<HostEvent, { type: "host_dialog_closed" }>;
      return e.reason === "expired" ? info("An extension stopped waiting for an answer, so pi used its default.") : undefined;
    }
    case "host_ui_notify": {
      const e = event as Extract<HostEvent, { type: "host_ui_notify" }>;
      return { text: e.message, tone: e.level };
    }
  }
}

/** Folds one pi or host event into the view. Unknown events leave it unchanged. */
export function reduce(view: AgentView, event: PiEvent | HostEvent, now = Date.now()): AgentView {
  const notice = describe(event);
  if (notice !== undefined || event.type === "compaction_end" || event.type === "auto_retry_end")
    view = { ...view, notice };
  const ui = view.ui;
  if (event.type === "agent_start" || event.type === "host_navigated" || event.type === "host_reloaded")
    view = { ...view, branchRevision: view.branchRevision + 1 };

  switch (event.type) {
    case "host_status": {
      const e = event as Extract<HostEvent, { type: "host_status" }>;
      // A dead process answers nothing; its statuses and widgets are stale too.
      return {
        ...view,
        status: e.status,
        exitReason: e.exitReason ?? view.exitReason,
        ui: e.status === "exited" ? emptyUi() : ui,
        compacting: e.status === "exited" ? undefined : view.compacting,
      };
    }
    case "host_dialog_opened": {
      const { dialog } = event as Extract<HostEvent, { type: "host_dialog_opened" }>;
      return { ...view, ui: { ...ui, dialogs: [...ui.dialogs.filter((d) => d.id !== dialog.id), dialog] } };
    }
    case "host_dialog_closed": {
      const { id } = event as Extract<HostEvent, { type: "host_dialog_closed" }>;
      return { ...view, ui: { ...ui, dialogs: ui.dialogs.filter((d) => d.id !== id) } };
    }
    case "host_ui_status": {
      const { key, text } = event as Extract<HostEvent, { type: "host_ui_status" }>;
      const { [key]: _, ...statuses } = ui.statuses;
      return { ...view, ui: { ...ui, statuses: text === undefined ? statuses : { ...statuses, [key]: text } } };
    }
    case "host_ui_widget": {
      const { key, widget } = event as Extract<HostEvent, { type: "host_ui_widget" }>;
      const { [key]: _, ...widgets } = ui.widgets;
      return { ...view, ui: { ...ui, widgets: widget === undefined ? widgets : { ...widgets, [key]: widget } } };
    }
    case "host_reloaded": {
      // pi restarted on the same file: its history is now the source of truth, live state starts over.
      const { snapshot } = event as Extract<HostEvent, { type: "host_reloaded" }>;
      return {
        ...view,
        ...snapshot,
        compacting: undefined,
        streaming: undefined,
        tools: {},
        queue: { steering: [], followUp: [] },
      };
    }
    case "host_navigated": {
      // The active branch moved: pi's messages for it replace the conversation, live state starts over.
      const { messages } = event as Extract<HostEvent, { type: "host_navigated" }>;
      return { ...view, messages, streaming: undefined, tools: {}, queue: { steering: [], followUp: [] } };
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
    case "compaction_start": {
      const { reason } = event as Extract<PiEvent, { type: "compaction_start" }>;
      return { ...view, compacting: reason === "manual" ? "manual" : "auto" };
    }
    case "compaction_end": {
      const { result } = event as Extract<PiEvent, { type: "compaction_end" }>;
      // pi's next get_messages starts with this summary; show the same marker now.
      const marker = result && { role: "compactionSummary" as const, summary: result.summary, tokensBefore: result.tokensBefore, timestamp: now };
      return { ...view, compacting: undefined, messages: marker ? [...view.messages, marker] : view.messages };
    }
    case "agent_start":
      // A new run makes earlier notices (reloads, retries, cancelled dialogs) stale.
      return { ...view, notice: undefined };
    case "agent_settled":
      // A settled run cannot still be streaming; drop any partial pi never closed.
      return { ...view, streaming: undefined, notice: view.notice?.text.startsWith("Compacting") ? undefined : view.notice };
    default:
      return view;
  }
}
