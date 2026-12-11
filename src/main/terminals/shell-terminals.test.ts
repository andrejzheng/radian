import { EventEmitter } from "node:events";
import { join } from "node:path";
import type { IPty } from "node-pty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC, MAX_SHELL_TERMINALS } from "../../shared/contracts";
import { ShellTerminals } from "./shell-terminals";

const input = { cwd: process.cwd(), cols: 90, rows: 28 };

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
  return {
    onData: vi.fn<IPty["onData"]>((listener) => {
      data = listener;
      return { dispose: vi.fn() };
    }),
    onExit: vi.fn<IPty["onExit"]>((listener) => {
      exit = listener;
      return { dispose: vi.fn() };
    }),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    data: (chunk: string) => data(chunk),
    exit: (exitCode: number, signal?: number) => exit({ exitCode, signal }),
  };
}

function setup() {
  const ptys: ReturnType<typeof fakePty>[] = [];
  const spawn = vi.fn(() => {
    const pty = fakePty();
    ptys.push(pty);
    return pty;
  });
  const loadEnv = vi.fn(async (): Promise<NodeJS.ProcessEnv> => ({ PATH: "/user/bin", TERM: "old" }));
  const isKnownDirectory = vi.fn(async (cwd: string) => cwd === input.cwd);
  const terminals = new ShellTerminals({ spawn, loadEnv, isKnownDirectory });
  return { ptys, spawn, loadEnv, isKnownDirectory, terminals };
}

const killArgs = process.platform === "win32" ? [] : ["SIGKILL"];
const loginArgs = process.platform === "win32" ? [] : ["-l"];

describe("shell terminals", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("requires a known, existing absolute directory", async () => {
    const { terminals, spawn, isKnownDirectory } = setup();
    const window = owner();
    isKnownDirectory.mockResolvedValueOnce(false);
    await expect(terminals.create(window, input)).rejects.toThrow("listed session or an open agent");
    await expect(terminals.create(window, { ...input, cwd: "." })).rejects.toThrow("absolute path");
    isKnownDirectory.mockResolvedValue(true);
    await expect(terminals.create(window, { ...input, cwd: join(input.cwd, "package.json") }))
      .rejects.toThrow("not a directory");
    await expect(terminals.create(window, { ...input, cwd: join(input.cwd, "package.json", "missing") }))
      .rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("uses the user's shell or the platform fallback, with the terminal environment", async () => {
    const { terminals, loadEnv, spawn } = setup();
    const env = { PATH: "/user/bin", TERM: "old", SHELL: "/user/bin/fish", COMSPEC: "C:\\cmd.exe" };
    loadEnv.mockResolvedValueOnce(env);
    const first = await terminals.create(owner(), input);
    const second = await terminals.create(owner(), input);
    expect(first.terminalId).not.toBe(second.terminalId);
    expect(spawn).toHaveBeenNthCalledWith(1, process.platform === "win32" ? env.COMSPEC : env.SHELL, loginArgs, {
      ...input, name: "xterm-256color", env: { ...env, TERM: "xterm-256color" },
    });
    expect(spawn).toHaveBeenNthCalledWith(2, process.platform === "win32" ? "powershell.exe" : "/bin/zsh", loginArgs, {
      ...input, name: "xterm-256color", env: { PATH: "/user/bin", TERM: "xterm-256color" },
    });
  });

  it("keeps the cap across concurrent requests and reuses a slot after exit", async () => {
    const { terminals, ptys, spawn } = setup();
    const window = owner();
    const creations = Array.from({ length: MAX_SHELL_TERMINALS }, () => terminals.create(window, input));
    const extra = terminals.create(window, input);
    await Promise.all([
      Promise.all(creations),
      expect(extra).rejects.toThrow(`At most ${MAX_SHELL_TERMINALS}`),
    ]);
    expect(spawn).toHaveBeenCalledTimes(MAX_SHELL_TERMINALS);
    ptys[0].exit(0);
    await expect(terminals.create(window, input)).resolves.toEqual({ terminalId: expect.any(String) });
  });

  it("isolates owners and delivers batched output before the exit event", async () => {
    const { terminals, ptys } = setup();
    const window = owner();
    const other = owner();
    const { terminalId } = await terminals.create(window, input);
    const [pty] = ptys;
    terminals.write(other, terminalId, "ignored");
    terminals.resize(other, terminalId, 10, 10);
    await terminals.close(other, terminalId);
    await terminals.close(window, "unknown");
    expect(pty.kill).not.toHaveBeenCalled();
    terminals.write(window, terminalId, "test\r");
    terminals.resize(window, terminalId, 100, 50);
    const closing = terminals.close(window, terminalId);
    terminals.write(window, terminalId, "ignored while closing");
    expect(pty.kill).toHaveBeenCalledExactlyOnceWith(...killArgs);
    expect(pty.write).toHaveBeenCalledExactlyOnceWith("test\r");
    expect(pty.resize).toHaveBeenCalledExactlyOnceWith(100, 50);

    pty.data("one");
    pty.data("two");
    pty.exit(0, 9);
    await closing;
    vi.advanceTimersByTime(15);
    expect(window.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(window.send.mock.calls).toEqual([
      [IPC.terminalsEvent, { type: "data", terminalId, data: "onetwo" }],
      [IPC.terminalsEvent, { type: "exit", terminalId, exitCode: null }],
    ]);
    expect(other.send).not.toHaveBeenCalled();
  });

  it("kills the owner's processes on destroy and drops pending output", async () => {
    const { terminals, ptys } = setup();
    const window = owner();
    await Promise.all([terminals.create(window, input), terminals.create(window, input)]);
    ptys[0].data("buffered");
    window.destroy();
    for (const pty of ptys) {
      expect(pty.kill).toHaveBeenCalledExactlyOnceWith(...killArgs);
      pty.exit(0, 9);
    }
    vi.advanceTimersByTime(16);
    expect(window.send).not.toHaveBeenCalled();
  });

  it("waits for all exits and cancels creations that are still loading the environment", async () => {
    const { terminals, ptys, loadEnv, spawn } = setup();
    const window = owner();
    await Promise.all([terminals.create(window, input), terminals.create(owner(), input)]);
    const pending = Promise.withResolvers<NodeJS.ProcessEnv>();
    const loading = Promise.withResolvers<void>();
    loadEnv.mockImplementationOnce(() => {
      loading.resolve();
      return pending.promise;
    });
    const creating = terminals.create(window, input);
    await loading.promise;
    let finished = false;
    const closing = terminals.closeAll().then(() => { finished = true; });
    for (const pty of ptys) expect(pty.kill).toHaveBeenCalledExactlyOnceWith(...killArgs);
    ptys[0].exit(0, 9);
    await Promise.resolve();
    expect(finished).toBe(false);
    ptys[1].exit(0, 9);
    await closing;
    pending.resolve({});
    await expect(creating).rejects.toThrow("creation was cancelled");
    await expect(terminals.create(window, input)).rejects.toThrow("creation was cancelled");
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});
