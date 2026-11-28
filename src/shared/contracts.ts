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

export const IPC = {
  piStatus: "pi:status",
  sessionsList: "sessions:list",
  /** Main → renderer push carrying a full SessionList. */
  sessionsChanged: "sessions:changed",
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
}
