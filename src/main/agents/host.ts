import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type {
  AgentEventBatch,
  AgentSnapshot,
  AgentStatus,
  ModelChoices,
  SessionSummary,
} from "../../shared/contracts";
import type { AgentMessage, PiEvent, PiModel, PiState } from "../../shared/pi";
import { RpcClient, rpcExitReason } from "./rpc-client";

const BATCH_DELAY_MS = 16;
const IDLE_TIMEOUT_MS = 10 * 60_000;
const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

interface AgentClock {
  now(): number;
  setTimeout(callback: () => void, delay: number): NodeJS.Timeout;
  clearTimeout(timer: NodeJS.Timeout | undefined): void;
}

interface AgentHostOptions {
  loadRuntime: () => Promise<{ path: string; env: NodeJS.ProcessEnv }>;
  spawn: (
    path: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv },
  ) => ChildProcessWithoutNullStreams;
  findSession: (file: string) => Promise<SessionSummary | undefined>;
  onEvents: (batch: AgentEventBatch) => void;
  clock?: AgentClock;
}

interface Agent {
  id: string;
  cwd: string;
  rpc: RpcClient;
  status: AgentStatus;
  exitReason?: string;
  state?: PiState;
  stateRequests: number;
  appliedState: number;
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

function publicModel({ id, name, provider, reasoning, contextWindow }: PiModel): PiModel {
  // Configured models may contain provider headers that the renderer does not need.
  return { id, name, provider, reasoning, contextWindow };
}

export class AgentHost {
  private readonly agents = new Map<string, Agent>();
  private readonly opening = new Map<string, Promise<AgentSnapshot>>();
  private readonly clock: AgentClock;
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

    const pending = this.opening.get(file);
    if (pending) return pending;

    for (const agent of this.agents.values()) {
      if (agent.state?.sessionFile !== file || agent.status === "exited") continue;
      if (agent.closing) {
        await agent.closing;
        return this.open(file);
      }
      this.touch(agent);
      return this.snapshot(agent);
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

  async prompt(
    agentId: string,
    message: string,
    streamingBehavior?: "steer" | "followUp",
  ): Promise<{ disposition: "started" | "queued" | "handled" }> {
    const agent = this.commandAgent(agentId);
    return agent.rpc.request("prompt", { message, streamingBehavior });
  }

  async abort(agentId: string): Promise<null> {
    await this.commandAgent(agentId).rpc.request("abort");
    return null;
  }

  async models(agentId: string): Promise<ModelChoices> {
    const { rpc } = this.commandAgent(agentId);
    const { models } = await rpc.request<{ models: PiModel[] }>("get_available_models");
    const { model, thinkingLevel } = await rpc.request<PiState>("get_state");
    const { levels } = await rpc.request<{ levels: string[] }>("get_available_thinking_levels");
    return {
      models: models.map(publicModel),
      current: model && publicModel(model),
      thinkingLevel,
      thinkingLevels: levels,
    };
  }

  async setModel(agentId: string, provider: string, modelId: string): Promise<null> {
    const agent = this.commandAgent(agentId);
    await agent.rpc.request("set_model", { provider, modelId });
    await this.refreshState(agent);
    return null;
  }

  async setThinkingLevel(agentId: string, level: string): Promise<null> {
    await this.commandAgent(agentId).rpc.request("set_thinking_level", { level });
    return null;
  }

  async close(agentId: string): Promise<null> {
    await this.closeAgent(this.findAgent(agentId));
    return null;
  }

  closeAll(): Promise<void> {
    this.shuttingDown ??= Promise.all(Array.from(this.agents.values(), (agent) =>
      this.closeAgent(agent))).then(() => {});
    return this.shuttingDown;
  }

  private async start(cwd: string, file?: string): Promise<AgentSnapshot> {
    this.requireAvailable();
    await requireDirectory(cwd);
    this.requireAvailable();
    const { path, env } = await this.options.loadRuntime();
    this.requireAvailable();

    let child: ChildProcessWithoutNullStreams;
    try {
      const args = file === undefined ? ["--mode", "rpc"] : ["--mode", "rpc", "--session", file];
      child = this.options.spawn(path, args, { cwd, env });
    } catch (error) {
      throw new Error(`Could not start pi: ${(error as Error).message}`);
    }

    const agent: Agent = {
      id: randomUUID(),
      cwd,
      rpc: new RpcClient(child, {
        onEvent: (event) => this.onPiEvent(agent, event),
        onExtensionUi: ({ id, method, title }) => {
          if (!DIALOG_METHODS.has(method)) return;
          void agent.rpc.send({ type: "extension_ui_response", id, cancelled: true }).catch((error) =>
            console.warn("[agents] could not cancel pi dialog:", error),
          );
          this.enqueue(agent, { type: "host_ui_cancelled", method, title });
        },
        onExit: (exit) => this.setStatus(agent, "exited", rpcExitReason(exit)),
      }),
      status: "starting",
      stateRequests: 0,
      appliedState: 0,
      lastCommandAt: this.clock.now(),
      events: [],
    };
    this.agents.set(agent.id, agent);

    try {
      return await this.snapshot(agent);
    } catch (error) {
      await this.closeAgent(agent);
      throw new Error(`Could not start pi: ${(error as Error).message}`);
    }
  }

  private requireAvailable(): void {
    if (this.shuttingDown) throw new Error("Radian is shutting down its pi sessions");
  }

  private findAgent(agentId: string): Agent {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`Unknown pi agent: ${agentId}`);
    return agent;
  }

