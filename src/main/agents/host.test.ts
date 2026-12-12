import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEventBatch, SessionSummary, UiAnswer, UiDialog } from "../../shared/contracts";
import { AgentHost, startupModel } from "./host";

const fixture = fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url));
const bridgePath = fileURLToPath(new URL("./bridge/radian-bridge.js", import.meta.url));
const idleMs = 10 * 60_000;
const header = { type: "session", version: 3, id: "session-id" };
const sessionInfo = { type: "session_info", id: "name", parentId: null, name: "Saved conversation" };
const history = message("history", "History 1", sessionInfo.id);
const answer = {
  type: "message", id: "answer", parentId: history.id,
  message: { role: "assistant", content: [{ type: "text", text: "First answer" }], timestamp: 2 },
};
const editText = "  Revise\nwith spacing";
const imageBlock = { type: "image", data: "aGk=", mimeType: "image/png" };
const editContent = [
  { type: "text", text: "  Revise\n" }, imageBlock, { type: "text", text: "with spacing" },
];
const userEdit = { ...message("user-edit", "", answer.id), message: { role: "user", content: editContent, timestamp: 3 } };
const customEdit = { type: "custom_message", id: "custom-edit", parentId: answer.id, content: editContent };
const latest = { ...answer, id: "latest", parentId: userEdit.id };
const emptyUi = { dialogs: [], statuses: {}, widgets: {} };
const select = { id: "select", method: "select", title: "Pick a colour", options: ["red", "blue"] } as const;
const confirm = { id: "confirm", method: "confirm", title: "Continue?", message: "This will take a while." } as const;
const input = { id: "input", method: "input", title: "Name?", placeholder: "Jane" } as const;
const editor = { id: "editor", method: "editor", title: "Edit notes", prefill: "First line\n" } as const;

