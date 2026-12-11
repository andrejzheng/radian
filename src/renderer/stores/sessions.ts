import { create } from "zustand";
import type { SessionList, SessionSummary } from "../../shared/contracts";

interface SessionsState {
  phase: "loading" | "ready" | "failed";
  root?: string;
  home?: string;
  scratchRoot?: string;
  sessions: SessionSummary[];
  error?: string;
  load(): Promise<void>;
  receive(list: SessionList): void;
  /** Resolves to the failure message, if any; the list itself updates when the index sees the change. */
  rename(file: string, name: string): Promise<string | undefined>;
  /** Moves the session file to the Trash; resolves to the failure message, if any. */
  /**
   * `error` when the session was not deleted. `worktreeError` when it was, but git kept the worktree
   * `removeWorktree` asked to remove.
   */
  remove(file: string, removeWorktree: boolean): Promise<{ error?: string; worktreeError?: string }>;
  /** A worktree git kept when its session was deleted, with git's reason; shown until dismissed. */
  worktreeKept?: { path: string; message: string };
}

async function attempt(run: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>): Promise<string | undefined> {
  try {
    const result = await run();
    if (!result.ok) return result.error.message;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export const useSessions = create<SessionsState>((set) => ({
  phase: "loading",
  sessions: [],
  async load() {
    try {
      const result = await window.radian.sessions.list();
      if (result.ok)
        set({ phase: "ready", ...result.data, error: undefined });
      else set({ phase: "failed", error: result.error.message });
    } catch (error) {
      set({ phase: "failed", error: String(error) });
    }
  },
  receive(list) {
    set({ phase: "ready", ...list, error: undefined });
  },
  rename(file, name) {
    return attempt(() => window.radian.sessions.rename({ file, name }));
  },
  async remove(file, removeWorktree) {
    let worktreeError: string | undefined;
    const error = await attempt(async () => {
      const result = await window.radian.sessions.delete({ file, ...(removeWorktree ? { removeWorktree } : {}) });
      if (result.ok) worktreeError = result.data.worktreeError;
      return result;
    });
    if (error !== undefined) return { error };
    // Dropped at once, so the row does not linger until the index notices the file is gone.
    set((s) => ({ sessions: s.sessions.filter((session) => session.file !== file) }));
    return { worktreeError };
  },
}));

export function sessionTitle(session: SessionSummary): string {
  return session.name ?? session.preview ?? "Untitled session";
}

/** Shows paths under the home directory as `~/…`. */
export function displayPath(path: string, home: string | undefined): string {
  if (!home) return path;
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** Sessions started without a folder each run in their own directory under `scratchRoot`. */
export function isScratch(cwd: string, scratchRoot: string | undefined): boolean {
  return !!scratchRoot && cwd.startsWith(`${scratchRoot}/`);
}

/** A project's short name: its folder name, or `~` for the home directory. */
export function projectLabel(cwd: string, home: string | undefined): string {
  const path = displayPath(cwd, home);
  return path === "~" ? "~" : (path.split("/").at(-1) ?? path);
}

/** The project a session belongs to: its folder, or the main checkout when it runs in a git worktree. */
export function projectFolder(session: Pick<SessionSummary, "cwd" | "worktree">): string {
  return session.worktree?.repoRoot ?? session.cwd;
}

/** Projects that have sessions, most recently used first, leaving out no-folder sessions. */
export function recentFolders(sessions: SessionSummary[], scratchRoot: string | undefined): string[] {
  return [...new Set(sessions.filter((s) => !isScratch(s.cwd, scratchRoot)).map(projectFolder))];
}
