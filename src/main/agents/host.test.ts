import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEventBatch, SessionSummary } from "../../shared/contracts";
import { AgentHost } from "./host";

const fixture = fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url));
const idleMs = 10 * 60_000;
const header = { type: "session", version: 3, id: "session-id" };
const sessionInfo = { type: "session_info", id: "name", parentId: null, name: "Saved conversation" };
const history = message("history", "History 1", sessionInfo.id);

function message(id: string, content: string, parentId = history.id) {
  return { type: "message", id, parentId, message: { role: "user", content, timestamp: 1 } };
}

function jsonl(...records: unknown[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join("");
}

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
    const watchers: { change: (filename: string | null) => void; close: ReturnType<typeof vi.fn> }[] = [];
    const watchSessionDirectory = vi.fn((directory: string, change: (filename: string | null) => void) => {
      if (!existsSync(directory)) throw Object.assign(new Error("Directory is missing"), { code: "ENOENT" });
      const watcher = { change, close: vi.fn(), on: vi.fn() };
      watchers.push(watcher);
      return watcher;
    });
    host = new AgentHost({
      loadRuntime,
      spawn: start,
      findSession,
      onEvents,
      clock: { now: Date.now, setTimeout, clearTimeout },
      watchSessionDirectory,
    });
    return {
      env, loadRuntime, start, findSession, onEvents, spawned, watchers, watchSessionDirectory,
      events: () => onEvents.mock.calls.flatMap(([batch]) => batch.events),
    };
  }

  function entryReplies(child: ChildProcessWithoutNullStreams, count = 1): Promise<{ success: boolean }[]> {
    return new Promise((resolve) => {
      let pending = "";
      const replies: { success: boolean }[] = [];
      function receive(chunk: Buffer) {
        const lines = (pending + chunk.toString("utf8")).split("\n");
        pending = lines.pop()!;
        for (const line of lines) {
          const record = JSON.parse(line);
          if (record.type === "response" && record.command === "get_entries") replies.push(record);
        }
        if (replies.length < count) return;
        child.stdout.off("data", receive);
        resolve(replies);
      }
      child.stdout.on("data", receive);
    });
  }

  async function checkChange(
    child: ChildProcessWithoutNullStreams, notify: () => void, count = 1,
  ): Promise<{ success: boolean }[]> {
    const replies = entryReplies(child, count);
    notify();
    await vi.advanceTimersByTimeAsync(200);
    const entries = await replies;
    await vi.advanceTimersByTimeAsync(16);
    return entries;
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
    await writeFile(summary.file, jsonl(header, sessionInfo, history));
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

    await host.prompt(snapshot.agentId, "New history");
    const reopened = await host.open(summary.file);
    expect(reopened.agentId).toBe(snapshot.agentId);
    expect(reopened.messages.at(-1)).toMatchObject({ content: "New history" });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("watches a new session's directory even when its reserved path does not exist yet", async () => {
    const { env, start, watchSessionDirectory } = setup({ flags: ["--streaming"] });
    const snapshot = await host.create(cwd);
    expect(start).toHaveBeenCalledExactlyOnceWith(process.execPath, ["--mode", "rpc"], { cwd, env });
    expect(snapshot).toMatchObject({ cwd, status: "running", messages: [], sessionFile: join(cwd, "fake-persisted.jsonl") });
    expect(existsSync(snapshot.sessionFile!)).toBe(false);
    expect(watchSessionDirectory).toHaveBeenCalledExactlyOnceWith(cwd, expect.any(Function));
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

  it("batches ordered events and reuses the newly persisted session on open", async () => {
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
      ],
    });

    summary.file = join(cwd, "fake-persisted.jsonl");
    await expect(host.open(summary.file)).resolves.toMatchObject({
      agentId, sessionFile: summary.file, messages: [expect.objectContaining({ content: "hello" })],
    });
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
    const { watchers } = setup();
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
    expect(watchers[0].close).toHaveBeenCalledTimes(1);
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
    const { watchers } = setup();
    const { agentId } = await host.open(summary.file);
    const other = await host.create(cwd);
    await expect(host.close(agentId)).resolves.toBeNull();
    await expect(host.abort(agentId)).rejects.toThrow("Unknown pi agent");
    expect(children[0].exitCode).toBe(0);
    expect(children[1].exitCode).toBeNull();
    await host.closeAll();
    expect(children[1].exitCode).toBe(0);
    await expect(host.abort(other.agentId)).rejects.toThrow("Unknown pi agent");
    expect(watchers.map((watcher) => watcher.close.mock.calls.length)).toEqual([1, 1]);
  });

  it("ignores pi's first write to a new session and its subsequent writes", async () => {
    const { watchers, events, start } = setup();
    const { agentId, sessionFile } = await host.create(cwd);
    const filename = basename(sessionFile!);
    await host.prompt(agentId, "first");
    await checkChange(children[0], () => watchers[0].change(filename));
    await host.prompt(agentId, "second");
    await checkChange(children[0], () => watchers[0].change(filename));

    expect(await readFile(sessionFile!, "utf8")).toContain('"content":"second"');
    expect(start).toHaveBeenCalledTimes(1);
    expect(events().map((event) => event.type)).not.toContain("host_external_change");
    expect(events().map((event) => event.type)).not.toContain("host_reloaded");
  });

  it("attaches a watcher on state refresh when the session directory appears", async () => {
    const { watchers, watchSessionDirectory, events } = setup({ flags: ["--missing-session-directory"] });
    const { agentId } = await host.create(cwd);
    expect(watchers).toHaveLength(0);
    await host.prompt(agentId, "first");
    await vi.waitFor(() => expect(watchers).toHaveLength(1));
    expect(watchSessionDirectory).toHaveBeenLastCalledWith(join(cwd, "not-created"), expect.any(Function));
    await checkChange(children[0], () => watchers[0].change("fake-persisted.jsonl"));
    expect(events().map((event) => event.type)).not.toContain("host_reloaded");
  });

  it("reloads an idle process in place after an external append and filters other files", async () => {
    const { env, events, onEvents, start, watchers } = setup();
    const { agentId } = await host.open(summary.file);
    onEvents.mockClear();
    const outside = message("external", "Written outside");
    await appendFile(summary.file, jsonl(outside));
    watchers[0].change("another.jsonl");
    await vi.advanceTimersByTimeAsync(500);
    expect(start).toHaveBeenCalledTimes(1);

    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.waitFor(() => expect(events().at(-1)).toEqual({ type: "host_status", status: "idle", exitReason: undefined }));
    expect(start).toHaveBeenNthCalledWith(2, process.execPath,
      ["--mode", "rpc", "--session", summary.file], { cwd, env });
    expect(onEvents.mock.calls.every(([batch]) => batch.agentId === agentId)).toBe(true);
    expect(events()).toEqual([
      { type: "host_status", status: "starting", exitReason: undefined },
      { type: "host_reloaded", snapshot: expect.objectContaining({
        sessionFile: summary.file, status: "idle", messages: [history.message, outside.message],
      }) },
      { type: "host_status", status: "idle", exitReason: undefined },
    ]);
    expect(children[0].exitCode).toBe(0);
    expect(watchers[0].close).toHaveBeenCalledOnce();
    await expect(host.open(summary.file)).resolves.toMatchObject({ agentId });
  });

  it("notifies once while running and reloads only after agent_settled", async () => {
    const { events, onEvents, start, watchers } = setup();
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "hold");
    for (const id of ["first-external", "second-external"]) {
      await appendFile(summary.file, jsonl(message(id, id)));
      await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    }
    expect(events().filter((event) => event.type === "host_external_change")).toEqual([
      { type: "host_external_change", reloadPending: true },
    ]);
    expect(start).toHaveBeenCalledTimes(1);

    await expect(host.abort(agentId)).resolves.toBeNull();
    await vi.waitFor(() => expect(events().map((event) => event.type)).toContain("host_reloaded"));
    const types = events().map((event) => event.type);
    expect(types.indexOf("host_external_change")).toBeLessThan(types.indexOf("agent_settled"));
    expect(types.indexOf("agent_settled")).toBeLessThan(types.indexOf("host_reloaded"));
    expect(start).toHaveBeenCalledTimes(2);
    expect(onEvents.mock.calls.every(([batch]) => batch.agentId === agentId)).toBe(true);
  });

  it.each(["smaller", "larger", "replaced"])("rereads a %s rewritten session from byte zero", async (rewrite) => {
    const { events, watchers } = setup();
    await host.open(summary.file);
    const size = (await stat(summary.file)).size;
    const outside = message("external", rewrite === "larger" ? "x".repeat(size) : "Rewritten", "root");
    const data = jsonl(header, outside);
    if (rewrite === "replaced") {
      const replacement = join(cwd, "replacement.jsonl");
      await writeFile(replacement, data);
      await rename(replacement, summary.file);
    } else {
      await writeFile(summary.file, data);
    }
    expect(Buffer.byteLength(data) > size).toBe(rewrite === "larger");

    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.waitFor(() => expect(events()).toContainEqual({
      type: "host_reloaded", snapshot: expect.objectContaining({ messages: [outside.message] }),
    }));
  });

  it("leaves a partial final row for the next check, even if split mid-UTF-8", async () => {
    const { events, start, watchers } = setup();
    await host.open(summary.file);
    const outside = message("external", "before 界 after");
    const bytes = Buffer.from(jsonl(outside));
    const split = bytes.indexOf(Buffer.from("界")) + 1;
    await appendFile(summary.file, bytes.subarray(0, split));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    expect(start).toHaveBeenCalledTimes(1);

    await appendFile(summary.file, bytes.subarray(split));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.waitFor(() => expect(events()).toContainEqual({
      type: "host_reloaded", snapshot: expect.objectContaining({ messages: [history.message, outside.message] }),
    }));
  });

  it("waits for a complete tail even when a complete outside entry precedes it", async () => {
    const { events, start, watchers } = setup();
    await host.open(summary.file);
    const first = message("external-1", "first");
    const second = Buffer.from(jsonl(message("external-2", "second", "external-1")));
    await appendFile(summary.file, Buffer.concat([Buffer.from(jsonl(first)), second.subarray(0, 10)]));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.advanceTimersByTimeAsync(500);
    expect(start).toHaveBeenCalledTimes(1);

    await appendFile(summary.file, second.subarray(10));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.waitFor(() => expect(events().map((e) => e.type)).toContain("host_reloaded"));
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("treats an accepted prompt as running before agent_start arrives", async () => {
    const { events, start, watchers } = setup();
    const { agentId } = await host.open(summary.file);
    await expect(host.prompt(agentId, "late-start")).resolves.toEqual({ disposition: "started" });
    await appendFile(summary.file, jsonl(message("external", "outside")));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    expect(start).toHaveBeenCalledTimes(1);
    expect(events()).toContainEqual({ type: "host_status", status: "running", exitReason: undefined });
    expect(events()).toContainEqual({ type: "host_external_change", reloadPending: true });
  });

  it("keeps the session reserved while reloading so a second open cannot start another pi", async () => {
    const { loadRuntime, start, watchers, env } = setup();
    const { agentId } = await host.open(summary.file);
    let release!: () => void;
    loadRuntime.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ path: process.execPath, env });
    }));
    await appendFile(summary.file, jsonl(message("external", "outside")));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.waitFor(() => expect(loadRuntime).toHaveBeenCalledTimes(2));
    await expect(host.open(summary.file)).rejects.toThrow(/reloading/);
    release();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () => expect(await host.open(summary.file)).toMatchObject({ agentId }));
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("refuses to reload a session that was rewritten in a newer format", async () => {
    const { events, start, watchers } = setup();
    await host.open(summary.file);
    summary.supported = false;
    await appendFile(summary.file, jsonl(message("external", "outside")));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.waitFor(() => expect(events()).toContainEqual(expect.objectContaining({
      type: "host_status", status: "exited", exitReason: expect.stringMatching(/newer than this version of Radian/),
    })));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("retries an invalid get_entries cursor with a full request", async () => {
    const { start, watchers } = setup({ flags: ["--reject-first-cursor"] });
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "written here");
    const replies = await checkChange(children[0], () => watchers[0].change(basename(summary.file)), 2);
    expect(replies.map((reply) => reply.success)).toEqual([false, true]);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("does not restart after closing an agent with a debounced change", async () => {
    const { events, start, watchers } = setup();
    const { agentId } = await host.open(summary.file);
    const change = () => watchers[0].change(basename(summary.file));
    await appendFile(summary.file, jsonl(message("external", "outside")));
    change();
    await host.close(agentId);
    change();
    await vi.advanceTimersByTimeAsync(500);

    expect(watchers[0].close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(start).toHaveBeenCalledTimes(1);
    expect(events().map((event) => event.type)).not.toContain("host_reloaded");
  });

  it("rejects new commands while reloading and reports a failed restart as exited", async () => {
    const { events, loadRuntime, start, watchers } = setup();
    const { agentId } = await host.open(summary.file);
    const runtime = Promise.withResolvers<Awaited<ReturnType<typeof loadRuntime>>>();
    loadRuntime.mockReturnValueOnce(runtime.promise);
    await appendFile(summary.file, jsonl(message("external", "outside")));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.waitFor(() => expect(loadRuntime).toHaveBeenCalledTimes(2));
    await expect(host.prompt(agentId, "retry later")).rejects.toThrow("The pi agent is reloading");
    await expect(host.open(summary.file)).rejects.toThrow("The pi agent is reloading");

    runtime.reject(new Error("pi binary disappeared"));
    await vi.waitFor(() => expect(events()).toContainEqual({
      type: "host_status", status: "exited", exitReason: "Could not reload pi: pi binary disappeared",
    }));
    await expect(host.models(agentId)).rejects.toThrow("Could not reload pi: pi binary disappeared");
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("does not spawn a replacement after shutdown begins", async () => {
    const { events, env, loadRuntime, start, watchers } = setup();
    await host.open(summary.file);
    const runtime = Promise.withResolvers<Awaited<ReturnType<typeof loadRuntime>>>();
    loadRuntime.mockReturnValueOnce(runtime.promise);
    await appendFile(summary.file, jsonl(message("external", "outside")));
    await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    await vi.waitFor(() => expect(loadRuntime).toHaveBeenCalledTimes(2));
    await host.closeAll();
    runtime.resolve({ path: process.execPath, env });
    await vi.advanceTimersByTimeAsync(500);

    expect(watchers[0].close).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(events().map((event) => event.type)).not.toContain("host_reloaded");
  });
});
