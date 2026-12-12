import type { AgentMessage, PiEvent, PiModel } from "./pi";

/**
 * Oldest pi release Radian supports. Checked with `pnpm probe:pi` (scripts/probe-pi.mjs), which runs
 * every RPC feature Radian uses against a given pi; 1.0.0 passes all of them.
 */
export const MIN_PI_VERSION = "1.0.0";
/** `pi auth login`, which signing in from Radian runs, arrived in pi 1.5.1. */
export const MIN_LOGIN_PI_VERSION = "1.5.1";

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
  /**
   * Set when `cwd` is a linked git worktree (its `.git` is a file pointing into `<repo>/.git/worktrees/`),
   * whoever made it: Radian, Claude Code or the user. Read from files only, no git process.
   */
  worktree?: WorktreeLink;
}

export interface WorktreeLink {
  /** The main checkout the worktree belongs to; sessions group under it. */
  repoRoot: string;
  /** Checked-out branch without `refs/heads/`; absent when HEAD is detached. */
  branch?: string;
}

/** Folder Radian puts the worktrees it makes in, relative to the main checkout, like Claude Code's `.claude/worktrees`. */
export const WORKTREE_DIR = ".radian/worktrees";
/** Prefix of the branches Radian makes for its worktrees. */
export const WORKTREE_BRANCH_PREFIX = "radian/";

/** A folder inside a git repository, as the New screen needs it to offer a worktree. */
export interface GitRepoInfo {
  /** The main checkout, also when the folder is itself a linked worktree. */
  repoRoot: string;
  /** `origin`'s default branch (from `refs/remotes/origin/HEAD`), without `origin/`; absent without one. */
  defaultBranch?: string;
}

/** The worktree Radian made for a new session. */
export interface CreatedWorktree {
  path: string;
  branch: string;
  /** What it was branched from: `origin/<default>` after a fetch, else `HEAD` of the main checkout. */
  base: string;
  /** Why it fell back to `HEAD` (no origin, fetch failed or timed out); absent when it used origin. */
  fallbackReason?: string;
}

export interface SessionList {
  /** Directory that was scanned. */
  root: string;
  /** The user's home directory, so paths can be shown relative to `~`. */
  home: string;
  /** Where sessions started without a folder get their own directory; these group as "No folder". */
  scratchRoot: string;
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
  /** Extension UI state pi has pushed so far; empty for a freshly started process. */
  ui: ExtensionUi;
}

/** A blocking extension dialog (`ctx.ui.select/confirm/input/editor`) pi is waiting on. */
export type UiDialog = {
  id: string;
  title: string;
  /** Epoch ms when pi gives up and resolves with its default; absent when pi waits indefinitely (no or zero timeout). */
  deadline?: number;
} & (
  | { method: "select"; options: string[] }
  | { method: "confirm"; message?: string }
  | { method: "input"; placeholder?: string }
  | { method: "editor"; prefill?: string }
);

/** The reply for one dialog. `value` answers select/input/editor, `confirmed` answers confirm. */
export type UiAnswer = { value: string } | { confirmed: boolean } | { cancelled: true };

export interface UiWidget {
  lines: string[];
  placement: "aboveEditor" | "belowEditor";
}

export interface ExtensionUi {
  /** Pending dialogs, oldest first. */
  dialogs: UiDialog[];
  /** `ctx.ui.setStatus` entries by extension key. */
  statuses: Record<string, string>;
  /** `ctx.ui.setWidget` text blocks by extension key. */
  widgets: Record<string, UiWidget>;
}

/** Why a pending dialog stopped waiting. */
export type UiDialogClosedReason =
  /** Answered or dismissed from Radian. */
  | "answered"
  /** Its `timeout` passed; pi resolved it with its default value. */
  | "expired"
  /** The user stopped the run; Radian cancelled every pending dialog along with it. */
  | "aborted";

export interface ModelChoices {
  models: PiModel[];
  current?: PiModel;
  thinkingLevel?: string;
  /** Levels the current model supports (`get_available_thinking_levels`). */
  thinkingLevels: string[];
}

