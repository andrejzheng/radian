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

/** Folders that have sessions, most recently used first, leaving out no-folder sessions. */
export function recentFolders(sessions: SessionSummary[], scratchRoot: string | undefined): string[] {
  return [...new Set(sessions.map((s) => s.cwd).filter((cwd) => !isScratch(cwd, scratchRoot)))];
}