function message(id: string, content: string, parentId: string = history.id) {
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

  function setup({ flags = [], path = process.execPath, readPiSettings }: {
    flags?: string[]; path?: string; readPiSettings?: () => Promise<unknown>;
  } = {}) {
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
    const trashFile = vi.fn(async (_file: string) => {});
    const onEvents = vi.fn<(batch: AgentEventBatch) => void>();
    const watchers: { change: (filename: string | null) => void; close: ReturnType<typeof vi.fn> }[] = [];
    const watchSessionDirectory = vi.fn((directory: string, change: (filename: string | null) => void) => {
      if (!existsSync(directory)) throw Object.assign(new Error("Directory is missing"), { code: "ENOENT" });
      const watcher = { change, close: vi.fn(), on: vi.fn() };
      watchers.push(watcher);
      return watcher;
    });
    host = new AgentHost({
      bridgePath,
      loadRuntime,
      spawn: start,
      findSession,
      trashFile,
      onEvents,
      readPiSettings,
      clock: { now: Date.now, setTimeout, clearTimeout },
      watchSessionDirectory,
    });
    return {
      env, loadRuntime, start, findSession, trashFile, onEvents, spawned, watchers, watchSessionDirectory,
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

  function requestUi(agentId: string, ...requests: Record<string, unknown>[]) {
    return host.prompt(agentId, `ui ${JSON.stringify(requests)}`);
  }

  function writeNavigationHistory() {
    return appendFile(summary.file, jsonl(answer, userEdit, customEdit, latest));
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
      process.execPath, ["--mode", "rpc", "-e", bridgePath, "--session", summary.file], { cwd, env },
    );
    expect(concurrent.agentId).toBe(snapshot.agentId);
    expect(snapshot).toEqual({
      agentId: expect.any(String),
      cwd,
      sessionFile: summary.file,
      sessionName: "Saved conversation",
      model: { provider: "fake", id: "one", name: "Model One", reasoning: true, contextWindow: 4096, input: ["text", "image"] },
      thinkingLevel: "medium",
      status: "idle",
      messages: [{ role: "user", content: "History 1", timestamp: 1 }],
      ui: emptyUi,
    });

    await host.prompt(snapshot.agentId, "New history");
    const reopened = await host.open(summary.file);
    expect(reopened.agentId).toBe(snapshot.agentId);
    expect(reopened.messages.at(-1)).toMatchObject({ content: "New history" });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("renames a session in its file when no pi has it open", async () => {
    const { start } = setup();
    await host.renameSession(summary.file, "Renamed offline");
    expect(start).not.toHaveBeenCalled();
    const lines = (await readFile(summary.file, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(lines.at(-1)).toMatchObject({ type: "session_info", parentId: history.id, name: "Renamed offline" });
  });

  it("renames a session through the pi that has it open", async () => {
    setup();
    const { agentId } = await host.open(summary.file);
    await host.renameSession(summary.file, "Renamed live");
    await vi.advanceTimersByTimeAsync(16);
    expect((await host.open(summary.file)).sessionName).toBe("Renamed live");
    expect((await host.open(summary.file)).agentId).toBe(agentId);
  });

  it("closes the pi that has a session open before moving its file to the Trash", async () => {
    const { trashFile, events } = setup();
    await host.open(summary.file);
    await host.deleteSession(summary.file);
    expect(trashFile).toHaveBeenCalledExactlyOnceWith(summary.file);
    expect(events()).toContainEqual(expect.objectContaining({ type: "host_status", status: "exited" }));
    await expect(host.deleteSession(join(cwd, "missing.jsonl"))).rejects.toThrow("not in the index");
  });

  it("lists login providers through an idle agent without forwarding bridge statuses", async () => {
    const { start, events } = setup();
    await host.create(cwd);
    await expect(host.providers()).resolves.toEqual([
      { id: "fake", name: "Fake Models", methods: ["account", "apiKey"], configured: false },
    ]);
    expect(start).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(16);
    expect(events().map(({ type }) => type)).toContain("test_prompt");
    expect(events().map(({ type }) => type)).not.toContain("host_ui_status");
  });

  it("uses and closes a no-session process when no agents are open", async () => {
    const { env, start } = setup();
    await expect(host.providers()).resolves.toEqual([expect.objectContaining({ id: "fake" })]);
    expect(start).toHaveBeenCalledExactlyOnceWith(
      process.execPath, ["--mode", "rpc", "--no-session", "-e", bridgePath], { cwd: homedir(), env },
    );
    expect(children[0].exitCode).toBe(0);
  });

  it("always lists packages in an offline query process and only forwards contract fields", async () => {
    const { env, start } = setup();
    await host.open(summary.file);
    await expect(host.packages()).resolves.toStrictEqual({
      packages: [{
        source: "npm:example", name: "example", enabled: true, partial: false, toggleable: true,
        resources: [{ type: "extension", path: join(homedir(), "example.js"), enabled: true }],
      }],
      local: [],
      installFailures: [{ source: "npm:missing", message: "Not installed" }],
    });
    expect(start).toHaveBeenNthCalledWith(2, process.execPath,
      ["--mode", "rpc", "--no-session", "--no-extensions", "-e", bridgePath], { cwd: homedir(), env: { ...env, PI_OFFLINE: "1" } });
    expect(children[1].exitCode).toBe(0);
    expect((await host.startupCatalog()).commands.map(({ name }) => name)).not.toContain("radian-packages");
    expect(start).toHaveBeenNthCalledWith(3, process.execPath,
      ["--mode", "rpc", "--no-session", "-e", bridgePath], { cwd: homedir(), env: { FAKE_PI: "1" } });
  });

  it("checks package updates in a query process that starts offline, so it installs nothing", async () => {
    const { env, start } = setup();
    await expect(host.packageUpdates()).resolves.toStrictEqual([
      { source: "npm:example", latest: "2.0.0" }, { source: "git:github.com/me/kit" },
    ]);
    expect(start).toHaveBeenCalledExactlyOnceWith(process.execPath,
      ["--mode", "rpc", "--no-session", "--no-extensions", "-e", bridgePath], { cwd: homedir(), env: { ...env, PI_OFFLINE: "1" } });
    expect(children[0].exitCode).toBe(0);
  });

  it("rejects an invalid package update list", async () => {
    setup({ flags: ["--invalid-packages"] });
    await expect(host.packageUpdates()).rejects.toThrow("invalid package list");
  });

  it.each([
    ["--bridge-template", "pi did not load the Radian bridge"],
    ["--invalid-packages", "invalid package list"],
  ])("rejects a package query with %s and closes its process", async (flag, message) => {
    setup({ flags: [flag] });
    await expect(host.packages()).rejects.toThrow(message);
    expect(children[0].exitCode).toBe(0);
  });

  it("queries compaction model windows in a short-lived pi without using an open session", async () => {
    const { env, start } = setup();
    await host.open(summary.file);
    await expect(host.availableModels()).resolves.toEqual([
      { provider: "fake", id: "one", name: "Model One", reasoning: true, contextWindow: 4096, input: ["text", "image"] },
    ]);
    expect(start).toHaveBeenNthCalledWith(2, process.execPath,
      ["--mode", "rpc", "--no-session", "-e", bridgePath], { cwd: homedir(), env });
    expect(children[1].exitCode).toBe(0);
  });

  it.each(["--no-bridge", "--bridge-template"])("refuses to send a provider prompt with %s", async (flag) => {
    const { events } = setup({ flags: [flag] });
    await host.create(cwd);
    await expect(host.providers()).rejects.toThrow("pi did not load the Radian bridge");
    await vi.advanceTimersByTimeAsync(16);
    expect(events().map(({ type }) => type)).not.toContain("test_prompt");
  });

  it("reports an older pi's provider registry error and closes the temporary process", async () => {
    setup({ flags: ["--old-provider-registry"] });
    await expect(host.providers()).rejects.toThrow("does not expose the login provider registry");
    expect(children[0].exitCode).toBe(0);
  });

  it("refreshes an idle agent immediately and a running agent after its turn settles", async () => {
    const { events, start } = setup();
    const { agentId: idle } = await host.create(cwd);
    const { agentId: running } = await host.create(cwd);
    await host.prompt(running, "hold");
    host.refreshModels();
    expect((await host.models(idle)).models.map(({ id }) => id)).toEqual(["one", "signed-in"]);
    expect((await host.models(running)).models.map(({ id }) => id)).toEqual(["one"]);
    await host.abort(running);
    expect((await host.models(running)).models.map(({ id }) => id)).toEqual(["one", "signed-in"]);
    await vi.advanceTimersByTimeAsync(16);
    expect(events().filter(({ type }) => (type as string) === "test_models_refreshed")).toHaveLength(2);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("skips a missing refresh bridge", async () => {
    const { events } = setup({ flags: ["--no-bridge"] });
    const { agentId } = await host.create(cwd);
    host.refreshModels();
    expect((await host.models(agentId)).models).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(16);
    expect(events().map(({ type }) => type)).not.toContain("test_prompt");
  });

  it("logs and ignores an older pi's missing refresh method", async () => {
    setup({ flags: ["--no-refresh-registry"] });
    const { agentId } = await host.create(cwd);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      host.refreshModels();
      expect((await host.models(agentId)).models).toHaveLength(1);
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        "[agents] could not refresh pi models after login:",
        expect.objectContaining({ message: "This version of pi does not support refreshing the model registry." }),
      );
    } finally {
      warning.mockRestore();
    }
  });

  it("watches a new session's directory even when its reserved path does not exist yet", async () => {
    const { env, start, watchSessionDirectory } = setup({ flags: ["--streaming"] });
    const snapshot = await host.create(cwd);
    expect(start).toHaveBeenCalledExactlyOnceWith(process.execPath, ["--mode", "rpc", "-e", bridgePath], { cwd, env });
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

  it("opens the four dialog methods in order and forwards their answers verbatim", async () => {
    const { events, onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    const dialogs: UiDialog[] = [{ ...select, options: [...select.options] }, confirm, input, editor];
    const answers: UiAnswer[] = [{ value: "blue" }, { confirmed: false }, { value: "" }, { value: " New\nline " }];
    onEvents.mockClear();

    await requestUi(agentId, ...dialogs);
    const snapshot = await host.open(summary.file);
    expect(snapshot.ui.dialogs).toEqual(dialogs);
    expect(events()).toEqual(dialogs.map((dialog) => ({ type: "host_dialog_opened", dialog })));
    onEvents.mockClear();

    for (const [i, { id }] of dialogs.entries()) {
      await expect(host.answerDialog(agentId, id, answers[i])).resolves.toBeNull();
      expect((await host.open(summary.file)).ui.dialogs).toEqual(dialogs.slice(i + 1));
    }

    expect(snapshot.ui.dialogs).toEqual(dialogs);
    expect(events()).toEqual(dialogs.flatMap(({ id }, i) => [
      { type: "host_dialog_closed", id, reason: "answered" },
      { type: "test_ui_response", response: { type: "extension_ui_response", id, ...answers[i] } },
    ]));
  });

  it("rejects mismatched answers, unknown options, and repeat answers without sending them to pi", async () => {
    const { events, onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    await requestUi(agentId, select, confirm, input, editor);
    await host.open(summary.file);
    onEvents.mockClear();

    await expect(host.answerDialog(agentId, confirm.id, { value: "yes" })).rejects.toThrow("boolean confirmation");
    for (const { id } of [select, input, editor])
      await expect(host.answerDialog(agentId, id, { confirmed: false })).rejects.toThrow("string value");
    await expect(host.answerDialog(agentId, select.id, { value: "green" })).rejects.toThrow("value from its options");
    expect((await host.open(summary.file)).ui.dialogs).toHaveLength(4);
    expect(events()).toEqual([]);

    await host.answerDialog(agentId, select.id, { cancelled: true });
    await expect(host.answerDialog(agentId, select.id, { value: "red" }))
      .rejects.toThrow("This dialog is no longer waiting for an answer");
    await host.open(summary.file);
    expect(events()).toEqual([
      { type: "host_dialog_closed", id: select.id, reason: "answered" },
      { type: "test_ui_response", response: { type: "extension_ui_response", id: select.id, cancelled: true } },
    ]);
  });

  it("warns and cancels malformed dialogs without opening them", async () => {
    const { events, onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onEvents.mockClear();

    try {
      const badRequests = [
        { id: select.id, method: select.method, title: select.title },
        { ...confirm, title: null },
        { ...input, placeholder: false },
        { ...editor, prefill: [] },
      ];
      await requestUi(agentId, ...badRequests, { ...confirm, id: 1 }, { ...input, method: null });
      expect((await host.open(summary.file)).ui).toEqual(emptyUi);
      expect(warn).toHaveBeenCalledTimes(badRequests.length);
      expect(events()).toEqual(badRequests.map(({ id }) => ({
        type: "test_ui_response", response: { type: "extension_ui_response", id, cancelled: true },
      })));
    } finally {
      warn.mockRestore();
    }
  });

  it("expires a dialog at its deadline without replying to pi", async () => {
    const { events, onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    onEvents.mockClear();
    const deadline = Date.now() + 100;
    await requestUi(agentId, { ...confirm, timeout: 100 });
    await vi.advanceTimersByTimeAsync(99);
    expect((await host.open(summary.file)).ui.dialogs).toEqual([{ ...confirm, deadline }]);
    expect(events()).toEqual([{ type: "host_dialog_opened", dialog: { ...confirm, deadline } }]);

    await vi.advanceTimersByTimeAsync(1);
    await expect(host.answerDialog(agentId, confirm.id, { confirmed: true }))
      .rejects.toThrow("This dialog is no longer waiting for an answer");
    expect((await host.open(summary.file)).ui.dialogs).toEqual([]);
    expect(events().slice(1)).toEqual([{ type: "host_dialog_closed", id: confirm.id, reason: "expired" }]);
  });

  it.each([0, -1, null, "100"])("opens a dialog without a deadline when timeout is %j", async (timeout) => {
    const { events } = setup();
    const { agentId } = await host.open(summary.file);
    await requestUi(agentId, { ...confirm, timeout });
    await vi.advanceTimersByTimeAsync(1_000);
    const { ui } = await host.open(summary.file);
    expect(ui.dialogs).toStrictEqual([confirm]);
    expect(events().filter((event) => event.type === "host_dialog_closed")).toEqual([]);
  });

  it("keeps idle and running dialogs through settle and cancels both before sending abort", async () => {
    const { events, onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    await requestUi(agentId, input);
    await host.prompt(agentId, "hold");
    await requestUi(agentId, { ...confirm, timeout: 100 });
    await host.prompt(agentId, "settle");
    const { status, ui } = await host.open(summary.file);
    expect(status).toBe("idle");
    expect(ui.dialogs.map(({ id }) => id)).toEqual([input.id, confirm.id]);
    expect(events().filter((event) => event.type === "host_dialog_closed")).toEqual([]);
    onEvents.mockClear();

    await host.prompt(agentId, "hold");
    await expect(host.abort(agentId)).resolves.toEqual({ queued: { steering: [], followUp: [] } });
    await vi.advanceTimersByTimeAsync(100);
    expect((await host.open(summary.file)).ui.dialogs).toEqual([]);
    expect(events().filter(({ type }) =>
      type === "host_dialog_closed" || type === "test_ui_response" || type === "agent_settled",
    )).toEqual([
      { type: "host_dialog_closed", id: input.id, reason: "aborted" },
      { type: "host_dialog_closed", id: confirm.id, reason: "aborted" },
      { type: "test_ui_response", response: { type: "extension_ui_response", id: input.id, cancelled: true } },
      { type: "test_ui_response", response: { type: "extension_ui_response", id: confirm.id, cancelled: true } },
      { type: "agent_settled", aborted: true },
    ]);
  });

  it("cancels dialogs that open while a Stop is still in flight instead of showing them", async () => {
    const { events, onEvents } = setup({ flags: ["--dialog-on-abort"] });
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "hold");
    onEvents.mockClear();
    await expect(host.abort(agentId)).resolves.toEqual({ queued: { steering: [], followUp: [] } });
    await vi.advanceTimersByTimeAsync(100);
    expect((await host.open(summary.file)).ui.dialogs).toEqual([]);
    expect(events().filter(({ type }) => type.startsWith("host_dialog") || type === "test_ui_response")).toEqual([
      { type: "test_ui_response", response: { type: "extension_ui_response", id: "late-dialog", cancelled: true } },
    ]);
    // Once Stop has finished, dialogs show again.
    await requestUi(agentId, input);
    expect((await host.open(summary.file)).ui.dialogs).toEqual([input]);
  });

  it("forwards UI notifications, stores statuses and widgets, and clears their keys", async () => {
    const { events, onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    onEvents.mockClear();
    const widget = { lines: ["First", "Second"], placement: "belowEditor" };
    const defaultWidget = { lines: ["Default"], placement: "aboveEditor" };

    await requestUi(agentId,
      { id: "default", method: "notify", message: "Default notification" },
      { id: "warning", method: "notify", message: "Warning notification", notifyType: "warning" },
      { id: "error", method: "notify", message: "Error notification", notifyType: "error" },
      { id: "invalid", method: "notify", message: "Invalid level", notifyType: "debug" },
      { id: "status-1", method: "setStatus", statusKey: "extension", statusText: "Working" },
      { id: "status-2", method: "setStatus", statusKey: "another", statusText: "Ready" },
      { id: "widget-1", method: "setWidget", widgetKey: "extension", widgetLines: widget.lines,
        widgetPlacement: widget.placement },
      { id: "widget-2", method: "setWidget", widgetKey: "another", widgetLines: defaultWidget.lines },
      { id: "draft", method: "set_editor_text", text: " Draft\n" },
      { id: "title", method: "setTitle", title: "Ignored" },
      { id: "unknown", method: "future_method" },
    );
    expect((await host.open(summary.file)).ui).toEqual({
      dialogs: [],
      statuses: { extension: "Working", another: "Ready" },
      widgets: { extension: widget, another: defaultWidget },
    });
    expect(events()).toEqual([
      { type: "host_ui_notify", message: "Default notification", level: "info" },
      { type: "host_ui_notify", message: "Warning notification", level: "warning" },
      { type: "host_ui_notify", message: "Error notification", level: "error" },
      { type: "host_ui_notify", message: "Invalid level", level: "info" },
      { type: "host_ui_status", key: "extension", text: "Working" },
      { type: "host_ui_status", key: "another", text: "Ready" },
      { type: "host_ui_widget", key: "extension", widget },
      { type: "host_ui_widget", key: "another", widget: defaultWidget },
      { type: "host_ui_editor_text", text: " Draft\n" },
    ]);
    onEvents.mockClear();

    await requestUi(agentId,
      { id: "status-del-1", method: "setStatus", statusKey: "extension" },
      { id: "status-del-2", method: "setStatus", statusKey: "another", statusText: false },
      { id: "widget-bad", method: "setWidget", widgetKey: "another", widgetLines: ["Invalid", 3] },
      { id: "widget-del", method: "setWidget", widgetKey: "extension" },
    );
    expect((await host.open(summary.file)).ui).toEqual({
      dialogs: [], statuses: {}, widgets: { another: defaultWidget },
    });
    expect(events()).toEqual([
      { type: "host_ui_status", key: "extension" },
      { type: "host_ui_status", key: "another" },
      { type: "host_ui_widget", key: "extension" },
    ]);
  });

  it.each(["close", "exit"])("clears dialog timers without close events on process %s", async (action) => {
    const { events } = setup();
    const { agentId } = await host.open(summary.file);
    await requestUi(agentId, { ...input, timeout: 1_000 });
    const [child] = children;
    if (action === "close") {
      await host.close(agentId);
    } else {
      const closed = once(child, "close");
      child.kill("SIGKILL");
      await closed;
    }
    await vi.advanceTimersByTimeAsync(16);
    expect(events().filter((event) => event.type === "host_dialog_closed")).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    await expect(host.answerDialog(agentId, input.id, { value: "Late" }))
      .rejects.toThrow("This dialog is no longer waiting for an answer");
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
      models: [{ provider: "another-provider", id: "one", name: "Model One", reasoning: true, contextWindow: 4096, input: ["text", "image"] }],
      current: { provider: "another-provider", id: "one", name: "Model One", reasoning: true, contextWindow: 4096, input: ["text", "image"] },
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

  it("keeps an idle process alive until its last dialog closes", async () => {
    setup();
    const { agentId } = await host.open(summary.file);
    await requestUi(agentId, confirm);
    const [child] = children;
    await vi.advanceTimersByTimeAsync(idleMs + 1);
    expect(child.stdin.writableEnded).toBe(false);

    await host.answerDialog(agentId, confirm.id, { confirmed: true });
    const closed = once(child, "close");
    await vi.advanceTimersByTimeAsync(idleMs);
    await closed;
    expect(child.exitCode).toBe(0);
  });

  it("keeps running agents alive, passes streaming behavior, and reclaims them after an abort", async () => {
    setup();
    const { agentId } = await host.create(cwd);
    const [child] = children;
    await host.prompt(agentId, "hold");
    await expect(host.prompt(agentId, "while running", "followUp")).resolves.toEqual({ disposition: "queued" });
    await vi.advanceTimersByTimeAsync(idleMs + 1);
    expect(child.stdin.writableEnded).toBe(false);
    // pi would run queued messages after the abort, so they come back out first.
    await expect(host.abort(agentId)).resolves.toEqual({ queued: { steering: [], followUp: ["while running"] } });
    const closed = once(child, "close");
    await vi.advanceTimersByTimeAsync(idleMs);
    await closed;
    expect(child.exitCode).toBe(0);
  });

  it("clears the queue before aborting and can hand queued text back without stopping", async () => {
    const { events, onEvents } = setup();
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "hold");
    await host.prompt(agentId, "change course", "steer");
    await host.prompt(agentId, "then summarize", "followUp");
    await expect(host.dequeue(agentId)).resolves.toEqual({ steering: ["change course"], followUp: ["then summarize"] });
    await host.prompt(agentId, "again", "followUp");
    onEvents.mockClear();
    await expect(host.abort(agentId)).resolves.toEqual({ queued: { steering: [], followUp: ["again"] } });
    await vi.advanceTimersByTimeAsync(16);
    expect(events().filter(({ type }) => type === "test_abort")).toEqual([{ type: "test_abort", queued: 0 }]);
  });

  it("refuses new messages while Stop is clearing the queue", async () => {
    setup({ flags: ["--slow-clear-queue"] });
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "hold");
    await host.prompt(agentId, "queued", "followUp");
    const stopping = host.abort(agentId);
    await expect(host.prompt(agentId, "slipped in", "followUp")).rejects.toThrow("pi is stopping");
    await expect(stopping).resolves.toEqual({ queued: { steering: [], followUp: ["queued"] } });
    await expect(host.prompt(agentId, "after stop")).resolves.toBeDefined();
  });

  it("returns the cleared queue even when pi rejects the abort", async () => {
    setup({ flags: ["--fail-abort"] });
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "hold");
    await host.prompt(agentId, "keep me", "steer");
    await expect(host.abort(agentId)).resolves.toEqual({
      queued: { steering: ["keep me"], followUp: [] },
      error: "abort failed",
    });
  });

  it("reports session stats and compacts only while idle", async () => {
    setup();
    const { agentId } = await host.open(summary.file);
    await expect(host.stats(agentId)).resolves.toEqual({
      userMessages: 1, assistantMessages: 2, toolCalls: 3,
      tokens: { input: 100, output: 20, cacheRead: 50, cacheWrite: 5, total: 175 }, cost: 0.25,
      context: { tokens: null, window: 4096, percent: null },
    });
    await expect(host.compact(agentId, "keep the plan")).resolves.toEqual({ tokensBefore: 3000, estimatedTokensAfter: 400 });
    await host.prompt(agentId, "hold");
    await expect(host.compact(agentId)).rejects.toThrow("Wait for pi to finish");
  });

  it("reports the threshold the running pi loaded, until a settings reload picks up the new one", async () => {
    const readPiSettings = vi.fn<() => Promise<unknown>>().mockResolvedValue({
      compaction: { reserveTokens: 2_000, modelOverrides: { "fake/one": { reserveTokens: 1_000 } } },
    });
    const { events } = setup({ readPiSettings });
    const { agentId } = await host.open(summary.file);
    expect((await host.stats(agentId)).context?.autoCompactAt).toBe(3096);
    await host.setModel(agentId, "fake", "two");
    expect((await host.stats(agentId)).context?.autoCompactAt).toBe(2096);

    // The file changed, but this pi still runs with what it read at start.
    readPiSettings.mockResolvedValue({ compaction: { enabled: false } });
    expect((await host.stats(agentId)).context).not.toHaveProperty("autoCompactPending");
    await host.prompt(agentId, "hold");
    host.reloadForSettings();
    expect((await host.stats(agentId)).context).toMatchObject({ autoCompactAt: 2096, autoCompactPending: true });
    await host.abort(agentId);
    await vi.waitFor(() => expect(events()).toContainEqual(expect.objectContaining({ type: "host_reloaded", reason: "settings" })));
    expect((await host.stats(agentId)).context).not.toHaveProperty("autoCompactAt");
    expect((await host.stats(agentId)).context).not.toHaveProperty("autoCompactPending");

    readPiSettings.mockRejectedValue(new Error("Settings unavailable"));
    const other = await host.create(cwd);
    expect((await host.stats(other.agentId)).context).not.toHaveProperty("autoCompactAt");
  });

  it("refuses to compact while a sent prompt is still unanswered", async () => {
    setup();
    const { agentId } = await host.open(summary.file);
    const pending = host.prompt(agentId, "slow-hook");
    await expect(host.compact(agentId)).rejects.toThrow("Wait for pi to finish");
    await pending;
    await expect(host.compact(agentId)).resolves.toMatchObject({ tokensBefore: 3000 });
  });

  it("does not reclaim an idle pi while a long compaction is in flight", async () => {
    setup({ flags: ["--slow-compact"] });
    const { agentId } = await host.open(summary.file);
    const [child] = children;
    const compacting = host.compact(agentId);
    await vi.advanceTimersByTimeAsync(idleMs + 1);
    expect(child.stdin.writableEnded).toBe(false);
    await compacting;
    // The idle period starts over once compaction finishes.
    await vi.advanceTimersByTimeAsync(idleMs - 1);
    expect(child.stdin.writableEnded).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.stdin.writableEnded).toBe(true);
  });

  it("lists entries in append order, folds labels onto their targets, and exposes only summaries", async () => {
    const timestamp = (second: number) => `2026-11-29T01:00:${String(second).padStart(2, "0")}.000Z`;
    const longText = "x".repeat(250);
    const entries = [
      { ...sessionInfo, timestamp: timestamp(1) },
      { ...userEdit, parentId: sessionInfo.id, timestamp: timestamp(2), message: {
        ...userEdit.message, content: [{ type: "text", text: `  First\t\n${longText}` }, imageBlock],
      } },
      { ...customEdit, parentId: sessionInfo.id, timestamp: timestamp(3) },
      { ...answer, parentId: userEdit.id, timestamp: timestamp(4), message: {
        ...answer.message, content: [{ type: "thinking", thinking: "private reasoning" }, ...answer.message.content],
      } },
      { type: "message", id: "tool", parentId: answer.id, timestamp: timestamp(5),
        message: { role: "toolResult", content: [{ type: "text", text: "tool output" }] } },
      { type: "branch_summary", id: "branch", parentId: customEdit.id, timestamp: timestamp(6), summary: "Branch\n summary" },
      { type: "compaction", id: "compact", parentId: "tool", timestamp: timestamp(2), summary: "  Compact summary  " },
      { type: "label", id: "label", parentId: "compact", timestamp: timestamp(8), targetId: "branch", label: "Bookmark" },
    ];
    await writeFile(summary.file, jsonl(header, ...entries));
    setup();
    const { agentId } = await host.open(summary.file);
    const tree = await host.tree(agentId);
    const byId = new Map(entries.map(({ id, parentId, timestamp }) => [id, { id, parentId, timestamp }]));
    expect(tree).toStrictEqual({
      leafId: "label",
      entries: [
        { ...byId.get(sessionInfo.id), kind: "other" },
        { ...byId.get(userEdit.id), kind: "user", preview: `First ${"x".repeat(194)}`, hasImages: true },
        { ...byId.get(customEdit.id), kind: "custom", preview: "Revise with spacing", hasImages: true },
        { ...byId.get(answer.id), kind: "assistant", preview: "First answer" },
        { ...byId.get("tool"), kind: "tool" },
        { ...byId.get("branch"), kind: "branchSummary", preview: "Branch summary", label: "Bookmark" },
        { ...byId.get("compact"), kind: "compaction", preview: "Compact summary" },
        { ...byId.get("label"), kind: "other" },
      ],
    });
    expect(JSON.stringify(tree)).not.toMatch(/aGk=|private reasoning|tool output/);
    expect(JSON.stringify(tree)).not.toContain(longText);
  });

  it.each([userEdit.id, customEdit.id, answer.id])("moves to %s and returns full text only for editable messages", async (targetId) => {
    const { events } = setup();
    await writeNavigationHistory();
    const { agentId } = await host.open(summary.file);
    await requestUi(agentId, { id: "normal-status", method: "setStatus", statusKey: "normal", statusText: "Visible" });
    // Images in the edited message come back too, so resending keeps them.
    await expect(host.navigate(agentId, targetId)).resolves.toEqual(
      targetId === answer.id ? {} : { editorText: editText, editorImages: [{ data: "aGk=", mimeType: "image/png" }] },
    );
    await expect(host.tree(agentId)).resolves.toMatchObject({ leafId: answer.id });
    const snapshot = await host.open(summary.file);
    expect(snapshot.ui.statuses).toEqual({ normal: "Visible" });
    expect(events().filter(({ type }) => type === "host_navigated")).toEqual([
      { type: "host_navigated", leafId: answer.id, messages: [history.message, answer.message] },
    ]);
    expect(events().filter(({ type }) => type === "host_ui_status")).toEqual([
      { type: "host_ui_status", key: "normal", text: "Visible" },
    ]);
  });

  it("leaves the current user leaf and editor alone without dispatching the bridge", async () => {
    const { events } = setup();
    const { agentId } = await host.open(summary.file);
    await expect(host.navigate(agentId, history.id, true)).resolves.toEqual({});
    await vi.advanceTimersByTimeAsync(16);
    expect(events().map(({ type }) => type)).not.toContain("host_navigated");
    expect(events().map(({ type }) => type)).not.toContain("test_prompt");
  });

  it.each([
    ["--streaming", "Wait for pi to finish"],
    ["--compacting", "Wait for compaction to finish"],
    ["--no-bridge", "Branch switching is unavailable"],
    ["--bridge-template", "Branch switching is unavailable"],
  ])("refuses navigation without sending a prompt when pi has %s", async (flag, error) => {
    const { events } = setup({ flags: [flag] });
    const { agentId } = await host.open(summary.file);
    await expect(host.navigate(agentId, sessionInfo.id)).rejects.toThrow(error);
    await vi.advanceTimersByTimeAsync(16);
    expect(events().map(({ type }) => type)).not.toContain("test_prompt");
    expect(events().map(({ type }) => type)).not.toContain("host_navigated");
  });

  it("refuses navigation while a prompt, a manual compaction or an extension dialog is in flight", async () => {
    const { events } = setup({ flags: ["--slow-compact"] });
    const { agentId } = await host.open(summary.file);
    const prompting = host.prompt(agentId, "slow-hook");
    await expect(host.navigate(agentId, sessionInfo.id)).rejects.toThrow("Wait for pi to finish");
    await prompting;
    const compacting = host.compact(agentId);
    await expect(host.navigate(agentId, sessionInfo.id)).rejects.toThrow("Wait for compaction to finish");
    await compacting;
    await requestUi(agentId, confirm);
    await expect(host.navigate(agentId, sessionInfo.id)).rejects.toThrow("pending dialog");
    await vi.advanceTimersByTimeAsync(16);
    expect(events().map(({ type }) => type)).not.toContain("test_prompt");
    expect(events().map(({ type }) => type)).not.toContain("host_navigated");
  });

  it.each([
    ["--fail-navigation", "Fake navigation failed"],
    ["--cancel-navigation", "Branch switching was cancelled"],
  ])("rejects %s without publishing a navigation or bridge status", async (flag, error) => {
    const { events } = setup({ flags: [flag] });
    const { agentId } = await host.open(summary.file);
    await expect(host.navigate(agentId, sessionInfo.id)).rejects.toThrow(error);
    await expect(host.tree(agentId)).resolves.toMatchObject({ leafId: history.id });
    await vi.advanceTimersByTimeAsync(16);
    expect(events().map(({ type }) => type)).not.toContain("host_navigated");
    expect(events().map(({ type }) => type)).not.toContain("host_ui_status");
  });

  it("waits for the bridge without a timeout, but fails if pi exits", async () => {
    const { events } = setup({ flags: ["--hang-navigation"] });
    const { agentId } = await host.open(summary.file);
    const navigation = host.navigate(agentId, sessionInfo.id, true);
    const rejected = expect(navigation).rejects.toThrow("pi exited");
    await vi.waitFor(() => expect(events().some(({ type }) => type === "test_prompt")).toBe(true));
    await expect(host.prompt(agentId, "racing prompt")).rejects.toThrow("current branch switch");
    await expect(host.navigate(agentId, sessionInfo.id)).rejects.toThrow("current branch switch");
    await vi.advanceTimersByTimeAsync(idleMs + 1);
    expect(children[0].stdin.writableEnded).toBe(false);
    children[0].kill("SIGKILL");
    await rejected;
    expect(events().map(({ type }) => type)).not.toContain("host_navigated");
  });

  it.each([false, true])("pins a position that was not appended (summarize=%s) until the next run starts", async (summarize) => {
    setup();
    await writeNavigationHistory();
    const { agentId } = await host.open(summary.file);
    const [child] = children;
    if (summarize) await host.navigate(agentId, sessionInfo.id);
    await host.navigate(agentId, answer.id, summarize);
    expect((await host.tree(agentId)).leafId).toBe(answer.id);
    await vi.advanceTimersByTimeAsync(idleMs + 1);
    expect(child.stdin.writableEnded).toBe(false);
    await requestUi(agentId);
    await vi.advanceTimersByTimeAsync(idleMs + 1);
    expect(child.stdin.writableEnded).toBe(false);

    await host.prompt(agentId, "hold");
    const entry = JSON.parse((await readFile(summary.file, "utf8")).trimEnd().split("\n").at(-1)!);
    expect(entry.parentId).toBe(answer.id);
    await host.abort(agentId);
    const closed = once(child, "close");
    await vi.advanceTimersByTimeAsync(idleMs);
    await closed;
    expect(child.exitCode).toBe(0);
  });

  it("recognizes a saved branch summary as its own write and reclaims the idle process", async () => {
    const { events, start, watchers } = setup();
    await writeNavigationHistory();
    const { agentId } = await host.open(summary.file);
    const [child] = children;
    await host.navigate(agentId, answer.id, true, "Summary instructions");
    const summaryEntry = JSON.parse((await readFile(summary.file, "utf8")).trimEnd().split("\n").at(-1)!);
    expect(summaryEntry).toMatchObject({ type: "branch_summary", parentId: answer.id, summary: "Summary instructions" });
    await checkChange(child, () => watchers[0].change(basename(summary.file)));
    expect(events()).toContainEqual({ type: "host_navigated", leafId: summaryEntry.id,
      messages: [history.message, answer.message, { role: "branchSummary", summary: "Summary instructions" }] });
    expect(events().map(({ type }) => type)).not.toContain("host_external_change");
    expect(start).toHaveBeenCalledTimes(1);

    const closed = once(child, "close");
    await vi.advanceTimersByTimeAsync(idleMs);
    await closed;
    expect(child.exitCode).toBe(0);
  });

  it("resumes idle reclamation when switching back to the last appended entry without a summary", async () => {
    setup();
    await writeNavigationHistory();
    const { agentId } = await host.open(summary.file);
    const [child] = children;
    await host.navigate(agentId, answer.id);
    await host.navigate(agentId, latest.id);
    const closed = once(child, "close");
    await vi.advanceTimersByTimeAsync(idleMs);
    await closed;
    expect(child.exitCode).toBe(0);
  });

  it("sends attached images to pi as image content", async () => {
    const { events } = setup();
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "", undefined, [{ data: "aGk=", mimeType: "image/png" }]);
    await vi.advanceTimersByTimeAsync(16);
    expect(events().filter(({ type }) => type === "test_prompt")).toEqual([
      { type: "test_prompt", message: "", images: [{ type: "image", data: "aGk=", mimeType: "image/png" }] },
    ]);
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
      ["--mode", "rpc", "-e", bridgePath, "--session", summary.file], { cwd, env });
    expect(onEvents.mock.calls.every(([batch]) => batch.agentId === agentId)).toBe(true);
    expect(events()).toEqual([
      { type: "host_status", status: "starting", exitReason: undefined },
      { type: "host_reloaded", reason: "external", snapshot: expect.objectContaining({
        sessionFile: summary.file, status: "idle", messages: [history.message, outside.message],
      }) },
      { type: "host_status", status: "idle", exitReason: undefined },
    ]);
    expect(children[0].exitCode).toBe(0);
    expect(watchers[0].close).toHaveBeenCalledOnce();
    await expect(host.open(summary.file)).resolves.toMatchObject({ agentId });
  });

  it.each(["idle", "running"])("reloads for settings when %s without an external change notice", async (status) => {
    const { env, events, onEvents, start } = setup();
    const { agentId } = await host.open(summary.file);
    onEvents.mockClear();
    if (status === "running") await host.prompt(agentId, "hold");

    host.reloadForSettings();
    if (status === "running") {
      await vi.advanceTimersByTimeAsync(500);
      expect(start).toHaveBeenCalledOnce();
      expect(events().map((event) => event.type)).not.toContain("host_reloaded");
      await host.abort(agentId);
    }

    await vi.waitFor(() => expect(events()).toContainEqual({
      type: "host_reloaded", reason: "settings", snapshot: expect.objectContaining({ sessionFile: summary.file, status: "idle" }),
    }));
    const types = events().map(({ type }) => type);
    expect(types).not.toContain("host_external_change");
    if (status === "running") {
      expect(types).toContain("agent_settled");
      expect(types.indexOf("agent_settled")).toBeLessThan(types.indexOf("host_reloaded"));
    }
    expect(start).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenNthCalledWith(2, process.execPath,
      ["--mode", "rpc", "-e", bridgePath, "--session", summary.file], { cwd, env });
    await expect(host.open(summary.file)).resolves.toMatchObject({ agentId });
  });

  it("moves a running session to an updated pi once it settles, without a settings notice", async () => {
    const { events, start } = setup();
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "hold");
    host.reloadForUpdate();
    expect((await host.stats(agentId)).context).not.toHaveProperty("autoCompactPending");
    await vi.advanceTimersByTimeAsync(500);
    expect(start).toHaveBeenCalledOnce();
    await host.abort(agentId);
    await vi.waitFor(() => expect(events()).toContainEqual(expect.objectContaining({ type: "host_reloaded", reason: "settings" })));
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("does not reload for settings while another writer is partway through a record", async () => {
    const { events, start } = setup();
    await host.open(summary.file);
    await appendFile(summary.file, '{"type":"message","id":"half');
    host.reloadForSettings();
    await vi.advanceTimersByTimeAsync(500);
    expect(start).toHaveBeenCalledOnce();
    expect(events().map(({ type }) => type)).not.toContain("host_reloaded");
  });

  it("waits for pi to persist a new session before reloading it for settings", async () => {
    const { events, start } = setup();
    const { agentId, sessionFile } = await host.create(cwd);
    expect(existsSync(sessionFile!)).toBe(false);
    host.reloadForSettings();
    expect(start).toHaveBeenCalledOnce();

    await host.prompt(agentId, "first");
    await vi.waitFor(() => expect(events()).toContainEqual(expect.objectContaining({
      type: "host_reloaded", reason: "settings",
    })));
    expect(existsSync(sessionFile!)).toBe(true);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("notifies once for external changes and reloads both settings and history after agent_settled", async () => {
    const { events, onEvents, start, watchers } = setup();
    const { agentId } = await host.open(summary.file);
    await host.prompt(agentId, "hold");
    host.reloadForSettings();
    for (const id of ["first-external", "second-external"]) {
      await appendFile(summary.file, jsonl(message(id, id)));
      await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    }
    expect(events().filter((event) => event.type === "host_external_change")).toEqual([
      { type: "host_external_change", reloadPending: true },
    ]);
    expect(start).toHaveBeenCalledTimes(1);

    await expect(host.abort(agentId)).resolves.toEqual({ queued: { steering: [], followUp: [] } });
    await vi.waitFor(() => expect(events()).toContainEqual(expect.objectContaining({ type: "host_reloaded", reason: "external" })));
    const types = events().map((event) => event.type);
    expect(types.indexOf("host_external_change")).toBeLessThan(types.indexOf("agent_settled"));
    expect(types.indexOf("agent_settled")).toBeLessThan(types.indexOf("host_reloaded"));
    expect(start).toHaveBeenCalledTimes(2);
    expect(onEvents.mock.calls.every(([batch]) => batch.agentId === agentId)).toBe(true);
  });

  it.each(["answered", "expired"])("resets UI on an external reload after the last dialog is %s", async (reason) => {
    const { events, start, watchers } = setup();
    const { agentId } = await host.open(summary.file);
    const deadline = Date.now() + 1_000;
    await requestUi(agentId, input, { ...confirm, timeout: 1_000 },
      { id: "status", method: "setStatus", statusKey: "extension", statusText: "Waiting" },
      { id: "widget", method: "setWidget", widgetKey: "extension", widgetLines: ["Waiting"] },
    );
    const outsideEntries = [message("first-external", "First"), message("second-external", "Second", "first-external")];
    for (const entry of outsideEntries) {
      await appendFile(summary.file, jsonl(entry));
      await checkChange(children[0], () => watchers[0].change(basename(summary.file)));
    }
    expect(events().filter((event) => event.type === "host_external_change")).toEqual([
      { type: "host_external_change", reloadPending: true },
    ]);
    expect(start).toHaveBeenCalledTimes(1);

    await host.answerDialog(agentId, input.id, { value: "Done" });
    const { ui } = await host.open(summary.file);
    expect(ui).toEqual({
      dialogs: [{ ...confirm, deadline }],
      statuses: { extension: "Waiting" },
      widgets: { extension: { lines: ["Waiting"], placement: "aboveEditor" } },
    });
    expect(start).toHaveBeenCalledTimes(1);

    if (reason === "answered") {
      await host.answerDialog(agentId, confirm.id, { confirmed: false });
    } else {
      await vi.advanceTimersByTimeAsync(deadline - Date.now());
    }
    await vi.waitFor(() => expect(events()).toContainEqual({
      type: "host_reloaded", reason: "external", snapshot: expect.objectContaining({
        messages: [history.message, ...outsideEntries.map((entry) => entry.message)], ui: emptyUi,
      }),
    }));
    expect(start).toHaveBeenCalledTimes(2);
    const lastClose = events().findIndex((event) => event.type === "host_dialog_closed" &&
      "id" in event && event.id === confirm.id && "reason" in event && event.reason === reason);
    expect(lastClose).toBeGreaterThanOrEqual(0);
    expect(lastClose).toBeLessThan(events().findIndex((event) => event.type === "host_reloaded"));
    expect((await host.open(summary.file)).ui).toEqual(emptyUi);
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
      type: "host_reloaded", reason: "external", snapshot: expect.objectContaining({ messages: [outside.message] }),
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
      type: "host_reloaded", reason: "external", snapshot: expect.objectContaining({ messages: [history.message, outside.message] }),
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
    await vi.waitFor(() => expect(events()).toContainEqual(expect.objectContaining({ type: "host_reloaded", reason: "external" })));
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

describe("startupModel", () => {
  const base = { id: "m", name: "M", provider: "p", contextWindow: 1, input: ["text"] };
  it("offers the levels pi offers: standard ones unless hidden, xhigh and max only when mapped", () => {
    expect(startupModel({ ...base, reasoning: true }).thinkingLevels).toEqual(["off", "minimal", "low", "medium", "high"]);
    expect(startupModel({
      ...base, reasoning: true, thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
    }).thinkingLevels).toEqual(["off", "low", "high", "max"]);
    expect(startupModel({ ...base, reasoning: false, thinkingLevelMap: { max: "max" } }).thinkingLevels).toEqual([]);
  });
});