/** The model and thinking level a new session starts with, read from pi's user settings without starting pi. */
export interface StartupDefaults {
  /** Absent when settings name no model and pi picks one; `provider` may be left out too. */
  model?: { provider?: string; id: string };
  thinkingLevel: string;
  /** Per-model startup thinking levels keyed by `provider/id`, which win over `thinkingLevel`. */
  modelThinkingLevels: Record<string, string>;
}

/** A model a new session can start with, with the thinking levels pi offers for it (none without reasoning). */
export interface StartupModel extends PiModel {
  thinkingLevels: string[];
}

/** A command pi runs when a prompt starts with `/name` (`get_commands`): extension commands, prompt templates and skills. */
export interface PiCommand {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
}

/** What a new session can use before pi runs for it: its models and the commands pi would offer. */
export interface StartupCatalog {
  models: StartupModel[];
  commands: PiCommand[];
}

/** A file or folder offered for `@`, as pi's editor would show it. */
export interface FileSuggestion {
  /** Relative to the session's folder, or as typed (`~/…`, `/…`) for a search inside another directory. */
  path: string;
  isDirectory: boolean;
}

/** An image sent with a prompt; pi resizes it to what the model accepts. */
export interface PromptImage {
  /** Base64 without a data: prefix. */
  data: string;
  mimeType: PromptImageType;
}

export const PROMPT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type PromptImageType = (typeof PROMPT_IMAGE_TYPES)[number];
export const MAX_PROMPT_IMAGES = 10;
/** Per image, in base64 characters (about 15 MB of image data). */
export const MAX_PROMPT_IMAGE_LENGTH = 20 * 1024 * 1024;

/**
 * Text of messages pi had queued. Images attached to queued messages are not returned by pi,
 * so they are lost when a queue is taken back.
 */
export interface QueuedMessages {
  steering: string[];
  followUp: string[];
}

export interface SessionStats {
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  /** Across the whole session, including compaction and branch summaries. */
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  /** In the provider's currency units (usually USD). */
  cost: number;
  /**
   * The context pi would send next. Absent without a model; `tokens` and `percent` are null right
   * after compaction until the next reply reports real usage.
   */
  context?: {
    tokens: number | null;
    window: number;
    percent: number | null;
    /**
     * Where pi compacts on its own: `window - reserveTokens` for the session's model, read from pi's
     * user settings. Absent when pi's automatic compaction is off.
     */
    autoCompactAt?: number;
    /**
     * A newer auto-compact setting is saved but this pi still runs with the old one; it applies when
     * Radian restarts pi, right away when idle or after the current run.
     */
    autoCompactPending?: true;
  };
}

/**
 * When pi compacts automatically, for every model (like Claude Code's `/autocompact` and
 * `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`). `auto` leaves pi's own threshold. `window` treats the context
 * window as at most `tokens`; `percent` compacts at that share of the model's window. Either one only
 * ever makes pi compact earlier than it would on its own.
 */
export type AutoCompactSetting = { kind: "auto" } | { kind: "window"; tokens: number } | { kind: "percent"; percent: number };

/** Accepted ranges, checked in the main process. */
export const AUTO_COMPACT_WINDOW_RANGE = { min: 100_000, max: 1_000_000 } as const;
export const AUTO_COMPACT_PERCENT_RANGE = { min: 10, max: 100 } as const;

export interface CompactResult {
  tokensBefore: number;
  /** pi's estimate for the rebuilt context, not a provider count. */
  estimatedTokensAfter?: number;
}

/** What comes back into the composer when navigation rewinds to before a message. */
export interface NavigateResult {
  editorText?: string;
  editorImages?: PromptImage[];
}

/** One session entry, reduced to what a tree view needs. */
export interface TreeEntry {
  id: string;
  parentId: string | null;
  kind: "user" | "assistant" | "tool" | "custom" | "branchSummary" | "compaction" | "other";
  /** Text, whitespace collapsed, at most 200 characters: user, assistant, custom and summary entries. */
  preview?: string;
  /** True when a user or custom message also carried images. */
  hasImages?: boolean;
  /** ISO 8601. */
  timestamp: string;
  /** Label pi attached to the entry, if any. */
  label?: string;
}

export interface SessionTree {
  /** Current position; null for an empty session. */
  leafId: string | null;
  /** In append order, so every parent comes before its children. */
  entries: TreeEntry[];
}

