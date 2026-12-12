import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type {
  AgentEventBatch,
  AgentSnapshot,
  AgentStatus,
  HostEvent,
  LoginProvider,
  ModelChoices,
  PackageListing,
  PackageUpdate,
  PackageResource,
  SessionSummary,
  PromptImage,
  CompactResult,
  NavigateResult,
  QueuedMessages,
  SessionStats,
  StartupModel,
  StartupCatalog,
  PiCommand,
  SessionTree,
  StopResult,
  UiAnswer,
} from "../../shared/contracts";
import type { AgentMessage, PiEvent, PiModel, PiState } from "../../shared/pi";
import { effectiveAutoCompactAt } from "../pi/compaction";
import { RpcClient, rpcExitReason } from "./rpc-client";
import { appendSessionName, endsWithNewline } from "../sessions/rename";
import { SessionMonitor, type WatchSessionDirectory } from "./session-monitor";
import { editorContent, publicTree, readEntries } from "./session-tree";
import { UiBroker, type UiClock } from "./ui-broker";

const BATCH_DELAY_MS = 16;
const IDLE_TIMEOUT_MS = 10 * 60_000;
const NAVIGATE_COMMAND = "radian-navigate";
const PROVIDERS_COMMAND = "radian-providers";
const PACKAGES_COMMAND = "radian-packages";
const PACKAGE_UPDATES_COMMAND = "radian-package-updates";
/** pi checks each package with npm or git over the network, a few at a time. */
const PACKAGE_UPDATES_TIMEOUT_MS = 120_000;
const REFRESH_MODELS_COMMAND = "radian-refresh-models";
const BRIDGE_STATUS_KEY = "radian-bridge";

interface AgentHostOptions {
  bridgePath: string;
  loadRuntime: () => Promise<{ path: string; env: NodeJS.ProcessEnv }>;
  spawn: (
    path: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv },
  ) => ChildProcessWithoutNullStreams;
  findSession: (file: string) => Promise<SessionSummary | undefined>;
  /** Moves a deleted session file somewhere the user can still recover it from (the system Trash). */
  trashFile: (file: string) => Promise<void>;
  onEvents: (batch: AgentEventBatch) => void;
  readPiSettings?: () => Promise<unknown>;
  clock?: UiClock;
  watchSessionDirectory?: WatchSessionDirectory;
}

type ReloadReason = Extract<HostEvent, { type: "host_reloaded" }>["reason"];
type PendingReload = { reason: "settings"; checkingTail?: boolean; tailComplete?: boolean } | { reason: "external"; notified: boolean };

interface Agent {
  id: string;
  cwd: string;
  /** The session file this agent owns; kept through reloads so no second pi opens it meanwhile. */
  sessionFile?: string;
  /** Counts agent_settled events, to tell whether a run finished before its prompt response arrived. */
  settles: number;
  /** True while Stop is clearing the queue and aborting; new messages are refused meanwhile. */
  stopping?: boolean;
  /** Prompts sent that pi has not answered yet. */
  prompting: number;
  compacting?: boolean;
  navigation?: boolean;
  modelRefreshPending?: boolean;
  modelRefresh?: Promise<void>;
  pendingBranch?: boolean;
  rpc: RpcClient;
  ui: UiBroker;
  status: AgentStatus;
  exitReason?: string;
  state?: PiState;
  stateRequests: number;
  appliedState: number;
  isStreaming?: boolean;
  monitor?: SessionMonitor;
  /**
   * pi's user settings as read just before this process started; pi reads them only at start, so
   * this, not the file now, holds the auto-compact threshold it uses. Undefined when unreadable.
   */
  piSettings?: unknown;
  /** pi settings changed after this process read them; cleared by the restart that reads them. */
  piSettingsStale?: boolean;
  reloadPending?: PendingReload;
  reloading?: RpcClient;
  commands: number;
  lastCommandAt: number;
  idleTimer?: NodeJS.Timeout;
  batchTimer?: NodeJS.Timeout;
  events: AgentEventBatch["events"];
  closing?: Promise<void>;
}

async function requireDirectory(cwd: string): Promise<void> {
  if (!isAbsolute(cwd)) throw new Error(`Working directory must be an absolute path: ${cwd}`);
  const info = await stat(cwd).catch((error: Error) => {
    throw new Error(`Could not access working directory "${cwd}": ${error.message}`);
  });
  if (!info.isDirectory()) throw new Error(`Working directory is not a directory: ${cwd}`);
}

function publicModel({ id, name, provider, reasoning, contextWindow, input }: PiModel): PiModel {
  // Configured models may contain provider headers that the renderer does not need.
  return { id, name, provider, reasoning, contextWindow, input: Array.isArray(input) ? input : ["text"] };
}

const INVALID_PACKAGE_LIST = "The Radian bridge returned an invalid package list.";

function packageRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error(INVALID_PACKAGE_LIST);
  return input as Record<string, unknown>;
}

function packageResource(input: unknown): PackageResource {
  const { type, path, enabled } = packageRecord(input);
  if ((type !== "extension" && type !== "skill" && type !== "prompt" && type !== "theme") ||
      typeof path !== "string" || !isAbsolute(path) || typeof enabled !== "boolean")
    throw new Error(INVALID_PACKAGE_LIST);
  return { type, path, enabled };
}

