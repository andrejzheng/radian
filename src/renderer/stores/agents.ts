import { create } from "zustand";
import {
  MAX_PROMPT_IMAGE_LENGTH,
  MAX_PROMPT_IMAGES,
  PROMPT_IMAGE_TYPES,
  type AgentEventBatch,
  type AgentSnapshot,
  type ModelChoices,
  type PromptImage,
  type QueuedMessages,
  type Result,
  type SessionStats,
  type SessionTree,
  type UiAnswer,
} from "../../shared/contracts";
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
  /** Images attached to the unsent draft, per agent. */
  attachments: Record<string, Attachment[]>;
  /** Images still being read from disk, per agent; sending waits for them. */
  reading: Record<string, number>;
  /**
   * Images of messages pi has queued. pi's queue only returns text, so Radian keeps the images to
   * put them back into the draft when the queue is taken back (Edit or Stop).
   */
  queuedImages: Record<string, { text: string; attachments: Attachment[] }[]>;
  /** Latest `get_session_stats` per agent. */
  stats: Record<string, SessionStats | undefined>;
  /** Latest session tree per agent and the view's branch revision it was read at. */
  trees: Record<string, { tree: SessionTree; revision: number } | undefined>;
  /** Set while the user is editing an earlier message: where Cancel returns to. */
  editing: Record<string, { returnTo: string; text: string; imageIds: string[] } | undefined>;

  open(file: string): Promise<void>;
  create(): Promise<void>;
  receive(batch: AgentEventBatch): void;
  setDraft(agentId: string, text: string): void;
  /** While running, steers by default; `followUp` waits until the run finishes. */
  prompt(agentId: string, message: string, behavior?: "steer" | "followUp"): Promise<boolean>;
  attach(agentId: string, files: File[]): Promise<void>;
  detach(agentId: string, attachmentId: string): void;
  abort(agentId: string): Promise<void>;
  /** Takes queued messages back into the draft for editing. */
  dequeue(agentId: string): Promise<void>;
  loadStats(agentId: string): Promise<void>;
  loadTree(agentId: string): Promise<void>;
  /**
   * Moves the active branch. A user message comes back into the draft for editing. With `summarize`,
   * pi first summarizes the branch being left (a model call). Resolves to whether it moved.
   */
  navigate(agentId: string, targetId: string, options?: { summarize?: boolean; instructions?: string }): Promise<boolean>;
  /** Agents whose branch is being switched, which can take a while with a summary. */
  navigating: Record<string, boolean>;
  /** Leaves an edit unsent and returns to the branch the user was on. */
  cancelEdit(agentId: string): Promise<void>;
  compact(agentId: string, instructions?: string): Promise<boolean>;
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

export interface Attachment extends PromptImage {
  id: string;
  name: string;
}

/** Raw bytes that still fit in MAX_PROMPT_IMAGE_LENGTH once base64-encoded. */
const MAX_IMAGE_BYTES = Math.floor(MAX_PROMPT_IMAGE_LENGTH / 4) * 3;

/** Why a file cannot be attached, checked before reading it so a large selection never loads at all. */
function rejectReason(file: File): string | undefined {
  if (!PROMPT_IMAGE_TYPES.includes(file.type as PromptImage["mimeType"]))
    return `${file.name || "This file"} is not a PNG, JPEG, GIF or WebP image`;
  if (file.size > MAX_IMAGE_BYTES) return `${file.name || "The image"} is too large`;
}

function readImage(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.onload = () => {
      const data = String(reader.result).replace(/^data:[^,]*,/, "");
      if (data.length > MAX_PROMPT_IMAGE_LENGTH) return reject(new Error(`${file.name || "The image"} is too large`));
      resolve({ id: crypto.randomUUID(), name: file.name, data, mimeType: file.type as PromptImage["mimeType"] });
    };
    reader.readAsDataURL(file);
  });
}