/** A provider pi can sign in to, as `pi auth login` sees it. */
export interface LoginProvider {
  id: string;
  name: string;
  /** "account" signs in with the provider (browser, device code); "apiKey" asks for a key. */
  methods: ("account" | "apiKey")[];
  /** Whether pi already has working credentials for it, and where they come from. */
  configured: boolean;
  source?: string;
}

/** How `pi auth login` signs in: "noBrowser" passes `--no-browser` (device code or copy-code). */
export type LoginMethod = "account" | "noBrowser" | "apiKey";

/** Output of the login terminal, pushed from main. */
/** Output of a pseudo-terminal (login or shell), batched by main. */
export type TerminalEvent =
  | { type: "data"; terminalId: string; data: string }
  /** For a login, `exitCode` 0 means pi saved the credentials. `null` when ended by a signal. */
  | { type: "exit"; terminalId: string; exitCode: number | null };

/** Most shell terminals open at once. */
export const MAX_SHELL_TERMINALS = 16;

/** What Stop took back from pi's queue, also when the abort itself then failed. */
export interface StopResult {
  queued: QueuedMessages;
  /** Set when the queue was cleared but pi did not acknowledge the abort. */
  error?: string;
}

/** What a pi package (or a resource outside any package) contributes. */
export type PackageResourceType = "extension" | "skill" | "prompt" | "theme";

export interface PackageResource {
  type: PackageResourceType;
  /** Absolute path pi resolved. */
  path: string;
  /** Whether pi loads it under the current settings. */
  enabled: boolean;
}

/** A package in pi's user settings (`packages`), as pi itself resolves it. */
export interface InstalledPackage {
  /** The source exactly as written in settings, e.g. `npm:pi-web-access`; the key for every package command. */
  source: string;
  /** Where pi installed it; absent when the install failed or the source is a missing local path. */
  installedPath?: string;
  /** From the package's package.json. */
  name?: string;
  version?: string;
  description?: string;
  /** True when pi loads at least one of its resources. */
  enabled: boolean;
  /**
   * The settings entry narrows what loads (object form with filters) without switching everything
   * off, as `pi config` does for single resources. Enabling the whole package drops those filters.
   */
  partial: boolean;
  resources: PackageResource[];
  /**
   * False for a package that is a single extension file: pi loads it directly and ignores resource
   * filters, so it can only be removed.
   */
  toggleable: boolean;
}

/** pi's user-level packages and resources, resolved without installing anything. */
export interface PackageListing {
  packages: InstalledPackage[];
  /** Resources configured or discovered outside packages (`~/.pi/agent/extensions`, `extensions` setting). Shown only. */
  local: PackageResource[];
  /** Configured packages pi could not resolve because they are not installed. */
  installFailures: { source: string; message: string }[];
}

/** A user package with a newer release, by pi's own check (npm and git sources; local and pinned ones never). */
export interface PackageUpdate {
  source: string;
  /** The npm version an update installs, when pi can say; git packages have none. */
  latest?: string;
}

/** A package in the pi package gallery (npm packages with the `pi-package` keyword). */
export interface MarketPackage {
  /** npm package name; installs as `npm:<name>`. */
  name: string;
  version: string;
  description?: string;
  publisher?: string;
  monthlyDownloads?: number;
  /** ISO 8601, latest publish. */
  updated: string;
  npmUrl: string;
  repositoryUrl?: string;
}

export interface MarketPage {
  total: number;
  items: MarketPackage[];
  /** Offset of the next page in npm's results; entries Radian skipped still count. */
  next: number;
}

/** Results per market page. */
export const MARKET_PAGE_SIZE = 50;

