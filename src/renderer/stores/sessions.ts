import { create } from "zustand";
import type { SessionList, SessionSummary } from "../../shared/contracts";

interface SessionsState {
  phase: "loading" | "ready" | "failed";
  root?: string;
  home?: string;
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
