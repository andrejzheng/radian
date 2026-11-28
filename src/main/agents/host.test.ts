import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEventBatch, SessionSummary } from "../../shared/contracts";
import { AgentHost } from "./host";

const fixture = fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url));
const idleMs = 10 * 60_000;

describe("AgentHost", () => {
  let cwd: string;
  let summary: SessionSummary;
  let host: AgentHost;
  let children: ChildProcessWithoutNullStreams[];

  function setup({ flags = [], path = process.execPath }: { flags?: string[]; path?: string } = {}) {
    const env = { FAKE_PI: "1" };
    const loadRuntime = vi.fn(async () => ({ path, env }));
    let onSpawn!: (child: ChildProcessWithoutNullStreams) => void;
    const spawned = new Promise<ChildProcessWithoutNullStreams>((resolve) => { onSpawn = resolve; });
    const start = vi.fn((command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
      const child = spawn(command, [fixture, ...flags, ...args], { ...options, stdio: "pipe" });
      children.push(child);
      onSpawn(child);
      return child;
    });
    const findSession = vi.fn(async (file: string) => file === summary.file ? summary : undefined);
    const onEvents = vi.fn<(batch: AgentEventBatch) => void>();
    host = new AgentHost({
      loadRuntime,
      spawn: start,
      findSession,
      onEvents,
      clock: { now: Date.now, setTimeout, clearTimeout },
    });
    return { env, loadRuntime, start, findSession, onEvents, spawned };
  }

  beforeEach(async () => {
    cwd = await realpath(await mkdtemp(join(tmpdir(), "radian-agent-")));
    summary = {
      id: "session-id",
      file: join(cwd, "saved.jsonl"),
      cwd,
      supported: true,
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: 0,
    };
    children = [];
    vi.useFakeTimers();
  });

  afterEach(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    await host.closeAll();
    vi.useRealTimers();
    await rm(cwd, { recursive: true, force: true });
  });

  it("rejects files outside the current session index before resolving or spawning pi", async () => {
    const { loadRuntime, start } = setup();
    await expect(host.open(join(cwd, "unlisted.jsonl"))).rejects.toThrow("Session is not in the index");
    expect(loadRuntime).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("rejects a newer indexed session format and tells the user to update Radian", async () => {
    summary.supported = false;
    const { loadRuntime, start } = setup();
    await expect(host.open(summary.file)).rejects.toThrow(/session format is newer.*Update Radian/);
    expect(loadRuntime).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("opens a saved conversation once and refreshes the snapshot on reopening", async () => {
    const { env, start } = setup();
    const [snapshot, concurrent] = await Promise.all([host.open(summary.file), host.open(summary.file)]);
    expect(start).toHaveBeenCalledExactlyOnceWith(
      process.execPath, ["--mode", "rpc", "--session", summary.file], { cwd, env },
    );
    expect(concurrent.agentId).toBe(snapshot.agentId);
    expect(snapshot).toEqual({
      agentId: expect.any(String),
      cwd,
      sessionFile: summary.file,
      sessionName: "Saved conversation",
      model: { provider: "fake", id: "one", name: "Model One", reasoning: true, contextWindow: 4096 },
      thinkingLevel: "medium",
      status: "idle",
      messages: [{ role: "user", content: "History 1", timestamp: 1 }],
    });

    const reopened = await host.open(summary.file);
    expect(reopened.agentId).toBe(snapshot.agentId);
    expect(reopened.messages[0]).toMatchObject({ content: "History 2" });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("creates a running snapshot when pi reports isStreaming and leaves an unwritten session without a file", async () => {
    const { env, start } = setup({ flags: ["--streaming"] });
    const snapshot = await host.create(cwd);
    expect(start).toHaveBeenCalledExactlyOnceWith(process.execPath, ["--mode", "rpc"], { cwd, env });
    expect(snapshot).toMatchObject({ cwd, status: "running", messages: [] });
    expect(snapshot.sessionFile).toBeUndefined();
  });

  it("reports invalid working directories without starting pi", async () => {
    const { start } = setup();
    await expect(host.create("relative-path")).rejects.toThrow("absolute path");
    await expect(host.create(fixture)).rejects.toThrow("is not a directory");
    summary.cwd = join(cwd, "missing");
    await expect(host.open(summary.file)).rejects.toThrow("Could not access working directory");
    expect(start).not.toHaveBeenCalled();
  });

  it("reports ENOENT from spawn", async () => {
    setup({ path: join(cwd, "missing-executable") });
    await expect(host.create(cwd)).rejects.toThrow(/Could not start pi:.*ENOENT/);
  });

  it("reports a crash during startup with the exit code and stderr", async () => {
    setup({ flags: ["--exit-immediately"] });
    await expect(host.create(cwd)).rejects.toThrow(/Could not start pi: pi exited \(code 7\)[\s\S]*fake crash tail/);
    expect(children[0].exitCode).toBe(7);
  });

  it("cleans up a subprocess that never returns its startup state", async () => {
    const { spawned } = setup({ flags: ["--ignore-get-state"] });
    const opening = host.create(cwd);
    const failed = expect(opening).rejects.toThrow("Could not start pi: pi get_state timed out after 30000 ms");
    const child = await spawned;
    await once(child.stdout, "data");
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    expect(child.exitCode).toBe(0);
  });

  it("delivers events buffered while reading the snapshot before the snapshot itself", async () => {
    const { onEvents } = setup({ flags: ["--event-before-messages"] });
    let delivered: AgentEventBatch["events"] = [];
    onEvents.mockImplementation((batch) => { delivered = [...delivered, ...batch.events]; });
    await host.create(cwd);
    // No timer advanced: the batch must already be out when create() resolves.
    expect(delivered).toContainEqual({ type: "message_end", message: { role: "user", content: "Raced", timestamp: 2 } });
  });

  it("batches ordered events and reports the new session file after settle", async () => {
    const { onEvents } = setup();
    const { agentId } = await host.create(cwd);
    await vi.advanceTimersByTimeAsync(16);
    onEvents.mockClear();

    await expect(host.prompt(agentId, "hello")).resolves.toEqual({ disposition: "started" });
    await host.models(agentId);
    await vi.advanceTimersByTimeAsync(15);
    expect(onEvents).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onEvents).toHaveBeenCalledExactlyOnceWith({
      agentId,
      events: [
        { type: "agent_start" },
        { type: "host_status", status: "running" },
        { type: "turn_start", futureValue: 42 },
        { type: "agent_end", messages: [], willRetry: true },
        { type: "agent_settled", aborted: false },
        { type: "host_status", status: "idle" },
        expect.objectContaining({ type: "host_state", sessionFile: join(cwd, "fake-persisted.jsonl") }),
      ],
    });

    summary.file = join(cwd, "fake-persisted.jsonl");
    await expect(host.open(summary.file)).resolves.toMatchObject({ agentId, sessionFile: summary.file });
    expect(children).toHaveLength(1);
  });

  it("cancels a blocking extension dialog with its original id and ignores notifications", async () => {
    const { onEvents } = setup();
    const { agentId } = await host.create(cwd);
    await vi.advanceTimersByTimeAsync(16);
    onEvents.mockClear();

    await expect(host.prompt(agentId, "dialog")).resolves.toEqual({ disposition: "handled" });
    await vi.advanceTimersByTimeAsync(16);
    expect(onEvents).toHaveBeenCalledExactlyOnceWith({
      agentId,
      events: [
        { type: "host_ui_cancelled", method: "confirm", title: "Continue?" },
        { type: "test_ui_response", response: { type: "extension_ui_response", id: "dialog-id", cancelled: true } },
      ],
    });
  });

  it("returns model choices and reports name, thinking level, and model changes", async () => {
    const { onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    await vi.advanceTimersByTimeAsync(16);
    onEvents.mockClear();

    await expect(host.setModel(agentId, "another-provider", "one")).resolves.toBeNull();
    await expect(host.setThinkingLevel(agentId, "high")).resolves.toBeNull();
    await host.models(agentId);
    await expect(host.prompt(agentId, "rename")).resolves.toEqual({ disposition: "handled" });
    await expect(host.models(agentId)).resolves.toEqual({
      models: [{ provider: "another-provider", id: "one", name: "Model One", reasoning: true, contextWindow: 4096 }],
      current: { provider: "another-provider", id: "one", name: "Model One", reasoning: true, contextWindow: 4096 },
      thinkingLevel: "high",
      thinkingLevels: ["off", "medium", "high"],
    });
    await vi.advanceTimersByTimeAsync(16);
    expect(onEvents.mock.calls[0][0].events).toEqual([
      expect.objectContaining({ type: "host_state", model: expect.objectContaining({ provider: "another-provider" }) }),
      { type: "thinking_level_changed", level: "high" },
      expect.objectContaining({ type: "host_state", thinkingLevel: "high" }),
      { type: "session_info_changed", name: "Renamed conversation" },
      expect.objectContaining({ type: "host_state", sessionName: "Renamed conversation" }),
    ]);
  });

  it("reclaims idle processes ten minutes after the last command", async () => {
    setup();
    const { agentId } = await host.open(summary.file);
    const [child] = children;
    await vi.advanceTimersByTimeAsync(idleMs - 1);
    expect(child.stdin.writableEnded).toBe(false);
    await host.models(agentId);
    await vi.advanceTimersByTimeAsync(idleMs - 1);
    expect(child.stdin.writableEnded).toBe(false);
    await host.open(summary.file);
    await vi.advanceTimersByTimeAsync(idleMs - 1);
    expect(child.stdin.writableEnded).toBe(false);
    const closed = once(child, "close");
    await vi.advanceTimersByTimeAsync(1);
    await closed;
    await expect(host.models(agentId)).rejects.toThrow("Unknown pi agent");
    expect(children).toHaveLength(1);
  });

  it("keeps running agents alive, passes streaming behavior, and reclaims them after an abort", async () => {
    setup();
    const { agentId } = await host.create(cwd);
    const [child] = children;
    await host.prompt(agentId, "hold");
    await expect(host.prompt(agentId, "while running", "followUp")).resolves.toEqual({ disposition: "queued" });
    await vi.advanceTimersByTimeAsync(idleMs + 1);
    expect(child.stdin.writableEnded).toBe(false);
    await expect(host.abort(agentId)).resolves.toBeNull();
    const closed = once(child, "close");
    await vi.advanceTimersByTimeAsync(idleMs);
    await closed;
    expect(child.exitCode).toBe(0);
  });

  it("reports an exited agent on a crash and lets the saved session reopen", async () => {
    const { onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    await vi.advanceTimersByTimeAsync(16);
    onEvents.mockClear();
    const [child] = children;
    const closed = once(child, "close");
    child.kill("SIGKILL");
    await closed;
    await vi.advanceTimersByTimeAsync(16);

    expect(onEvents).toHaveBeenCalledExactlyOnceWith({
      agentId,
      events: [{ type: "host_status", status: "exited", exitReason: "pi exited (signal SIGKILL)" }],
    });
    await expect(host.prompt(agentId, "hello")).rejects.toThrow("pi exited (signal SIGKILL)");
    const reopened = await host.open(summary.file);
    expect(reopened.agentId).not.toBe(agentId);
    expect(children).toHaveLength(2);
  });

  it("closes one agent on request and reaps the rest on shutdown", async () => {
    setup();
    const { agentId } = await host.open(summary.file);
    const other = await host.create(cwd);
    await expect(host.close(agentId)).resolves.toBeNull();
    await expect(host.abort(agentId)).rejects.toThrow("Unknown pi agent");
    expect(children[0].exitCode).toBe(0);
    expect(children[1].exitCode).toBeNull();
    await host.closeAll();
    expect(children[1].exitCode).toBe(0);
    await expect(host.abort(other.agentId)).rejects.toThrow("Unknown pi agent");
  });
});