function publicPackageListing(input: unknown): PackageListing {
  const { packages, local, installFailures } = packageRecord(input);
  if (!Array.isArray(packages) || !Array.isArray(local) || !Array.isArray(installFailures))
    throw new Error(INVALID_PACKAGE_LIST);
  return {
    packages: packages.map((input: unknown) => {
      const { source, enabled, partial, resources, toggleable, installedPath, name, version, description } = packageRecord(input);
      if (typeof source !== "string" || !source.trim() || typeof enabled !== "boolean" ||
          typeof partial !== "boolean" || typeof toggleable !== "boolean" || !Array.isArray(resources) ||
          (installedPath !== undefined && typeof installedPath !== "string") ||
          (name !== undefined && typeof name !== "string") ||
          (version !== undefined && typeof version !== "string") ||
          (description !== undefined && typeof description !== "string"))
        throw new Error(INVALID_PACKAGE_LIST);
      return {
        source, enabled, partial, toggleable, resources: resources.map(packageResource),
        ...(installedPath !== undefined ? { installedPath } : {}),
        ...(name !== undefined ? { name } : {}),
        ...(version !== undefined ? { version } : {}),
        ...(description !== undefined ? { description } : {}),
      };
    }),
    local: local.map(packageResource),
    installFailures: installFailures.map((input: unknown) => {
      const { source, message } = packageRecord(input);
      if (typeof source !== "string" || !source.trim() || typeof message !== "string")
        throw new Error(INVALID_PACKAGE_LIST);
      return { source, message };
    }),
  };
}

function publicPackageUpdates(input: unknown): PackageUpdate[] {
  if (!Array.isArray(input)) throw new Error(INVALID_PACKAGE_LIST);
  return input.map((item: unknown) => {
    const { source, latest } = packageRecord(item);
    if (typeof source !== "string" || !source.trim() || (latest !== undefined && typeof latest !== "string"))
      throw new Error(INVALID_PACKAGE_LIST);
    return { source, ...(latest !== undefined ? { latest } : {}) };
  });
}

async function listModels(rpc: RpcClient): Promise<PiModel[]> {
  const { models } = await rpc.request<{ models: PiModel[] }>("get_available_models");
  return models;
}

interface RpcCommand {
  name: string;
  description?: string;
  source: PiCommand["source"];
  /** `user`, `project` or `temporary` (docs/rpc-commands.md#get_commands). */
  scope?: string;
}

/** Commands the Radian bridge registers for its own use; never offered to the user. */
const BRIDGE_COMMANDS = new Set([NAVIGATE_COMMAND, PROVIDERS_COMMAND, PACKAGES_COMMAND, PACKAGE_UPDATES_COMMAND, REFRESH_MODELS_COMMAND]);

async function listCommands(rpc: RpcClient): Promise<RpcCommand[]> {
  const { commands } = await rpc.request<{ commands: (Omit<RpcCommand, "scope"> & { sourceInfo?: { scope?: string } })[] }>("get_commands");
  return commands
    .filter(({ name }) => !BRIDGE_COMMANDS.has(name))
    .map(({ name, description, source, sourceInfo }) => ({ name, description, source, scope: sourceInfo?.scope }));
}

function publicCommand({ name, description, source }: RpcCommand): PiCommand {
  return { name, ...(description ? { description } : {}), source };
}

const STANDARD_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high"];
const OPT_IN_THINKING_LEVELS = ["xhigh", "max"];

/**
 * The levels pi offers for a model (docs/models.md): a reasoning model has the standard levels
 * unless its `thinkingLevelMap` hides one with null; `xhigh` and `max` only when the map names them.
 */
export function startupModel(model: PiModel & { thinkingLevelMap?: Record<string, unknown> }): StartupModel {
  const map = model.thinkingLevelMap ?? {};
  const thinkingLevels = model.reasoning
    ? [
        ...STANDARD_THINKING_LEVELS.filter((level) => map[level] !== null),
        ...OPT_IN_THINKING_LEVELS.filter((level) => typeof map[level] === "string"),
      ]
    : [];
  return { ...publicModel(model), thinkingLevels };
}

interface PiSessionStats {
  userMessages?: number;
  assistantMessages?: number;
  toolCalls?: number;
  tokens?: SessionStats["tokens"];
  cost?: number;
  contextUsage?: { tokens?: number | null; contextWindow?: number; percent?: number | null };
}

async function clearQueue(rpc: RpcClient): Promise<QueuedMessages> {
  const { steering, followUp } = await rpc.request<QueuedMessages>("clear_queue");
  return { steering: steering ?? [], followUp: followUp ?? [] };
}

function requireNoNavigation(agent: Agent): void {
  if (agent.navigation) throw new Error("Wait for the current branch switch to finish.");
}

function requireNavigationIdle(agent: Agent): void {
  if (agent.status !== "idle" || agent.prompting > 0 || agent.stopping)
    throw new Error("Wait for pi to finish before switching branches.");
  if (agent.compacting) throw new Error("Wait for compaction to finish before switching branches.");
  if (agent.ui.hasDialogs) throw new Error("Answer or dismiss the pending dialog before switching branches.");
}

function bridgeIdle(agent: Agent): boolean {
  return agent.status === "idle" && !agent.closing && !agent.reloading && !agent.ui.hasDialogs && agent.commands === 0;
}

export class AgentHost {
  private readonly agents = new Map<string, Agent>();
  private readonly opening = new Map<string, Promise<AgentSnapshot>>();
  /** Session files being deleted; opening one meanwhile would start pi on a file about to go. */
  private readonly deleting = new Set<string>();
  private readonly providerQueries = new Set<RpcClient>();
  private readonly bridgeReplies = new Map<string, { rpc: RpcClient; result?: Record<string, unknown> }>();
  private readonly clock: UiClock;
  private shuttingDown?: Promise<void>;