/** Queued text goes back in front of whatever the user is typing, oldest first. */
function restoreDraft(draft: string, { steering, followUp }: QueuedMessages): string {
  return [...steering, ...followUp, draft].filter((text) => text.trim()).join("\n\n");
}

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

  /** Puts queued text (and the images Radian kept for it) back in front of the draft. */
  function restore(agentId: string, queued: QueuedMessages) {
    const texts = [...queued.steering, ...queued.followUp];
    set((s) => {
      const kept = [...(s.queuedImages[agentId] ?? [])];
      const images: Attachment[] = [];
      for (const text of texts) {
        const i = kept.findIndex((entry) => entry.text === text);
        if (i !== -1) images.push(...kept.splice(i, 1)[0].attachments);
      }
      return {
        drafts: { ...s.drafts, [agentId]: restoreDraft(s.drafts[agentId] ?? "", queued) },
        attachments: { ...s.attachments, [agentId]: [...images, ...(s.attachments[agentId] ?? [])] },
        queuedImages: { ...s.queuedImages, [agentId]: kept },
      };
    });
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
    attachments: {},
    reading: {},
    queuedImages: {},
    stats: {},
    trees: {},
    editing: {},
    navigating: {},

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
      set((s) => {
        const next = apply(s, batch.agentId, s.agents[batch.agentId] ?? view, batch.events);
        // A run sends the edit (or pi was reloaded under it); either way there is nothing to cancel.
        if (s.editing[batch.agentId] && batch.events.some((e) => e.type === "agent_start" || e.type === "host_reloaded"))
          next.editing = { ...s.editing, [batch.agentId]: undefined };
        const kept = s.queuedImages[batch.agentId];
        // Once a run settles, pi has delivered whatever is no longer queued; drop those images.
        if (!kept?.length || !batch.events.some((e) => e.type === "agent_settled")) return next;
        const { steering, followUp } = next.agents![batch.agentId].queue;
        const still = kept.filter((entry) => steering.includes(entry.text) || followUp.includes(entry.text));
        return { ...next, queuedImages: { ...s.queuedImages, [batch.agentId]: still } };
      });
    },

    setDraft(agentId, text) {
      set((s) => ({ drafts: { ...s.drafts, [agentId]: text } }));
    },

    async prompt(agentId, text, behavior) {
      const view = get().agents[agentId];
      if (!view || view.status === "exited") return false;
      const sent = get().attachments[agentId] ?? [];
      // pi rejects a plain prompt mid-run and ignores streamingBehavior when idle. Always sending it
      // covers the moment right after a send, before this view has heard that pi started running.
      const streamingBehavior = behavior ?? "steer";
      const images = sent.length ? sent.map(({ data, mimeType }) => ({ data, mimeType })) : undefined;
      const result = await command(agentId, () =>
        window.radian.agents.prompt({ agentId, message: text, streamingBehavior, images }),
      );
      if (result === undefined) return false;
      // Clear only what was sent; the user may have kept typing or attaching meanwhile.
      if (get().drafts[agentId]?.trim() === text) get().setDraft(agentId, "");
      set((s) => ({
        attachments: { ...s.attachments, [agentId]: (s.attachments[agentId] ?? []).filter((a) => !sent.includes(a)) },
        ...(result.disposition === "queued" && sent.length
          ? { queuedImages: { ...s.queuedImages, [agentId]: [...(s.queuedImages[agentId] ?? []), { text, attachments: sent }] } }
          : {}),
      }));
      return true;
    },

    async attach(agentId, files) {
      const failed: string[] = [];
      const accepted = files.filter((file) => {
        const reason = rejectReason(file);
        if (reason) failed.push(reason);
        return !reason;
      });
      // Reserve slots before reading, counting reads still in flight.
      const s = get();
      const free = Math.max(0, MAX_PROMPT_IMAGES - (s.attachments[agentId]?.length ?? 0) - (s.reading[agentId] ?? 0));
      const toRead = accepted.slice(0, free);
      if (accepted.length > toRead.length) failed.push(`A message can carry at most ${MAX_PROMPT_IMAGES} images`);
      const count = (delta: number) =>
        set((s) => ({ reading: { ...s.reading, [agentId]: (s.reading[agentId] ?? 0) + delta } }));
      count(toRead.length);
      const results = await Promise.allSettled(toRead.map(readImage));
      const added = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      failed.push(...results.flatMap((r) => (r.status === "rejected" ? [message(r.reason)] : [])));
      set((s) => ({
        attachments: { ...s.attachments, [agentId]: [...(s.attachments[agentId] ?? []), ...added] },
        reading: { ...s.reading, [agentId]: (s.reading[agentId] ?? 0) - toRead.length },
      }));
      if (get().active === agentId) set({ error: failed.length ? failed.join(". ") : undefined });
    },

    detach(agentId, attachmentId) {
      set((s) => ({
        attachments: { ...s.attachments, [agentId]: (s.attachments[agentId] ?? []).filter((a) => a.id !== attachmentId) },
      }));
    },

    async abort(agentId) {
      const stopped = await command(agentId, () => window.radian.agents.abort({ agentId }));
      if (!stopped) return;
      restore(agentId, stopped.queued);
      if (stopped.error && get().active === agentId) set({ error: `pi did not stop: ${stopped.error}` });
    },

    async loadStats(agentId) {
      // Quietly: the panel keeps the last figures if pi is busy or gone.
      const result = await window.radian.agents.stats({ agentId }).catch(() => undefined);
      if (result?.ok) set((s) => ({ stats: { ...s.stats, [agentId]: result.data } }));
    },

    async loadTree(agentId) {
      // Tag the tree with the branch it was read for; a move while reading makes it stale.
      const revision = get().agents[agentId]?.branchRevision ?? 0;
      const result = await window.radian.agents.tree({ agentId }).catch(() => undefined);
      if (result?.ok) set((s) => ({ trees: { ...s.trees, [agentId]: { tree: result.data, revision } } }));
    },

    async navigate(agentId, targetId, options) {
      const from = get().trees[agentId]?.tree.leafId ?? undefined;
      const wasEditing = get().editing[agentId];
      set((s) => ({ navigating: { ...s.navigating, [agentId]: true } }));
      const moved = await command(agentId, () =>
        window.radian.agents.navigate({ agentId, targetId, ...options }),
      ).finally(() => set((s) => ({ navigating: { ...s.navigating, [agentId]: false } })));
      if (!moved) return false;
      if (moved.editorText !== undefined) {
        // Like the pi terminal app: the message comes back into the composer, ahead of any draft.
        const draft = get().drafts[agentId] ?? "";
        const images: Attachment[] = (moved.editorImages ?? []).map((image, i) => ({
          ...image, id: crypto.randomUUID(), name: `image-${i + 1}`,
        }));
        set((s) => ({
          drafts: { ...s.drafts, [agentId]: [moved.editorText, draft].filter((text) => text?.trim()).join("\n\n") },
          attachments: { ...s.attachments, [agentId]: [...images, ...(s.attachments[agentId] ?? [])] },
          // Keep the first place the user left, so Cancel undoes a chain of edits.
          editing: {
            ...s.editing,
            [agentId]: from
              ? { returnTo: wasEditing?.returnTo ?? from, text: moved.editorText ?? "", imageIds: images.map((a) => a.id) }
              : undefined,
          },
        }));
      } else {
        set((s) => ({ editing: { ...s.editing, [agentId]: undefined } }));
      }
      return true;
    },

    async cancelEdit(agentId) {
      const editing = get().editing[agentId];
      if (!editing) return;
      set((s) => ({ editing: { ...s.editing, [agentId]: undefined } }));
      const moved = await command(agentId, () => window.radian.agents.navigate({ agentId, targetId: editing.returnTo }));
      if (moved === undefined) return;
      // Take back what the edit put in the composer, unless the user changed it.
      if (get().drafts[agentId]?.trim() === editing.text.trim()) {
        set((s) => ({
          drafts: { ...s.drafts, [agentId]: "" },
          attachments: {
            ...s.attachments,
            [agentId]: (s.attachments[agentId] ?? []).filter((a) => !editing.imageIds.includes(a.id)),
          },
        }));
      }
    },

    async compact(agentId, instructions) {
      const result = await window.radian.agents.compact({ agentId, instructions });
      if (!result.ok) {
        // A failure pi reported through compaction_end is already in the conversation.
        const shown = get().agents[agentId]?.notice?.text.includes(result.error.message);
        if (get().active === agentId) set({ error: shown ? undefined : result.error.message });
        return false;
      }
      if (get().active === agentId) set({ error: undefined });
      await get().loadStats(agentId);
      return true;
    },

    async dequeue(agentId) {
      const queued = await command(agentId, () => window.radian.agents.dequeue({ agentId }));
      if (queued) restore(agentId, queued);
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