/** Host-level changes Radian adds next to pi's own session events. */
export type HostEvent =
  | { type: "host_status"; status: AgentStatus; exitReason?: string }
  /** get_state changed: session file, name, model or thinking level. */
  | { type: "host_state"; sessionFile?: string; sessionName?: string; model?: PiModel; thinkingLevel?: string }
  /** An extension is waiting for the user to answer a dialog. */
  | { type: "host_dialog_opened"; dialog: UiDialog }
  | { type: "host_dialog_closed"; id: string; reason: UiDialogClosedReason }
  /** `ctx.ui.notify`. */
  | { type: "host_ui_notify"; message: string; level: "info" | "warning" | "error" }
  /** `ctx.ui.setStatus`; no text clears the key. */
  | { type: "host_ui_status"; key: string; text?: string }
  /** `ctx.ui.setWidget`; no widget clears the key. */
  | { type: "host_ui_widget"; key: string; widget?: UiWidget }
  /** `ctx.ui.setEditorText`: replace the composer draft. */
  | { type: "host_ui_editor_text"; text: string }
  /**
   * Another writer (usually the pi terminal app) appended entries this agent's pi does not know.
   * `reloadPending` is true while a run is still going; Radian reloads once it settles.
   */
  | { type: "host_external_change"; reloadPending: boolean }
  /** The active branch moved (navigate); replaces the conversation. */
  | { type: "host_navigated"; messages: AgentMessage[]; leafId: string | null }
  /**
   * pi was restarted on the same session file; replaces the conversation. `external`: to pick up
   * changes made outside Radian. `settings`: to pick up pi settings Radian wrote (auto-compact).
   */
  | {
      type: "host_reloaded";
      reason: "external" | "settings";
      snapshot: Omit<AgentSnapshot, "agentId" | "cwd">;
    };

/** Events for one agent, in order. Main batches them to keep IPC traffic low. */
export interface AgentEventBatch {
  agentId: string;
  events: (PiEvent | HostEvent)[];
}

export const IPC = {
  piStatus: "pi:status",
  piNewerVersion: "pi:newer-version",
  piUpdate: "pi:update",
  sessionsList: "sessions:list",
  sessionsRename: "sessions:rename",
  sessionsDelete: "sessions:delete",
  filesSearch: "files:search",
  /** Main → renderer push carrying a full SessionList. */
  sessionsChanged: "sessions:changed",
  agentsOpen: "agents:open",
  agentsCreate: "agents:create",
  agentsPickDirectory: "agents:pick-directory",
  agentsPrompt: "agents:prompt",
  agentsAbort: "agents:abort",
  agentsDequeue: "agents:dequeue",
  agentsTree: "agents:tree",
  agentsNavigate: "agents:navigate",
  agentsStats: "agents:stats",
  agentsCompact: "agents:compact",
  agentsModels: "agents:models",
  agentsStartupDefaults: "agents:startup-defaults",
  agentsStartupCatalog: "agents:startup-catalog",
  agentsCommands: "agents:commands",
  agentsSetSessionName: "agents:set-session-name",
  agentsSetModel: "agents:set-model",
  agentsSetThinkingLevel: "agents:set-thinking-level",
  agentsAnswerDialog: "agents:answer-dialog",
  agentsClose: "agents:close",
  loginProviders: "login:providers",
  loginStart: "login:start",
  loginWrite: "login:write",
  loginResize: "login:resize",
  loginStop: "login:stop",
  /** Main → renderer push carrying a TerminalEvent. */
  loginTerminal: "login:terminal",
  /** Main → renderer push carrying an AgentEventBatch. */
  agentsEvents: "agents:events",
  settingsAutoCompact: "settings:auto-compact",
  settingsSetAutoCompact: "settings:set-auto-compact",
  packagesList: "packages:list",
  packagesSetEnabled: "packages:set-enabled",
  packagesInstall: "packages:install",
  packagesRemove: "packages:remove",
  packagesUpdates: "packages:updates",
  packagesUpdate: "packages:update",
  packagesUpdateAll: "packages:update-all",
  marketSearch: "market:search",
  terminalsCreate: "terminals:create",
  terminalsWrite: "terminals:write",
  terminalsResize: "terminals:resize",
  terminalsClose: "terminals:close",
  /** Main → renderer push carrying a TerminalEvent for a shell terminal. */
  terminalsEvent: "terminals:event",
  gitInspect: "git:inspect",
} as const;