  constructor(private readonly options: AgentHostOptions) {
    this.clock = options.clock ?? { now: Date.now, setTimeout, clearTimeout };
  }

  async open(file: string): Promise<AgentSnapshot> {
    this.requireAvailable();
    const summary = await this.options.findSession(file);
    if (!summary || summary.file !== file) throw new Error(`Session is not in the index: ${file}`);
    if (!summary.supported)
      throw new Error("This session format is newer than this version of Radian supports. Update Radian to open it.");
    this.requireAvailable();
    if (this.deleting.has(file)) throw new Error("This session is being deleted.");

    const pending = this.opening.get(file);
    if (pending) return pending;

    for (const agent of this.agents.values()) {
      if (agent.sessionFile !== file || agent.status === "exited") continue;
      if (agent.closing) {
        await agent.closing;
        return this.open(file);
      }
      return this.command(agent.id, () => this.snapshot(agent));
    }

    const opened = this.start(summary.cwd, file);
    this.opening.set(file, opened);
    try {
      return await opened;
    } finally {
      this.opening.delete(file);
    }
  }

  create(cwd: string): Promise<AgentSnapshot> {
    return this.start(cwd);
  }

  hasOpenDirectory(cwd: string): boolean {
    for (const agent of this.agents.values()) {
      if (agent.cwd === cwd && agent.status !== "exited" && !agent.closing) return true;
    }
    return false;
  }

  /**
   * Names a saved session: through its pi when one has it open, so pi's own state stays current;
   * otherwise in the file, as pi's `/resume` rename does.
   */
  async renameSession(file: string, name: string): Promise<null> {
    const summary = await this.listedSession(file);
    if (!summary.supported)
      throw new Error("This session format is newer than this version of Radian supports. Update Radian to rename it.");
    await this.opening.get(file)?.catch(() => {});
    const agent = await this.liveAgent(file);
    if (agent) return this.setSessionName(agent.id, name);
    await appendSessionName(file, name);
    return null;
  }

  /** Closes any pi that has the session open, then moves its file to the Trash. */
  async deleteSession(file: string): Promise<null> {
    await this.listedSession(file);
    if (this.deleting.has(file)) throw new Error("This session is already being deleted.");
    this.deleting.add(file);
    try {
      await this.opening.get(file)?.catch(() => {});
      await Promise.all(
        [...this.agents.values()].filter((agent) => agent.sessionFile === file).map((agent) => this.closeAgent(agent)),
      );
      await this.options.trashFile(file);
    } finally {
      this.deleting.delete(file);
    }
    return null;
  }

  private async listedSession(file: string): Promise<SessionSummary> {
    const summary = await this.options.findSession(file);
    if (!summary || summary.file !== file) throw new Error(`Session is not in the index: ${file}`);
    return summary;
  }

  /** The running pi that has this session open, once any close in progress has finished. */
  private async liveAgent(file: string): Promise<Agent | undefined> {
    for (const agent of this.agents.values()) {
      if (agent.sessionFile !== file || agent.status === "exited") continue;
      if (agent.closing) {
        await agent.closing;
        return this.liveAgent(file);
      }
      return agent;
    }
  }

  async prompt(
    agentId: string,
    message: string,
    streamingBehavior?: "steer" | "followUp",
    images?: PromptImage[],
  ): Promise<{ disposition: "started" | "queued" | "handled" }> {
    return this.command(agentId, async (rpc, agent) => {
      requireNoNavigation(agent);
      if (agent.stopping) throw new Error("pi is stopping. Send again once it has stopped.");
      const [command] = message.split(/\s/, 1);
      if (command === `/${NAVIGATE_COMMAND}`) throw new Error("Use the session tree to switch branches.");
      if (command === `/${PROVIDERS_COMMAND}` || command === `/${REFRESH_MODELS_COMMAND}`)
        throw new Error("This command is reserved for Radian.");
      const settles = agent.settles;
      // pi treats the turn as active while input hooks run, before it answers; compacting then would abort it.
      agent.prompting++;
      let result: { disposition: "started" | "queued" | "handled" };
      try {
        result = await rpc.request<{ disposition: "started" | "queued" | "handled" }>(
          // An extension command (`/name`) answers only once its handler returns, which can mean
          // waiting for the user to answer one of its dialogs. Process exit still rejects it.
          "prompt",
          { message, streamingBehavior, images: images?.map((image) => ({ type: "image", ...image })) },
          { timeoutMs: false },
        );
      } finally {
        agent.prompting--;
      }
      // pi answers before agent_start; treat the turn as running now so nothing reloads pi under it,
      // unless the whole run already settled before the response arrived.
      if (result.disposition === "started") {
        agent.pendingBranch = false;
        if (agent.status === "idle" && agent.settles === settles) {
          agent.isStreaming = true;
          this.setStatus(agent, "running");
        }
      }
      return result;
    });
  }

  async abort(agentId: string): Promise<StopResult> {
    return this.command(agentId, async (rpc, agent) => {
      agent.ui.cancelPending(rpc);
      // Hooks that run while pi stops (agent_end) may ask again; pi would wait for that answer first.
      agent.ui.cancelNew = true;
      // A message sent between clear_queue and abort would be queued again and still delivered.
      agent.stopping = true;
      try {
        // pi keeps delivering queued messages after an abort; take them back first.
        const queued = await clearQueue(rpc);
        try {
          await rpc.request("abort");
          return { queued };
        } catch (error) {
          // The queue is already gone from pi; its text must still reach the composer.
          return { queued, error: (error as Error).message };
        }
      } finally {
        agent.ui.cancelNew = false;
        agent.stopping = false;
      }
    });
  }

