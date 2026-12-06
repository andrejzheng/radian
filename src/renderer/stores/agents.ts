import { create } from "zustand";
import {
  MAX_PROMPT_IMAGE_LENGTH,
  MAX_PROMPT_IMAGES,
  PROMPT_IMAGE_TYPES,
  type AgentEventBatch,
  type AgentSnapshot,
  type CreatedWorktree,
  type ModelChoices,
  type PiCommand,
  type PromptImage,
  type QueuedMessages,
  type Result,
  type SessionStats,
  type SessionTree,
  type StartupDefaults,
  type StartupModel,
  type UiAnswer,
} from "../../shared/contracts";
import { fromSnapshot, reduce, type AgentView } from "../agents/reduce";
import { isScratch, recentFolders, useSessions } from "./sessions";
import { worktreeWanted } from "./worktrees";

/** Key of the New screen's draft and attachments in `drafts` and `attachments`; agent ids are UUIDs. */
export const NEW_DRAFT = "new";

const FOLDER_KEY = "radian.newSessionFolder";

/** The New screen's last chosen folder (`null` for No folder). A convenience only, so failures are ignored. */
function rememberedFolder(): string | null | undefined {
  try {
    const value = localStorage.getItem(FOLDER_KEY);
    return value === null ? undefined : (JSON.parse(value) as string | null);
  } catch {
    return undefined;
  }
}

function rememberFolder(cwd: string | null) {
  try {
    localStorage.setItem(FOLDER_KEY, JSON.stringify(cwd));
  } catch {
    // Not remembered; the default applies next time.
  }
}

/**
 * The model and thinking level the New screen will start with: the user's choice, else pi's
 * settings (a per-model level wins over the general one). `model` is undefined until the model list
 * has loaded, or when pi picks a model itself.
 */
export function newSessionModel(
  s: Pick<AgentsState, "startupDefaults" | "startupModels" | "newModel" | "newThinking">,
): { wanted?: { provider?: string; id: string }; model?: StartupModel; thinkingLevel?: string } {
  const wanted = s.newModel ?? s.startupDefaults?.model;
  const model = wanted && s.startupModels?.find((m) => m.id === wanted.id && (!wanted.provider || m.provider === wanted.provider));
  const key = model ? `${model.provider}/${model.id}` : wanted?.provider ? `${wanted.provider}/${wanted.id}` : undefined;
  const thinkingLevel = s.newThinking ?? (key ? s.startupDefaults?.modelThinkingLevels[key] : undefined) ?? s.startupDefaults?.thinkingLevel;
  return { wanted, model, thinkingLevel };
}

/** Where the New screen will start pi: the chosen folder, else the most recent project, else No folder (`null`). */
export function newSessionFolder(choice: string | null | undefined): string | null {
  if (choice !== undefined) return choice;
  const { sessions, scratchRoot } = useSessions.getState();
  return recentFolders(sessions, scratchRoot)[0] ?? null;
}

interface AgentsState {
  agents: Record<string, AgentView>;
  /** The agent shown in the conversation pane. */
  active?: string;
  /** Session file or folder being opened, for a loading state before the agent exists. */
  opening?: string;
  /**
   * The New screen's folder: a path, `null` for No folder, or undefined for the default
   * (see `newSessionFolder`). The New screen shows whenever no agent is active or opening.
   */
  newFolder?: string | null;
  /** pi's startup model and thinking level from its settings, for the New screen. */
  startupDefaults?: StartupDefaults;
  /** Models and commands a new session can use; loaded from pi on demand. */
  startupModels?: StartupModel[];
  startupCommands?: PiCommand[];
  /**
   * First messages that were not sent while the New screen held another draft. Kept apart with
   * their folders, so none is sent to another project by accident; the New screen offers them back.
   */
  unsent: { id: string; text: string; images: Attachment[]; folder: string | null }[];
  /**
   * The first message of a session started from New: `sending` until pi has taken it (the composer
   * is locked meanwhile), `unsent` if it was not. pi writes no session file before that message, so
   * an `unsent` one goes back to New when the user leaves.
   */
  firstMessage: Record<string, "sending" | "unsent" | undefined>;
  /** pi's `/` commands per agent (extension commands, prompt templates, skills). */
  commands: Record<string, PiCommand[] | undefined>;
  /** The composer picker opened by `/model` or `/thinking`, for the session or the New screen. */
  pickerOpen?: "model" | "thinking";
  /** The New screen's model and thinking level when the user changed them; otherwise pi's defaults apply. */
  newModel?: { provider: string; id: string };
  newThinking?: string;
  /** Last failure to open, create or command an agent. */
  error?: string;
  /** Worktrees made for sessions started here, per agent: what they branched from, for the header. */
  worktrees: Record<string, CreatedWorktree | undefined>;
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
  /** Shows the New screen, in `folder` when given (`null` for No folder). */
  startNew(folder?: string | null): void;
  chooseFolder(folder: string | null): void;
  loadStartupDefaults(): Promise<void>;
  loadStartupCatalog(): Promise<void>;
  loadCommands(agentId: string): Promise<void>;
  setSessionName(agentId: string, name: string): Promise<boolean>;
  openPicker(picker?: "model" | "thinking"): void;
  /** Picking a model drops a picked thinking level, so that model's own default applies. */
  chooseModel(provider: string, id: string): void;
  chooseThinking(level: string): void;
  /**
   * Starts pi in the New screen's folder and hands it the New screen's draft and images; the caller
   * sends them. Resolves to the new agent, or undefined (with the draft back on the New screen) if pi did not start.
   */
  startSession(): Promise<string | undefined>;
  /**
   * For a new session's first message that was not sent: pi writes no session without one, so if
   * the user has moved on, the draft goes back to the New screen instead of staying with an agent nobody can reopen.
   */
  recoverFirstMessage(agentId: string): void;
  /** Puts an unsent message on the New screen with its folder; only while the New draft is empty. */
  restoreUnsent(id: string): void;
  discardUnsent(id: string): void;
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