export interface RadianApi {
  /** `process.platform`: lays out the title bar around the OS window controls. */
  platform: string;
  pi: {
    status(): Promise<Result<PiStatus>>;
    /**
     * pi's status now, and the latest pi release when it is newer than that pi, else null (as pi's own
     * check).
     */
    newerVersion(): Promise<Result<{ status: PiStatus; newer: string | null }>>;
    /**
     * Runs `pi update --self`; when a newer pi is then found, open sessions restart on it between turns.
     * Resolves to pi's status afterwards; a failure carries pi's explanation.
     */
    update(): Promise<Result<PiStatus>>;
  };
  /**
   * Signing in runs pi's own `pi auth login <provider>` in a terminal Radian shows: pi has no login over
   * RPC and its login needs a real terminal. Radian never sees or stores the credentials.
   */
  login: {
    providers(): Promise<Result<LoginProvider[]>>;
    /** Starts `pi auth login <provider>` (with `--api-key` or `--no-browser` per method) in a pseudo-terminal. */
    start(input: { provider: string; method: LoginMethod; cols: number; rows: number }): Promise<Result<{ terminalId: string }>>;
    write(input: { terminalId: string; data: string }): Promise<Result<null>>;
    resize(input: { terminalId: string; cols: number; rows: number }): Promise<Result<null>>;
    /** Ends the login process if it is still running. */
    stop(input: { terminalId: string }): Promise<Result<null>>;
    /** Returns an unsubscribe function. */
    onTerminal(callback: (event: TerminalEvent) => void): () => void;
  };
  /**
   * The built-in terminal: the user's login shell (`$SHELL -l`) in a pseudo-terminal. Shells live
   * until closed, their process exits, the window goes away or Radian quits; pi idling out does not end them.
   */
  terminals: {
    /** `cwd` must be the working directory of a listed session or an open agent. At most MAX_SHELL_TERMINALS at once. */
    create(input: { cwd: string; cols: number; rows: number }): Promise<Result<{ terminalId: string }>>;
    write(input: { terminalId: string; data: string }): Promise<Result<null>>;
    resize(input: { terminalId: string; cols: number; rows: number }): Promise<Result<null>>;
    /** Ends the shell if it is still running; unknown ids are ignored. */
    close(input: { terminalId: string }): Promise<Result<null>>;
    /** Returns an unsubscribe function. */
    onEvent(callback: (event: TerminalEvent) => void): () => void;
  };
  git: {
    /** The repository `cwd` is in, or `null` when it is not in one (or git is not installed). */
    inspect(input: { cwd: string }): Promise<Result<GitRepoInfo | null>>;
  };
  files: {
    /** `@` suggestions in a folder; fails when no `fd` is installed (pi installs one on first run). */
    search(input: { cwd: string; query: string }): Promise<Result<FileSuggestion[]>>;
  };
  sessions: {
    list(): Promise<Result<SessionList>>;
    /** Names a saved session, whether or not pi has it open. */
    rename(input: { file: string; name: string }): Promise<Result<null>>;
    /**
     * Closes the session if pi has it open and moves its file to the system Trash. With `removeWorktree`,
     * then runs `git worktree remove` (never forced; the branch stays) on its folder, only when that is a
     * worktree under WORKTREE_DIR and no other listed session uses it. A failure there does not undo the
     * delete: it comes back as `worktreeError` with git's message.
     */
    delete(input: { file: string; removeWorktree?: boolean }): Promise<Result<{ worktreeError?: string }>>;
    /** Returns an unsubscribe function. */
    onChanged(callback: (list: SessionList) => void): () => void;
  };
  agents: {
    /** Opens a saved session, reusing its process when one is already running. */
    open(input: { file: string }): Promise<Result<AgentSnapshot>>;
    /**
     * Starts a new session in a working directory, or in a new empty one under `scratchRoot` without `cwd`.
     * With `worktree` (needs `cwd` inside a git repository), first makes a worktree of that repository
     * named after `hint` (the first message) and starts pi there; if pi then fails to start, the
     * untouched worktree and its branch are removed again.
     */
    create(input: { cwd?: string; worktree?: { hint: string } }): Promise<Result<AgentSnapshot & { worktree?: CreatedWorktree }>>;
    /** Native folder picker; undefined when cancelled. */
    pickDirectory(): Promise<Result<string | undefined>>;
    /**
     * While running, `streamingBehavior` is required (pi rejects it otherwise); when idle pi ignores it.
     * `message` may be empty only when images are attached.
     */
    prompt(input: {
      agentId: string;
      message: string;
      streamingBehavior?: "steer" | "followUp";
      images?: PromptImage[];
    }): Promise<Result<{ disposition: "started" | "queued" | "handled" }>>;
    /**
     * Stops the run. pi would still deliver queued messages after an abort, so the queue is cleared
     * first and its text returned for the composer, like Esc in the pi terminal app.
     */
    abort(input: { agentId: string }): Promise<Result<StopResult>>;
    /** Token, cost and context-window figures for the session (`get_session_stats`). */
    stats(input: { agentId: string }): Promise<Result<SessionStats>>;
    /**
     * Summarizes earlier context to free the context window. pi aborts a running turn first, so the
     * renderer only offers it while idle. Waits as long as the summary takes.
     */
    compact(input: { agentId: string; instructions?: string }): Promise<Result<CompactResult>>;
    /** The session's entries as a tree, without message bodies (`get_tree`). */
    tree(input: { agentId: string }): Promise<Result<SessionTree>>;
    /**
     * Moves the active branch, like `/tree` in the pi terminal app. Targeting a user message continues
     * from just before it and returns its text for editing; any other entry continues after it.
     * With `summarize`, pi first summarizes the branch being left. Only while idle.
     */
    navigate(input: {
      agentId: string;
      targetId: string;
      summarize?: boolean;
      instructions?: string;
    }): Promise<Result<NavigateResult>>;
    /** Takes the queued messages back out of pi (`clear_queue`), for editing. */
    dequeue(input: { agentId: string }): Promise<Result<QueuedMessages>>;
    models(input: { agentId: string }): Promise<Result<ModelChoices>>;
    /** What a new session would start with, from pi's settings; starts nothing. */
    startupDefaults(): Promise<Result<StartupDefaults>>;
    /** Models and commands a new session can use; asks a running pi, or briefly starts one without a session. */
    startupCatalog(): Promise<Result<StartupCatalog>>;
    /** Commands pi runs from `/name` in this session (not pi's terminal-only built-ins). */
    commands(input: { agentId: string }): Promise<Result<PiCommand[]>>;
    setSessionName(input: { agentId: string; name: string }): Promise<Result<null>>;
    setModel(input: { agentId: string; provider: string; modelId: string }): Promise<Result<null>>;
    setThinkingLevel(input: { agentId: string; level: string }): Promise<Result<null>>;
    /** Fails when the dialog is no longer pending (expired, aborted, or already answered). */
    answerDialog(input: { agentId: string; dialogId: string; answer: UiAnswer }): Promise<Result<null>>;
    close(input: { agentId: string }): Promise<Result<null>>;
    /** Returns an unsubscribe function. */
    onEvents(callback: (batch: AgentEventBatch) => void): () => void;
  };
  /**
   * pi packages in the user settings. Listing asks pi to resolve them (never installs); install and
   * remove run pi's own `pi install` / `pi remove`. Every change makes open sessions reload pi
   * (idle ones now, running ones after their turn).
   */
  packages: {
    list(): Promise<Result<PackageListing>>;
    /** Loads all or none of a listed package's resources by rewriting its settings entry. */
    setEnabled(input: { source: string; enabled: boolean }): Promise<Result<null>>;
    /** `pi install npm:<name>`; `name` must be a valid npm package name. */
    install(input: { name: string }): Promise<Result<null>>;
    /** `pi remove <source>`; only sources in the current listing. */
    remove(input: { source: string }): Promise<Result<null>>;
    /** Asks pi which user packages have a newer release (network; pi's own startup check). */
    updates(): Promise<Result<PackageUpdate[]>>;
    /** `pi update --extension <source>`; only sources in the current listing. */
    update(input: { source: string }): Promise<Result<null>>;
    /** `pi update --extensions`: every user package. */
    updateAll(): Promise<Result<null>>;
  };
  market: {
    /** Searches npm for `pi-package` packages; `from` is the offset in results. */
    search(input: { query: string; from: number }): Promise<Result<MarketPage>>;
  };
  settings: {
    autoCompact(): Promise<Result<AutoCompactSetting>>;
    /**
     * Saves the setting and writes it into pi's user settings as per-model `reserveTokens`, so pi
     * (here and in the terminal) compacts there, mid-run included. Open sessions restart pi when idle.
     */
    setAutoCompact(input: AutoCompactSetting): Promise<Result<null>>;
  };
}