  private requireActive(agent: Agent): void {
    if (agent.status === "exited" || agent.closing)
      throw new Error(agent.exitReason ?? "The pi agent is closing");
  }

  private commandAgent(agentId: string): Agent {
    const agent = this.findAgent(agentId);
    this.requireActive(agent);
    this.touch(agent);
    return agent;
  }

  private async snapshot(agent: Agent): Promise<AgentSnapshot> {
    const state = await this.refreshState(agent);
    const { messages } = await agent.rpc.request<{ messages: AgentMessage[] }>("get_messages");
    this.requireActive(agent);
    // Events that arrived before get_messages answered are already in `messages`. Send them now,
    // ahead of the snapshot, so the renderer never applies them on top of it a second time.
    this.flush(agent);
    const { sessionFile, sessionName, model, thinkingLevel } = agent.state ?? state;
    return { agentId: agent.id, cwd: agent.cwd, sessionFile, sessionName, model, thinkingLevel,
      status: agent.status, messages };
  }

  private async refreshState(agent: Agent): Promise<PiState> {
    const request = ++agent.stateRequests;
    const state = await agent.rpc.request<PiState>("get_state");
    this.requireActive(agent);
    const previous = agent.state;
    // An older response may arrive after a newer refresh has already been applied.
    if (previous && request < agent.appliedState) return previous;
    if (state.model) state.model = publicModel(state.model);
    agent.state = state;
    agent.appliedState = request;
    if (agent.status === "starting") this.setStatus(agent, state.isStreaming ? "running" : "idle");
    const { sessionFile, sessionName, model, thinkingLevel } = state;
    if (previous && (previous.sessionFile !== sessionFile || previous.sessionName !== sessionName ||
        previous.model?.provider !== model?.provider || previous.model?.id !== model?.id ||
        previous.thinkingLevel !== thinkingLevel)) {
      this.enqueue(agent, { type: "host_state", sessionFile, sessionName, model, thinkingLevel });
    }
    return state;
  }

  private onPiEvent(agent: Agent, event: PiEvent): void {
    this.enqueue(agent, event);
    if (event.type === "agent_start") this.setStatus(agent, "running");
    else if (event.type === "agent_settled") this.setStatus(agent, "idle");

    if (event.type === "agent_settled" || event.type === "session_info_changed" ||
        event.type === "thinking_level_changed") {
      if (agent.closing) return;
      void this.refreshState(agent).catch((error) => {
        if (agent.status !== "exited" && !agent.closing)
          console.warn("[agents] could not refresh pi state:", error);
      });
    }
  }

  private setStatus(agent: Agent, status: AgentStatus, exitReason?: string): void {
    if (agent.status === status) return;
    agent.status = status;
    agent.exitReason = exitReason;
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
    if (agent.status !== "idle" || agent.closing) return;
    const remaining = IDLE_TIMEOUT_MS - (this.clock.now() - agent.lastCommandAt);
    agent.idleTimer = this.clock.setTimeout(() => {
      agent.idleTimer = undefined;
      void this.closeAgent(agent);
    }, Math.max(0, remaining));
  }

  private closeAgent(agent: Agent): Promise<void> {
    this.clock.clearTimeout(agent.idleTimer);
    agent.idleTimer = undefined;
    agent.closing ??= agent.rpc.close().finally(() => this.agents.delete(agent.id));
    return agent.closing;
  }
}
