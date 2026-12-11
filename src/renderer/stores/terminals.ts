import { create } from "zustand";
import { MAX_SHELL_TERMINALS } from "../../shared/contracts";

/** One terminal tab. Its shell starts when the tab mounts and ends when the tab is closed. */
export interface TerminalTab {
  /** Renderer-side key; the main process's terminal id is known only to the tab's component. */
  key: string;
  /** Working directory the shell starts in: the session's folder. */
  cwd: string;
  /** "Terminal", "Terminal 2", … within its session. */
  title: string;
  exited?: boolean;
}

/**
 * The session a tab belongs to: its session file, or the agent id until a new session has one.
 * A file outlives the agent (pi idles out and reopens under a new id), so tabs follow the session.
 */
export function terminalScope(view: { agentId: string; sessionFile?: string }): string {
  return view.sessionFile ?? view.agentId;
}

interface TerminalsState {
  tabs: Record<string, TerminalTab[]>;
  /** Selected tab per scope. */
  selected: Record<string, string | undefined>;
  /** Gives the scope a first tab when it has none. */
  ensureTab(scope: string, cwd: string): void;
  addTab(scope: string, cwd: string): void;
  closeTab(scope: string, key: string): void;
  select(scope: string, key: string): void;
  markExited(scope: string, key: string): void;
  /** A new session got its file: its tabs move from the agent id to the file. */
  rekey(from: string, to: string): void;
  /** Ends every shell of a session (it was deleted). */
  drop(scope: string): void;
}

let nextKey = 0;

export const useTerminals = create<TerminalsState>((set, get) => ({
  tabs: {},
  selected: {},

  ensureTab(scope, cwd) {
    if (!get().tabs[scope]?.length) get().addTab(scope, cwd);
  },

  addTab(scope, cwd) {
    const all = Object.values(get().tabs).reduce((n, list) => n + list.length, 0);
    if (all >= MAX_SHELL_TERMINALS) return;
    const list = get().tabs[scope] ?? [];
    const taken = new Set(list.map((t) => t.title));
    let title = "Terminal";
    for (let n = 2; taken.has(title); n++) title = `Terminal ${n}`;
    const tab: TerminalTab = { key: `t${++nextKey}`, cwd, title };
    set((s) => ({
      tabs: { ...s.tabs, [scope]: [...list, tab] },
      selected: { ...s.selected, [scope]: tab.key },
    }));
  },

  closeTab(scope, key) {
    const list = get().tabs[scope] ?? [];
    const index = list.findIndex((t) => t.key === key);
    if (index < 0) return;
    const rest = list.filter((t) => t.key !== key);
    const selected = get().selected[scope] === key ? (rest[index] ?? rest[index - 1])?.key : get().selected[scope];
    set((s) => ({
      tabs: { ...s.tabs, [scope]: rest },
      selected: { ...s.selected, [scope]: selected },
    }));
  },

  select(scope, key) {
    set((s) => ({ selected: { ...s.selected, [scope]: key } }));
  },

  markExited(scope, key) {
    set((s) => ({
      tabs: { ...s.tabs, [scope]: (s.tabs[scope] ?? []).map((t) => (t.key === key ? { ...t, exited: true } : t)) },
    }));
  },

  rekey(from, to) {
    const moving = get().tabs[from];
    if (!moving || from === to) return;
    set((s) => {
      const { [from]: _tabs, ...tabs } = s.tabs;
      const { [from]: selected, ...rest } = s.selected;
      return { tabs: { ...tabs, [to]: [...(tabs[to] ?? []), ...moving] }, selected: { ...rest, [to]: rest[to] ?? selected } };
    });
  },

  drop(scope) {
    set((s) => {
      const { [scope]: _tabs, ...tabs } = s.tabs;
      const { [scope]: _selected, ...selected } = s.selected;
      return { tabs, selected };
    });
  },
}));
