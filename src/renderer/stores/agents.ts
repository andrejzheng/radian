import { create } from "zustand";
import type { AgentEventBatch, AgentSnapshot, ModelChoices, Result, UiAnswer } from "../../shared/contracts";
import { fromSnapshot, reduce, type AgentView } from "../agents/reduce";

interface AgentsState {
  agents: Record<string, AgentView>;
  /** The agent shown in the conversation pane. */
  active?: string;
  /** Session file or folder being opened, for a loading state before the agent exists. */
  opening?: string;
  /** Last failure to open, create or command an agent. */
  error?: string;
  choices: Record<string, ModelChoices | undefined>;
  /** Unsent composer text per agent, so a draft never follows the user into another session. */
  drafts: Record<string, string>;

  open(file: string): Promise<void>;
  create(): Promise<void>;
  receive(batch: AgentEventBatch): void;
  setDraft(agentId: string, text: string): void;
  prompt(agentId: string, message: string): Promise<boolean>;
  abort(agentId: string): Promise<void>;
  answerDialog(agentId: string, dialogId: string, answer: UiAnswer): Promise<void>;
  loadChoices(agentId: string): Promise<void>;
  setModel(agentId: string, provider: string, modelId: string): Promise<void>;
  setThinkingLevel(agentId: string, level: string): Promise<void>;
}

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

type AgentEvent = AgentEventBatch["events"][number];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const useAgents = create<AgentsState>((set, get) => {
  /** Every open, create or switch takes a ticket; only the latest one may change the selection. */
  let selection = 0;
  /**
   * Extension notifications and draft text sent while pi starts (from `session_start` hooks) arrive
   * before the snapshot that creates the view. The snapshot does not carry them, so keep them until then.
   * Other early events are already part of the snapshot and must not be applied twice.
   */
  const early = new Map<string, AgentEvent[]>();

  function apply(s: AgentsState, agentId: string, view: AgentView, events: AgentEvent[]): Partial<AgentsState> {
    // The draft lives in the store, not the view, so `setEditorText` is applied here.
    const editorText = events.findLast((e) => e.type === "host_ui_editor_text") as
      | Extract<AgentEvent, { type: "host_ui_editor_text" }>
      | undefined;
    return {
      agents: { ...s.agents, [agentId]: events.reduce((v, e) => reduce(v, e), view) },
      ...(editorText ? { drafts: { ...s.drafts, [agentId]: editorText.text } } : {}),
    };
  }

  function install(ticket: number, snapshot: AgentSnapshot) {
    const events = early.get(snapshot.agentId) ?? [];
    early.delete(snapshot.agentId);
    set((s) => ({
      ...apply(s, snapshot.agentId, fromSnapshot(snapshot), events),
      ...(ticket === selection ? { active: snapshot.agentId, opening: undefined } : {}),
    }));
  }

  /** Runs a command for one agent and records failures instead of throwing. */
  async function command<T>(agentId: string, run: () => Promise<Result<T>>): Promise<T | undefined> {
    try {
      const data = unwrap(await run());
      if (get().active === agentId) set({ error: undefined });
      return data;
    } catch (error) {
      if (get().active === agentId) set({ error: message(error) });
    }
  }

  return {
    agents: {},
    choices: {},
    drafts: {},

    async open(file) {
      const ticket = ++selection;
      const existing = Object.values(get().agents).find((a) => a.sessionFile === file && a.status !== "exited");
      if (existing) {
        set({ active: existing.agentId, opening: undefined, error: undefined });
        return;
      }
      set({ opening: file, active: undefined, error: undefined });
      try {
        install(ticket, unwrap(await window.radian.agents.open({ file })));
      } catch (error) {
        if (ticket === selection) set({ opening: undefined, error: message(error) });
      }
    },

    async create() {
      const ticket = ++selection;
      try {
        const cwd = unwrap(await window.radian.agents.pickDirectory());
        if (!cwd || ticket !== selection) return;
        set({ opening: cwd, active: undefined, error: undefined });
        install(ticket, unwrap(await window.radian.agents.create({ cwd })));
      } catch (error) {
        if (ticket === selection) set({ opening: undefined, error: message(error) });
      }
    },

    receive(batch) {
      const view = get().agents[batch.agentId];
      if (!view) {
        const kept = batch.events.filter((e) => e.type === "host_ui_notify" || e.type === "host_ui_editor_text");
        if (kept.length) early.set(batch.agentId, [...(early.get(batch.agentId) ?? []), ...kept]);
        return;
      }
      set((s) => apply(s, batch.agentId, s.agents[batch.agentId] ?? view, batch.events));
    },

    setDraft(agentId, text) {
      set((s) => ({ drafts: { ...s.drafts, [agentId]: text } }));
    },

    async prompt(agentId, text) {
      const view = get().agents[agentId];
      if (!view || view.status === "exited") return false;
      // pi rejects a plain prompt mid-run; steering delivers it after the current tool calls.
      const streamingBehavior = view.status === "running" ? "steer" : undefined;
      const result = await command(agentId, () =>
        window.radian.agents.prompt({ agentId, message: text, streamingBehavior }),
      );
      if (result === undefined) return false;
      // Clear only the text that was sent; the user may have kept typing meanwhile.
      if (get().drafts[agentId]?.trim() === text) get().setDraft(agentId, "");
      return true;
    },

    async abort(agentId) {
      await command(agentId, () => window.radian.agents.abort({ agentId }));
    },

    async answerDialog(agentId, dialogId, answer) {
      // A dialog that expired or whose run ended meanwhile is already gone; main reports why.
      await command(agentId, () => window.radian.agents.answerDialog({ agentId, dialogId, answer }));
    },

    async loadChoices(agentId) {
      const choices = await command(agentId, () => window.radian.agents.models({ agentId }));
      if (choices) set((s) => ({ choices: { ...s.choices, [agentId]: choices } }));
    },

    async setModel(agentId, provider, modelId) {
      if ((await command(agentId, () => window.radian.agents.setModel({ agentId, provider, modelId }))) !== undefined)
        await get().loadChoices(agentId);
    },

    async setThinkingLevel(agentId, level) {
      if ((await command(agentId, () => window.radian.agents.setThinkingLevel({ agentId, level }))) !== undefined)
        await get().loadChoices(agentId);
    },
  };
});

export function useActiveAgent(): AgentView | undefined {
  return useAgents((s) => (s.active ? s.agents[s.active] : undefined));
}
