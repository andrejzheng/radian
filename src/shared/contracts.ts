import type { AgentMessage, PiEvent, PiModel } from "./pi";

/** Oldest pi release whose RPC protocol Radian was written against. */
export const MIN_PI_VERSION = "1.5.2";

/** Newest pi session file format Radian understands. Newer files are listed read-only. */
export const MAX_SESSION_VERSION = 3;

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

export type PiStatus =
  | { state: "ready"; path: string; version: string }
  | { state: "outdated"; path: string; version: string; minimum: string }
  | { state: "unrecognized"; path: string; output: string; minimum: string }
  | { state: "missing"; minimum: string };

/** One pi session file, summarized for lists. Never holds the conversation itself. */
export interface SessionSummary {
  /** Session id from the file header. */
  id: string;
  /** Absolute path of the .jsonl file; the stable key for a session. */
  file: string;
  /** Working directory from the file header. Directory names are lossy, so never derive it from them. */
  cwd: string;
  /** Latest `session_info` name, if the session was named. */
  name?: string;
  /** First user message text, whitespace collapsed, at most 200 characters. */
  preview?: string;
  /** Header timestamp (ISO 8601). */
  createdAt: string;
  /** File modification time in epoch milliseconds. */
  updatedAt: number;
  /** False when the header version is newer than MAX_SESSION_VERSION. */
  supported: boolean;
}

export interface SessionList {
  /** Directory that was scanned. */
  root: string;
  /** The user's home directory, so paths can be shown relative to `~`. */
  home: string;
  /** Sorted by updatedAt, newest first. */
  sessions: SessionSummary[];
}

/** Lifecycle of one `pi --mode rpc` process owned by Radian. */
export type AgentStatus = "starting" | "idle" | "running" | "exited";

/** One running pi process, identified by a Radian-side id (not the pi session id). */
export interface AgentSnapshot {
  agentId: string;
  cwd: string;
  /** Session file pi reports; may be absent until a new session is first written. */
  sessionFile?: string;
  sessionName?: string;
  status: AgentStatus;
  model?: PiModel;
  thinkingLevel?: string;
  /** Conversation on the active branch when the snapshot was taken (`get_messages`). */
  messages: AgentMessage[];
  /** Why the process exited, including the tail of stderr when it crashed. */
  exitReason?: string;
}

export interface ModelChoices {
  models: PiModel[];
  current?: PiModel;
  thinkingLevel?: string;
  /** Levels the current model supports (`get_available_thinking_levels`). */
  thinkingLevels: string[];
}

/** Host-level changes Radian adds next to pi's own session events. */
export type HostEvent =
  | { type: "host_status"; status: AgentStatus; exitReason?: string }
  /** get_state changed: session file, name, model or thinking level. */
  | { type: "host_state"; sessionFile?: string; sessionName?: string; model?: PiModel; thinkingLevel?: string }
  /** An extension asked for a dialog Radian cannot show yet; it was answered as cancelled. */
  | { type: "host_ui_cancelled"; method: string; title?: string }
  /**
   * Another writer (usually the pi terminal app) appended entries this agent's pi does not know.
   * `reloadPending` is true while a run is still going; Radian reloads once it settles.
   */
  | { type: "host_external_change"; reloadPending: boolean }
  /** pi was restarted on the same session file to pick up outside changes; replaces the conversation. */
  | {
      type: "host_reloaded";
      snapshot: Omit<AgentSnapshot, "agentId" | "cwd">;
    };

/** Events for one agent, in order. Main batches them to keep IPC traffic low. */
export interface AgentEventBatch {
  agentId: string;
  events: (PiEvent | HostEvent)[];
}

export const IPC = {
  piStatus: "pi:status",
  sessionsList: "sessions:list",
  /** Main → renderer push carrying a full SessionList. */
  sessionsChanged: "sessions:changed",
  agentsOpen: "agents:open",
  agentsCreate: "agents:create",
  agentsPickDirectory: "agents:pick-directory",
  agentsPrompt: "agents:prompt",
  agentsAbort: "agents:abort",
  agentsModels: "agents:models",
  agentsSetModel: "agents:set-model",
  agentsSetThinkingLevel: "agents:set-thinking-level",
  agentsClose: "agents:close",
  /** Main → renderer push carrying an AgentEventBatch. */
  agentsEvents: "agents:events",
} as const;

export interface RadianApi {
  pi: {
    status(): Promise<Result<PiStatus>>;
  };
  sessions: {
    list(): Promise<Result<SessionList>>;
    /** Returns an unsubscribe function. */
    onChanged(callback: (list: SessionList) => void): () => void;
  };
  agents: {
    /** Opens a saved session, reusing its process when one is already running. */
    open(input: { file: string }): Promise<Result<AgentSnapshot>>;
    /** Starts a new session in a working directory. */
    create(input: { cwd: string }): Promise<Result<AgentSnapshot>>;
    /** Native folder picker; undefined when cancelled. */
    pickDirectory(): Promise<Result<string | undefined>>;
    /** While running, `streamingBehavior` is required (pi rejects it otherwise). */
    prompt(input: {
      agentId: string;
      message: string;
      streamingBehavior?: "steer" | "followUp";
    }): Promise<Result<{ disposition: "started" | "queued" | "handled" }>>;
    abort(input: { agentId: string }): Promise<Result<null>>;
    models(input: { agentId: string }): Promise<Result<ModelChoices>>;
    setModel(input: { agentId: string; provider: string; modelId: string }): Promise<Result<null>>;
    setThinkingLevel(input: { agentId: string; level: string }): Promise<Result<null>>;
    close(input: { agentId: string }): Promise<Result<null>>;
    /** Returns an unsubscribe function. */
    onEvents(callback: (batch: AgentEventBatch) => void): () => void;
  };
}
