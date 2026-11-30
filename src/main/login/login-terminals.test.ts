import { EventEmitter } from "node:events";
import { homedir } from "node:os";
import type { IPty } from "node-pty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../../shared/contracts";
import { LoginTerminals } from "./login-terminals";

const input = { provider: "fake", method: "account", cols: 90, rows: 28 } as const;

function owner() {
  const events = new EventEmitter();
  let destroyed = false;
  return {
    isDestroyed: () => destroyed,
    send: vi.fn(),
    once: events.once.bind(events),
    removeListener: events.removeListener.bind(events),
    destroy() {
      destroyed = true;
      events.emit("destroyed");
    },
  };
}

function fakePty() {
  let data!: Parameters<IPty["onData"]>[0];
  let exit!: Parameters<IPty["onExit"]>[0];
  const output = { dispose: vi.fn() };
  const completion = { dispose: vi.fn() };
  return {
    onData: vi.fn<IPty["onData"]>((listener) => { data = listener; return output; }),
    onExit: vi.fn<IPty["onExit"]>((listener) => { exit = listener; return completion; }),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    data: (chunk: string) => data(chunk),
    exit: (exitCode: number, signal?: number) => exit({ exitCode, signal }),
    output,
    completion,
  };
}

function setup(...ptys: ReturnType<typeof fakePty>[]) {
  const runtime = { path: "/found/bin/pi", env: { PATH: "/found/bin", TERM: "old", SHELL: "/bin/zsh" } };
  const loadRuntime = vi.fn(async () => runtime);
  const spawn = vi.fn(() => ptys.shift()!);
  const onSuccess = vi.fn();
  const terminals = new LoginTerminals({ loadRuntime, spawn, onSuccess });
  return { terminals, spawn, loadRuntime, runtime, onSuccess };
}

describe("login terminals", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([
    ["account", []],
    ["noBrowser", ["--no-browser"]],
    ["apiKey", ["--api-key"]],
  ] as const)("runs only the located pi login command for %s", async (method, flags) => {
    const { terminals, spawn, runtime } = setup(fakePty());
    const args = ["auth", "login", "fake", ...flags];
    await expect(terminals.start(owner(), { ...input, method })).resolves.toEqual({ terminalId: expect.any(String) });
    expect(spawn).toHaveBeenCalledExactlyOnceWith(runtime.path, args, {
      cwd: homedir(), name: "xterm-256color", env: { ...runtime.env, TERM: "xterm-256color" }, cols: 90, rows: 28,
    });
  });

  it("only writes, resizes and stops the terminal owned by that window", async () => {
    const pty = fakePty();
    const { terminals, onSuccess } = setup(pty);
    const window = owner();
    const other = owner();
    const { terminalId } = await terminals.start(window, input);
    terminals.write(other, terminalId, "ignored");
    terminals.resize(other, terminalId, 7, 7);
    await terminals.stop(other, terminalId);
    terminals.write(window, "unknown", "ignored");
    terminals.resize(window, "unknown", 10, 10);
    await terminals.stop(window, "unknown");
    expect(pty.kill).not.toHaveBeenCalled();
    terminals.write(window, terminalId, "test\r");
    terminals.resize(window, terminalId, 100, 50);
    const stopped = terminals.stop(window, terminalId);
    terminals.write(window, terminalId, "ignored while closing");
    pty.exit(0, 9);
    await stopped;
    vi.advanceTimersByTime(16);
    expect(pty.write).toHaveBeenCalledExactlyOnceWith("test\r");
    expect(pty.resize).toHaveBeenCalledExactlyOnceWith(100, 50);
    expect(pty.kill).toHaveBeenCalledOnce();
    expect(window.send).toHaveBeenCalledExactlyOnceWith(IPC.loginTerminal, { type: "exit", terminalId, exitCode: null });
    expect(other.send).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("waits for the previous terminal's exit before spawning the replacement", async () => {
    const first = fakePty();
    const second = fakePty();
    const { terminals, spawn } = setup(first, second);
    const window = owner();
    const { terminalId } = await terminals.start(window, input);
    const replacement = terminals.start(window, input);
    expect(first.kill).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledOnce();
    first.exit(0, 9);
    const next = await replacement;
    expect(next.terminalId).not.toBe(terminalId);
    expect(spawn).toHaveBeenCalledTimes(2);
    await terminals.stop(window, terminalId);
    expect(second.kill).not.toHaveBeenCalled();
  });

  it.each([0, 1])("flushes ordered data before exit and refreshes only for exit code 0 (%d)", async (exitCode) => {
    const pty = fakePty();
    const { terminals, onSuccess } = setup(pty);
    const window = owner();
    const { terminalId } = await terminals.start(window, input);
    pty.data("one");
    pty.data("two");
    pty.exit(exitCode);
    expect(window.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(16);
    expect(window.send.mock.calls).toEqual([
      [IPC.loginTerminal, { type: "data", terminalId, data: "onetwo" }],
      [IPC.loginTerminal, { type: "exit", terminalId, exitCode }],
    ]);
    expect(onSuccess).toHaveBeenCalledTimes(exitCode === 0 ? 1 : 0);
    expect(pty.output.dispose).toHaveBeenCalledOnce();
    expect(pty.completion.dispose).toHaveBeenCalledOnce();
  });

  it("kills the child and drops buffered output when its window closes", async () => {
    const pty = fakePty();
    const { terminals } = setup(pty);
    const window = owner();
    await terminals.start(window, input);
    pty.data("buffered");
    window.destroy();
    expect(pty.kill).toHaveBeenCalledOnce();
    pty.exit(0, 9);
    vi.advanceTimersByTime(16);
    expect(window.send).not.toHaveBeenCalled();
  });

  it("cancels unresolved starts when their window closes or a newer start supersedes them", async () => {
    const { terminals, spawn, loadRuntime, runtime } = setup(fakePty());
    const slow = Promise.withResolvers<typeof runtime>();
    loadRuntime.mockReturnValueOnce(slow.promise);
    const window = owner();
    const starting = terminals.start(window, input);
    window.destroy();
    slow.resolve(runtime);
    await expect(starting).rejects.toThrow("start was cancelled");
    expect(spawn).not.toHaveBeenCalled();

    const older = Promise.withResolvers<typeof runtime>();
    loadRuntime.mockReturnValueOnce(older.promise);
    const newWindow = owner();
    const superseded = terminals.start(newWindow, input);
    await terminals.start(newWindow, input);
    older.resolve(runtime);
    await expect(superseded).rejects.toThrow("start was cancelled");
    expect(spawn).toHaveBeenCalledOnce();
  });

  it("cleans up and refuses new starts when the app quits", async () => {
    const pty = fakePty();
    const { terminals } = setup(pty);
    const window = owner();
    await terminals.start(window, input);
    const closing = terminals.closeAll();
    expect(pty.kill).toHaveBeenCalledOnce();
    pty.exit(0, 9);
    await closing;
    await expect(terminals.start(window, input)).rejects.toThrow("start was cancelled");
  });
});