  const newDraftEmpty = (s: AgentsState) => !(s.drafts[NEW_DRAFT] ?? "").trim() && !s.attachments[NEW_DRAFT]?.length;

  /**
   * Puts an unsent first message back on the New screen with its folder. If the user has started
   * another message there since, it waits apart (`unsent`) instead of mixing into that one.
   */
  function returnToNew(text: string, images: Attachment[], folder: string | null) {
    if (!text.trim() && !images.length) return;
    set((s) =>
      newDraftEmpty(s)
        ? { drafts: { ...s.drafts, [NEW_DRAFT]: text }, attachments: { ...s.attachments, [NEW_DRAFT]: images }, newFolder: folder }
        : { unsent: [...s.unsent, { id: crypto.randomUUID(), text, images, folder }] },
    );
  }

  /** Moves a new session's unsent first message back to the New screen; pi wrote no session to reopen it from. */
  function rescue(agentId: string) {
    const { drafts, attachments, agents, firstMessage } = get();
    const view = agents[agentId];
    if (!view || firstMessage[agentId] !== "unsent") return;
    const cwd = view.cwd;
    returnToNew(drafts[agentId] ?? "", attachments[agentId] ?? [], isScratch(cwd, useSessions.getState().scratchRoot) ? null : cwd);
    set((s) => ({
      drafts: { ...s.drafts, [agentId]: "" },
      attachments: { ...s.attachments, [agentId]: [] },
      firstMessage: { ...s.firstMessage, [agentId]: undefined },
    }));
  }