  async stats(agentId: string): Promise<SessionStats> {
    return this.command(agentId, async (rpc, agent) => {
      const data = await rpc.request<PiSessionStats>("get_session_stats");
      const usage = data.contextUsage;
      const context: SessionStats["context"] = usage?.contextWindow
        ? { tokens: usage.tokens ?? null, window: usage.contextWindow, percent: usage.percent ?? null }
        : undefined;
      if (context && agent.piSettings !== undefined) {
        try {
          const { model, autoCompactionEnabled } = await rpc.request<PiState & { autoCompactionEnabled?: boolean }>("get_state");
          // Settings saved since this pi started apply only once it restarts (reloadForSettings).
          const threshold = model && autoCompactionEnabled !== false
            ? effectiveAutoCompactAt(agent.piSettings, model) : undefined;
          if (threshold !== undefined) context.autoCompactAt = threshold;
        } catch {
          // The token counts are still useful when the threshold is unavailable.
        }
      }
      if (context && agent.piSettingsStale) context.autoCompactPending = true;
      return {
        userMessages: data.userMessages ?? 0,
        assistantMessages: data.assistantMessages ?? 0,
        toolCalls: data.toolCalls ?? 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, ...data.tokens },
        cost: data.cost ?? 0,
        ...(context ? { context } : {}),
      };
    });
  }

  async compact(agentId: string, instructions?: string): Promise<CompactResult> {
    return this.command(agentId, async (rpc, agent) => {
      requireNoNavigation(agent);
      // pi aborts a running turn to compact; never let a click do that by surprise.
      if (agent.status !== "idle" || agent.prompting > 0 || agent.compacting)
        throw new Error("Wait for pi to finish before compacting.");
      agent.compacting = true;
      try {
        // The summary is a model call of its own and can take minutes; process exit still rejects.
        const { tokensBefore, estimatedTokensAfter } = await rpc.request<CompactResult>(
          "compact", instructions ? { customInstructions: instructions } : {}, { timeoutMs: false },
        );
        return { tokensBefore, estimatedTokensAfter };
      } finally {
        agent.compacting = false;
      }
    });
  }

  tree(agentId: string): Promise<SessionTree> {
    return this.command(agentId, publicTree);
  }

  navigate(agentId: string, targetId: string, summarize?: boolean, instructions?: string): Promise<NavigateResult> {
    return this.command(agentId, async (rpc, agent) => {
      requireNoNavigation(agent);
      requireNavigationIdle(agent);
      agent.navigation = true;
      try {
        const { leafId: previousLeafId, entries: before } = await readEntries(rpc);
        const target = before.find((entry) => entry.id === targetId);
        if (!target) throw new Error(`Entry ${targetId} not found in the session tree.`);
        const state = await rpc.request<PiState & { isCompacting?: boolean }>("get_state");
        this.requireActive(agent, rpc);
        requireNavigationIdle(agent);
        if (state.isStreaming) throw new Error("Wait for pi to finish before switching branches.");
        if (state.isCompacting) throw new Error("Wait for compaction to finish before switching branches.");
        if (targetId === previousLeafId) return {};

        if (!await this.hasBridge(rpc, NAVIGATE_COMMAND).catch(() => false))
          throw new Error("Branch switching is unavailable because pi did not load the Radian bridge.");
        this.requireActive(agent, rpc);
        requireNavigationIdle(agent);
        const editor = editorContent(target);
        const result = await this.runBridge(rpc, NAVIGATE_COMMAND, { targetId, summarize, instructions });
        if (result.status === "cancelled") throw new Error("Branch switching was cancelled.");

        // Pi only persists the leaf position by appending an entry, so idle reclamation could lose it.
        agent.pendingBranch = true;
        const { entries, leafId } = await rpc.request<{ entries: { id: string }[]; leafId: string | null }>("get_entries");
        agent.pendingBranch = leafId !== (entries.at(-1)?.id ?? null);
        const { messages } = await rpc.request<{ messages: AgentMessage[] }>("get_messages");
        this.requireActive(agent, rpc);
        this.enqueue(agent, { type: "host_navigated", messages, leafId });
        return editor ?? {};
      } finally {
        agent.navigation = undefined;
      }
    });
  }

  private async hasBridge(rpc: RpcClient, command: string): Promise<boolean> {
    type Command = { name: string; source: string; sourceInfo?: { path?: string } };
    const { commands } = await rpc.request<{ commands: Command[] }>("get_commands");
    // Reloading extensions can change the available commands without restarting the child.
    return !!commands?.some(({ name, source, sourceInfo }) =>
      name === command && source === "extension" && sourceInfo?.path === this.options.bridgePath);
  }

  private async runBridge(
    rpc: RpcClient,
    command: string,
    input?: Record<string, unknown>,
    timeoutMs: number | false = command === NAVIGATE_COMMAND ? false : 30_000,
  ): Promise<Record<string, unknown>> {
    const requestId = randomUUID();
    const pending: { rpc: RpcClient; result?: Record<string, unknown> } = { rpc };
    this.bridgeReplies.set(requestId, pending);
    try {
      const args = input ? JSON.stringify({ ...input, requestId }) : requestId;
      await rpc.request("prompt", { message: `/${command} ${args}` }, { timeoutMs });
      const { result } = pending;
      if (result?.status === "ok" || result?.status === "cancelled") return result;
      if (result?.status === "error" && typeof result.message === "string") throw new Error(result.message);
      throw new Error(`The Radian bridge did not report a result for ${command}.`);
    } finally {
      this.bridgeReplies.delete(requestId);
    }
  }

  private receiveBridgeReply(rpc: RpcClient, statusText: unknown): void {
    if (typeof statusText !== "string") return;
    try {
      const result = JSON.parse(statusText);
      // A late reply after a timeout must never complete a different command.
      const pending = this.bridgeReplies.get(result?.requestId);
      if (pending?.rpc === rpc) pending.result = result;
    } catch {
      // The command will report a missing result when pi acknowledges it.
    }
  }

  async providers(): Promise<LoginProvider[]> {
    this.requireAvailable();
    const query = async (rpc: RpcClient): Promise<LoginProvider[]> => {
      if (!await this.hasBridge(rpc, PROVIDERS_COMMAND).catch(() => false))
        throw new Error("Listing login providers is unavailable because pi did not load the Radian bridge.");
      const { providers } = await this.runBridge(rpc, PROVIDERS_COMMAND);
      if (!Array.isArray(providers)) throw new Error("The Radian bridge returned an invalid login provider list.");
      return providers.map(({ id, name, methods, configured, source }) => ({ id, name, methods, configured, source }));
    };
    const idle = [...this.agents.values()].find((agent) => bridgeIdle(agent));
    if (idle) return this.command(idle.id, query);
    const refreshing = [...this.agents.values()].find((agent) => agent.modelRefresh);
    if (refreshing) return this.command(refreshing.id, query);
    return this.withQueryProcess(query);
  }

  async packages(): Promise<PackageListing> {
    this.requireAvailable();
    return this.withQueryProcess(async (rpc) => {
      if (!await this.hasBridge(rpc, PACKAGES_COMMAND).catch(() => false))
        throw new Error("Listing packages is unavailable because pi did not load the Radian bridge.");
      const { listing } = await this.runBridge(rpc, PACKAGES_COMMAND);
      return publicPackageListing(listing);
    }, { extensions: false, offline: true });
  }

  /** User packages with a newer release, by pi's own check. Like the listing, it never installs. */
  async packageUpdates(): Promise<PackageUpdate[]> {
    this.requireAvailable();
    return this.withQueryProcess(async (rpc) => {
      if (!await this.hasBridge(rpc, PACKAGE_UPDATES_COMMAND).catch(() => false))
        throw new Error("Checking for package updates is unavailable because pi did not load the Radian bridge.");
      // Started offline so pi installs no missing package; the check goes online unless the user is offline.
      const { env } = await this.options.loadRuntime();
      const online = !["1", "true", "yes"].includes(env.PI_OFFLINE?.toLowerCase() ?? "");
      const { updates } = await this.runBridge(rpc, PACKAGE_UPDATES_COMMAND, { online }, PACKAGE_UPDATES_TIMEOUT_MS);
      return publicPackageUpdates(updates);
    }, { extensions: false, offline: true });
  }

  /**
   * Models and commands a new session can use, from a short-lived pi without a session. It never
   * asks a running session: that one's project may add models or commands other folders do not
   * have. Like the startup defaults, this is pi's user-level setup.
   */
  async startupCatalog(): Promise<StartupCatalog> {
    this.requireAvailable();
    const query = async (rpc: RpcClient): Promise<StartupCatalog> => {
      const models = await listModels(rpc);
      const commands = await listCommands(rpc);
      return { models: models.map(startupModel), commands: commands.filter((c) => c.scope !== "project").map(publicCommand) };
    };
    return this.withQueryProcess(query);
  }

  availableModels(): Promise<PiModel[]> {
    this.requireAvailable();
    return this.withQueryProcess(async (rpc) => (await listModels(rpc)).map(publicModel));
  }

  async commands(agentId: string): Promise<PiCommand[]> {
    return this.command(agentId, async (rpc) => (await listCommands(rpc)).map(publicCommand));
  }

  async setSessionName(agentId: string, name: string): Promise<null> {
    // pi reports the new name with session_info_changed.
    await this.command(agentId, (rpc) => rpc.request("set_session_name", { name }));
    return null;
  }

  /** Runs a query on a pi started without a session for it, then closes that pi. */
  private async withQueryProcess<T>(
    query: (rpc: RpcClient) => Promise<T>,
    /** Package queries load no other extension; `offline` also keeps pi from installing missing packages. */
    { extensions = true, offline = false }: { extensions?: boolean; offline?: boolean } = {},
  ): Promise<T> {
    const { path, env } = await this.options.loadRuntime();
    this.requireAvailable();
    const args = ["--mode", "rpc", "--no-session"];
    if (!extensions) args.push("--no-extensions");
    args.push("-e", this.options.bridgePath);
    // RPC startup calls resourceLoader.reload(), which can install missing packages before the bridge runs.
    const child = this.options.spawn(path, args, {
      cwd: homedir(), env: offline ? { ...env, PI_OFFLINE: "1" } : env,
    });
    const rpc = new RpcClient(child, {
      onEvent: () => {},
      onExtensionUi: (request) => {
        if (request.method === "setStatus" && request.statusKey === BRIDGE_STATUS_KEY)
          this.receiveBridgeReply(rpc, request.statusText);
      },
      onExit: () => {},
    });
    this.providerQueries.add(rpc);
    try {
      return await query(rpc);
    } finally {
      await rpc.close();
      this.providerQueries.delete(rpc);
    }
  }

  refreshModels(): void {
    for (const agent of this.agents.values()) {
      if (agent.status === "exited" || agent.closing) continue;
      agent.modelRefreshPending = true;
      this.handlePendingWork(agent);
    }
  }

  reloadForSettings(): void {
    this.restartWhenIdle(true);
  }

  /** After pi itself was updated: each session moves to the new pi between turns. */
  reloadForUpdate(): void {
    this.restartWhenIdle(false);
  }

  private restartWhenIdle(settingsChanged: boolean): void {
    for (const agent of this.agents.values()) {
      if (!agent.sessionFile || agent.status === "exited" || agent.closing) continue;
      agent.reloadPending ??= { reason: "settings" };
      if (settingsChanged) agent.piSettingsStale = true;
      this.handlePendingWork(agent);
    }
  }

  async dequeue(agentId: string): Promise<QueuedMessages> {
    return this.command(agentId, (rpc) => clearQueue(rpc));
  }

  async answerDialog(agentId: string, dialogId: string, answer: UiAnswer): Promise<null> {
    const dialog = this.agents.get(agentId)?.ui.findDialog(dialogId);
    if (!dialog) throw new Error("This dialog is no longer waiting for an answer");
    await this.command(agentId, (rpc, agent) => agent.ui.answer(rpc, dialog, answer));
    return null;
  }

  async models(agentId: string): Promise<ModelChoices> {
    return this.command(agentId, async (rpc) => {
      const models = await listModels(rpc);
      const { model, thinkingLevel } = await rpc.request<PiState>("get_state");
      const { levels } = await rpc.request<{ levels: string[] }>("get_available_thinking_levels");
      return {
        models: models.map(publicModel),
        current: model && publicModel(model),
        thinkingLevel,
        thinkingLevels: levels,
      };
    });
  }

  async setModel(agentId: string, provider: string, modelId: string): Promise<null> {
    await this.command(agentId, async (rpc, agent) => {
      requireNoNavigation(agent);
      await rpc.request("set_model", { provider, modelId });
      await this.refreshState(agent);
    });
    return null;
  }

  async setThinkingLevel(agentId: string, level: string): Promise<null> {
    await this.command(agentId, (rpc, agent) => {
      requireNoNavigation(agent);
      return rpc.request("set_thinking_level", { level });
    });
    return null;
  }

  async close(agentId: string): Promise<null> {
    await this.closeAgent(this.findAgent(agentId));
    return null;
  }

  closeAll(): Promise<void> {
    this.shuttingDown ??= Promise.all([
      ...Array.from(this.agents.values(), (agent) => this.closeAgent(agent)),
      ...Array.from(this.providerQueries, (rpc) => rpc.close()),
    ]).then(() => {});
    return this.shuttingDown;
  }

  private async start(cwd: string, file?: string): Promise<AgentSnapshot> {
    this.requireAvailable();
    await requireDirectory(cwd);
    this.requireAvailable();
    const { path, env } = await this.options.loadRuntime();
    this.requireAvailable();
    const piSettings = await this.loadPiSettings();
    this.requireAvailable();

    const id = randomUUID();
    let rpc: RpcClient;
    try {
      rpc = this.spawnRpc(id, cwd, { path, env }, file);
    } catch (error) {
      throw new Error(`Could not start pi: ${(error as Error).message}`);
    }

    const agent: Agent = {
      id,
      cwd,
      sessionFile: file,
      rpc,
      piSettings,
      ui: new UiBroker(this.clock, (event) => this.enqueue(agent, event), () => {
        this.scheduleIdleClose(agent);
        this.handlePendingWork(agent);
      }),
      status: "starting",
      stateRequests: 0,
      appliedState: 0,
      commands: 0,
      prompting: 0,
      settles: 0,
      lastCommandAt: this.clock.now(),
      events: [],
    };
    this.agents.set(agent.id, agent);

    try {
      const snapshot = await this.snapshot(agent);
      this.setStatus(agent, snapshot.status);
      this.flush(agent);
      this.handlePendingWork(agent);
      return snapshot;
    } catch (error) {
      await this.closeAgent(agent);
      throw new Error(`Could not start pi: ${(error as Error).message}`);
    }
  }

  private async loadPiSettings(): Promise<unknown> {
    try {
      return await this.options.readPiSettings?.();
    } catch {
      // pi reports its own settings errors; the meter just goes without a threshold.
      return undefined;
    }
  }

  private spawnRpc(
    agentId: string,
    cwd: string,
    { path, env }: Awaited<ReturnType<AgentHostOptions["loadRuntime"]>>,
    file?: string,
  ): RpcClient {
    const args = ["--mode", "rpc", "-e", this.options.bridgePath];
    if (file !== undefined) args.push("--session", file);
    const child = this.options.spawn(path, args, { cwd, env });
    const currentAgent = () => {
      const agent = this.agents.get(agentId);
      if (agent?.rpc === rpc && agent.reloading !== rpc) return agent;
    };
    const rpc = new RpcClient(child, {
      onEvent: (event) => {
        const agent = currentAgent();
        if (agent) this.onPiEvent(agent, event);
      },
      onExtensionUi: (request) => {
        const agent = currentAgent();
        if (!agent || agent.closing || agent.status === "exited") return;
        if (request.method === "setStatus" && request.statusKey === BRIDGE_STATUS_KEY) {
          this.receiveBridgeReply(rpc, request.statusText);
          return;
        }
        agent.ui.receive(request, rpc);
      },
      onExit: (exit) => {
        const agent = currentAgent();
        if (!agent) return;
        const reason = rpcExitReason(exit);
        this.setStatus(agent, "exited", agent.reloading && !agent.closing ? `Could not reload pi: ${reason}` : reason);
      },
    });
    return rpc;
  }

  private requireAvailable(): void {
    if (this.shuttingDown) throw new Error("Radian is shutting down its pi sessions");
  }

  private findAgent(agentId: string): Agent {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`Unknown pi agent: ${agentId}`);
    return agent;
  }

  private requireActive(agent: Agent, rpc = agent.rpc): void {
    if (agent.status === "exited" || agent.closing)
      throw new Error(agent.exitReason ?? "The pi agent is closing");
    if (agent.rpc !== rpc || agent.reloading === rpc) throw new Error("The pi agent is reloading. Try again shortly.");
  }

  private async command<T>(agentId: string, run: (rpc: RpcClient, agent: Agent) => Promise<T>): Promise<T> {
    const agent = this.findAgent(agentId);
    while (agent.modelRefresh) await agent.modelRefresh;
    this.requireActive(agent);
    if (agent.reloading) throw new Error("The pi agent is reloading. Try again shortly.");
    agent.commands++;
    this.touch(agent);
    try {
      return await run(agent.rpc, agent);
    } finally {
      agent.commands--;
      // Idle time counts from when pi finished the command, not when it was sent.
      if (this.agents.get(agent.id) === agent) this.touch(agent);
      this.handlePendingWork(agent);
    }
  }

  private async snapshot(agent: Agent): Promise<AgentSnapshot> {
    const rpc = agent.rpc;
    const state = await this.refreshState(agent);
    this.requireActive(agent, rpc);
    const { messages } = await rpc.request<{ messages: AgentMessage[] }>("get_messages");
    this.requireActive(agent, rpc);
    // Events that arrived before get_messages answered are already in `messages`. Send them now,
    // ahead of the snapshot, so the renderer never applies them on top of it a second time.
    this.flush(agent);
    const { sessionFile, sessionName, model, thinkingLevel } = agent.state ?? state;
    const status = agent.status === "starting" ? (agent.isStreaming ? "running" : "idle") : agent.status;
    return { agentId: agent.id, cwd: agent.cwd, sessionFile, sessionName, model, thinkingLevel,
      status, messages, ui: agent.ui.snapshot() };
  }

  private async refreshState(agent: Agent): Promise<PiState> {
    const request = ++agent.stateRequests;
    const rpc = agent.rpc;
    const state = await rpc.request<PiState>("get_state");
    this.requireActive(agent, rpc);
    const previous = agent.state;
    // An older response may arrive after a newer refresh has already been applied.
    if (previous && request < agent.appliedState) {
      await agent.monitor?.start();
      return previous;
    }
    if (state.model) state.model = publicModel(state.model);
    agent.state = state;
    if (state.sessionFile) agent.sessionFile = state.sessionFile;
    agent.appliedState = request;
    agent.isStreaming ??= state.isStreaming;
    const { sessionFile, sessionName, model, thinkingLevel } = state;
    if (previous && (previous.sessionFile !== sessionFile || previous.sessionName !== sessionName ||
        previous.model?.provider !== model?.provider || previous.model?.id !== model?.id ||
        previous.thinkingLevel !== thinkingLevel)) {
      this.enqueue(agent, { type: "host_state", sessionFile, sessionName, model, thinkingLevel });
    }
    if (agent.monitor?.file !== sessionFile) {
      this.stopMonitoring(agent);
      if (sessionFile) {
        agent.monitor = new SessionMonitor(sessionFile, rpc, () => {
          // A single restart picks up both changes. An external write still needs its notice.
          if (agent.reloadPending?.reason !== "external") agent.reloadPending = { reason: "external", notified: false };
          this.handlePendingWork(agent);
        }, this.clock, this.options.watchSessionDirectory);
      }
    }
    await agent.monitor?.start();
    return state;
  }

  private onPiEvent(agent: Agent, event: PiEvent): void {
    if (agent.closing || agent.status === "exited") return;
    this.enqueue(agent, event);
    if (event.type === "agent_settled") agent.settles++;
    if (event.type === "agent_start") agent.pendingBranch = false;
    if (event.type === "agent_start" || event.type === "agent_settled") {
      agent.isStreaming = event.type === "agent_start";
      if (agent.status !== "starting") this.setStatus(agent, agent.isStreaming ? "running" : "idle");
      this.handlePendingWork(agent);
    }

    if (event.type === "agent_settled" || event.type === "session_info_changed" ||
        event.type === "thinking_level_changed") {
      const rpc = agent.rpc;
      if (agent.reloading === rpc) return;
      void this.refreshState(agent).catch((error) => {
        if (agent.status !== "exited" && !agent.closing && agent.rpc === rpc && agent.reloading !== rpc)
          console.warn("[agents] could not refresh pi state:", error);
      });
    }
  }

  private stopMonitoring(agent: Agent): void {
    agent.monitor?.dispose();
    agent.monitor = undefined;
    if (agent.reloadPending?.reason === "external") agent.reloadPending = undefined;
  }

  private handlePendingWork(agent: Agent): void {
    this.handlePendingReload(agent);
    if (!agent.modelRefreshPending || agent.modelRefresh || !bridgeIdle(agent)) return;
    // Refresh rebuilds provider instances before restoring their catalogs. Keep this between turns.
    agent.modelRefreshPending = false;
    agent.modelRefresh = this.command(agent.id, async (rpc) => {
      if (await this.hasBridge(rpc, REFRESH_MODELS_COMMAND)) await this.runBridge(rpc, REFRESH_MODELS_COMMAND);
    }).catch((error) => {
      if (!agent.closing) console.warn("[agents] could not refresh pi models after login:", error);
    }).finally(() => {
      agent.modelRefresh = undefined;
      this.handlePendingWork(agent);
    });
  }

  private handlePendingReload(agent: Agent): void {
    const pending = agent.reloadPending;
    if (!pending || agent.reloading || agent.closing) return;
    if (agent.status === "running" || agent.ui.hasDialogs) {
      if (pending.reason === "external" && !pending.notified) {
        pending.notified = true;
        this.enqueue(agent, { type: "host_external_change", reloadPending: true });
      }
    } else if (bridgeIdle(agent)) {
      const file = pending.reason === "external" ? agent.monitor?.file : agent.sessionFile;
      // pi can report a session path before it has saved the first message there.
      if (pending.reason === "settings" && file && !existsSync(file)) return;
      // A branch switch without a summary lives only in pi's memory; a restart would undo it. The next
      // run writes it to the file, and the reload follows when that run settles.
      if (pending.reason === "settings" && agent.pendingBranch) return;
      // pi adds a newline when it opens a file without one, which would split a record another pi is
      // still writing. Wait for a complete line; that writer's append also reaches the session
      // monitor, whose reload picks up the settings too.
      if (pending.reason === "settings" && file && !pending.tailComplete) {
        if (pending.checkingTail) return;
        pending.checkingTail = true;
        void endsWithNewline(file).then((complete) => {
          pending.checkingTail = false;
          if (!complete || agent.reloadPending !== pending) return;
          pending.tailComplete = true;
          this.handlePendingWork(agent);
          pending.tailComplete = false;
        }, () => {
          pending.checkingTail = false;
        });
        return;
      }
      if (file) void this.reload(agent, file, pending.reason);
    }
  }

  private async reload(agent: Agent, file: string, reason: ReloadReason): Promise<void> {
    const oldRpc = agent.rpc;
    agent.reloading = oldRpc;
    agent.reloadPending = undefined;
    agent.ui.clear();
    this.stopMonitoring(agent);
    this.setStatus(agent, "starting");
    try {
      await oldRpc.close();
      if (agent.closing) return;
      // Another pi version may have rewritten the file in a format Radian must not let pi write to.
      const summary = await this.options.findSession(file);
      if (summary && !summary.supported)
        throw new Error("This session format is newer than this version of Radian supports. Update Radian to open it.");
      if (agent.closing) return;
      const runtime = await this.options.loadRuntime();
      if (agent.closing) return;
      agent.piSettings = await this.loadPiSettings();
      agent.piSettingsStale = false;
      if (agent.closing) return;
      // This next process already reads any settings written while we waited to spawn it.
      agent.reloadPending = undefined;
      agent.rpc = this.spawnRpc(agent.id, agent.cwd, runtime, file);
      agent.state = undefined;
      agent.isStreaming = undefined;
      agent.pendingBranch = false;
      const { agentId: _agentId, cwd: _cwd, ...snapshot } = await this.snapshot(agent);
      this.enqueue(agent, { type: "host_reloaded", reason, snapshot } satisfies HostEvent);
      this.setStatus(agent, snapshot.status);
    } catch (error) {
      if (!agent.closing) {
        this.setStatus(agent, "exited", `Could not reload pi: ${(error as Error).message}`);
        await agent.rpc.close();
      }
    } finally {
      agent.reloading = undefined;
      this.handlePendingWork(agent);
    }
  }

  private setStatus(agent: Agent, status: AgentStatus, exitReason?: string): void {
    if (agent.status === status) return;
    agent.status = status;
    agent.exitReason = exitReason;
    if (status === "exited") {
      agent.reloadPending = undefined;
      this.stopMonitoring(agent);
      agent.ui.clear();
    }
    this.enqueue(agent, { type: "host_status", status, exitReason });
    this.scheduleIdleClose(agent);
  }

  private enqueue(agent: Agent, event: AgentEventBatch["events"][number]): void {
    agent.events.push(event);
    agent.batchTimer ??= this.clock.setTimeout(() => this.flush(agent), BATCH_DELAY_MS);
  }

  private flush(agent: Agent): void {
    this.clock.clearTimeout(agent.batchTimer);
    agent.batchTimer = undefined;
    if (agent.events.length === 0) return;
    const events = agent.events;
    agent.events = [];
    this.options.onEvents({ agentId: agent.id, events });
  }

  private touch(agent: Agent): void {
    agent.lastCommandAt = this.clock.now();
    this.scheduleIdleClose(agent);
  }

  private scheduleIdleClose(agent: Agent): void {
    this.clock.clearTimeout(agent.idleTimer);
    agent.idleTimer = undefined;
    // A command still in flight (a compaction, an extension command) is work, even while idle.
    if (agent.status !== "idle" || agent.closing || agent.ui.hasDialogs || agent.commands > 0 || agent.pendingBranch) return;
    const remaining = IDLE_TIMEOUT_MS - (this.clock.now() - agent.lastCommandAt);
    agent.idleTimer = this.clock.setTimeout(() => {
      agent.idleTimer = undefined;
      void this.closeAgent(agent);
    }, Math.max(0, remaining));
  }

  private closeAgent(agent: Agent): Promise<void> {
    this.clock.clearTimeout(agent.idleTimer);
    agent.idleTimer = undefined;
    agent.ui.clear();
    this.stopMonitoring(agent);
    agent.closing ??= agent.rpc.close().finally(() => {
      this.setStatus(agent, "exited", "The pi agent was closed");
      this.flush(agent);
      this.agents.delete(agent.id);
    });
    return agent.closing;
  }
}