  /** Before the conversation pane shows something else. */
  function leaveActive() {
    const { active } = get();
    if (active) rescue(active);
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
    worktrees: {},
    choices: {},
    commands: {},
    firstMessage: {},
    unsent: [],
    drafts: {},
    attachments: {},
    reading: {},
    queuedImages: {},
    stats: {},
    trees: {},
    editing: {},
    navigating: {},
    newFolder: rememberedFolder(),

    async open(file) {
      const ticket = ++selection;
      if (get().agents[get().active ?? ""]?.sessionFile !== file) leaveActive();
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

    startNew(folder) {
      ++selection;
      leaveActive();
      set({ active: undefined, opening: undefined, error: undefined });
      if (folder !== undefined) get().chooseFolder(folder);
    },

    chooseFolder(folder) {
      rememberFolder(folder);
      set({ newFolder: folder });
    },

    async loadStartupDefaults() {
      // Quietly: without settings the pickers show pi's automatic choice.
      const result = await window.radian.agents.startupDefaults().catch(() => undefined);
      if (result?.ok) set({ startupDefaults: result.data });
    },

    async loadStartupCatalog() {
      const result = await window.radian.agents.startupCatalog().catch(() => undefined);
      if (result?.ok) set({ startupModels: result.data.models, startupCommands: result.data.commands });
    },

    async loadCommands(agentId) {
      // Quietly: without the list the menu still offers Radian's own commands.
      const result = await window.radian.agents.commands({ agentId }).catch(() => undefined);
      if (result?.ok) set((s) => ({ commands: { ...s.commands, [agentId]: result.data } }));
    },

    async setSessionName(agentId, name) {
      return (await command(agentId, () => window.radian.agents.setSessionName({ agentId, name }))) !== undefined;
    },

    openPicker(picker) {
      set({ pickerOpen: picker });
    },

    chooseModel(provider, id) {
      set({ newModel: { provider, id }, newThinking: undefined });
    },

    chooseThinking(level) {
      set({ newThinking: level });
    },

    async startSession() {
      const ticket = ++selection;
      leaveActive();
      // Everything the session starts with is taken now; the New screen may change while pi starts.
      const { drafts, attachments, newFolder, newModel, newThinking } = get();
      const text = drafts[NEW_DRAFT] ?? "";
      const images = attachments[NEW_DRAFT] ?? [];
      const cwd = newSessionFolder(newFolder);
      const worktree = worktreeWanted(cwd);
      // Taken off the New screen now, so a New screen opened while pi starts begins empty.
      set((s) => ({
        opening: cwd ?? NEW_DRAFT,
        active: undefined,
        error: undefined,
        drafts: { ...s.drafts, [NEW_DRAFT]: "" },
        attachments: { ...s.attachments, [NEW_DRAFT]: [] },
      }));
      let snapshot: AgentSnapshot & { worktree?: CreatedWorktree };
      try {
        // Only the start of the message names the branch; the whole of it goes to pi.
        const hint = (await worktree) ? { worktree: { hint: text.slice(0, 200) } } : {};
        snapshot = unwrap(await window.radian.agents.create(cwd ? { cwd, ...hint } : {}));
      } catch (error) {
        returnToNew(text, images, cwd);
        if (ticket === selection) set({ opening: undefined, error: message(error) });
        return;
      }
      const { agentId } = snapshot;
      if (snapshot.worktree) set((s) => ({ worktrees: { ...s.worktrees, [agentId]: snapshot.worktree } }));
      // The draft becomes the new session's, so it is sent and cleared like any other.
      set((s) => ({ drafts: { ...s.drafts, [agentId]: text }, attachments: { ...s.attachments, [agentId]: images } }));
      // Shown before the chosen model is applied: an extension may ask the user something while
      // pi switches. `sending` keeps the composer from sending it with pi's default meanwhile.
      set((s) => ({ firstMessage: { ...s.firstMessage, [agentId]: "sending" } }));
      install(ticket, snapshot);
      if (!newModel && !newThinking) return agentId;
      let failed: string | undefined;
      try {
        const { agents } = window.radian;
        if (newModel) unwrap(await agents.setModel({ agentId, provider: newModel.provider, modelId: newModel.id }));
        if (newThinking) unwrap(await agents.setThinkingLevel({ agentId, level: newThinking }));
        const now = unwrap(await agents.models({ agentId }));
        set((s) => ({ choices: { ...s.choices, [agentId]: now } }));
      } catch (error) {
        failed = `Could not switch to the chosen model: ${message(error)}`;
      }
      if (!failed) return agentId;
      // Not sent with a model the user did not pick: the draft waits, on screen or back on New.
      if (get().active === agentId) set({ error: failed });
      get().recoverFirstMessage(agentId);
    },

    recoverFirstMessage(agentId) {
      if (get().firstMessage[agentId] === undefined) return;
      set((s) => ({ firstMessage: { ...s.firstMessage, [agentId]: "unsent" } }));
      // Still on screen: the error and the draft are both in front of the user, and leaving rescues it.
      if (get().active !== agentId) rescue(agentId);
    },

    restoreUnsent(id) {
      const entry = get().unsent.find((u) => u.id === id);
      if (!entry || !newDraftEmpty(get())) return;
      set((s) => ({
        unsent: s.unsent.filter((u) => u.id !== id),
        drafts: { ...s.drafts, [NEW_DRAFT]: entry.text },
        attachments: { ...s.attachments, [NEW_DRAFT]: entry.images },
        newFolder: entry.folder,
      }));
    },

    discardUnsent(id) {
      set((s) => ({ unsent: s.unsent.filter((u) => u.id !== id) }));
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
        // A reloaded pi may load different extensions (packages switched on or off); list its commands again.
        if (s.commands[batch.agentId] && batch.events.some((e) => e.type === "host_reloaded"))
          next.commands = { ...s.commands, [batch.agentId]: undefined };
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
      // pi has the message, so a session started from New is now saved like any other.
      if (get().firstMessage[agentId]) set((s) => ({ firstMessage: { ...s.firstMessage, [agentId]: undefined } }));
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
      if ((get().active ?? NEW_DRAFT) === agentId) set({ error: failed.length ? failed.join(". ") : undefined });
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
