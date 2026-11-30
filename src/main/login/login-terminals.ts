import type { WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { IPty, IPtyForkOptions } from "node-pty";
import { IPC, type LoginTerminalEvent, type RadianApi } from "../../shared/contracts";

const BATCH_DELAY_MS = 16;
const TERM = "xterm-256color";

type TerminalOwner = Pick<WebContents, "isDestroyed" | "once" | "removeListener" | "send">;
type TerminalProcess = Pick<IPty, "onData" | "onExit" | "write" | "resize" | "kill">;
type StartInput = Parameters<RadianApi["login"]["start"]>[0];

interface LoginTerminalsOptions {
  loadRuntime: () => Promise<{ path: string; env: NodeJS.ProcessEnv }>;
  spawn: (path: string, args: string[], options: IPtyForkOptions) => TerminalProcess;
  onSuccess: () => void;
}

interface Terminal {
  id: string;
  owner: TerminalOwner;
  process: TerminalProcess;
  exited: Promise<void>;
  stopping: boolean;
}

export class LoginTerminals {
  private active?: Terminal;
  private startSequence = 0;
  private closed = false;

  constructor(private readonly options: LoginTerminalsOptions) {}

  async start(owner: TerminalOwner, { provider, method, cols, rows }: StartInput): Promise<{ terminalId: string }> {
    const sequence = ++this.startSequence;
    this.requireCurrentStart(owner, sequence);
    if (this.active) await this.end(this.active);
    this.requireCurrentStart(owner, sequence);
    const { path, env } = await this.options.loadRuntime();
    this.requireCurrentStart(owner, sequence);

    const args = ["auth", "login", provider];
    if (method === "apiKey") args.push("--api-key");
    if (method === "noBrowser") args.push("--no-browser");
    const pty = this.options.spawn(path, args, { cwd: homedir(), name: TERM, env: { ...env, TERM }, cols, rows });
    let resolveExit!: () => void;
    const exited = new Promise<void>((resolve) => { resolveExit = resolve; });
    const terminal: Terminal = { id: randomUUID(), owner, process: pty, exited, stopping: false };
    this.active = terminal;

    let data = "";
    let exit: LoginTerminalEvent | undefined;
    let timer: NodeJS.Timeout | undefined;
    const send = (event: LoginTerminalEvent) => {
      if (!owner.isDestroyed()) owner.send(IPC.loginTerminal, event);
    };
    // Give the IPC start reply time to reach the window before the first terminal events.
    const scheduleFlush = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        if (data) send({ type: "data", terminalId: terminal.id, data });
        data = "";
        if (exit) send(exit);
      }, BATCH_DELAY_MS);
    };
    const destroyed = () => {
      void this.end(terminal).catch((error) => console.warn("[login] could not close terminal:", error));
    };
    owner.once("destroyed", destroyed);
    const output = pty.onData((chunk) => {
      if (owner.isDestroyed()) return;
      data += chunk;
      scheduleFlush();
    });
    const completion = pty.onExit(({ exitCode, signal }) => {
      output.dispose();
      completion.dispose();
      owner.removeListener("destroyed", destroyed);
      if (this.active === terminal) this.active = undefined;
      resolveExit();
      if (!this.closed && exitCode === 0 && !signal) this.options.onSuccess();
      exit = { type: "exit", terminalId: terminal.id, exitCode: signal ? null : exitCode };
      scheduleFlush();
    });
    return { terminalId: terminal.id };
  }

  /** Throws, with what to do about it, when the located pi cannot sign in from Radian. */
  async requireSupported(): Promise<void> {
    await this.options.loadRuntime();
  }

  write(owner: TerminalOwner, terminalId: string, data: string): void {
    this.find(owner, terminalId)?.process.write(data);
  }

  resize(owner: TerminalOwner, terminalId: string, cols: number, rows: number): void {
    this.find(owner, terminalId)?.process.resize(cols, rows);
  }

  async stop(owner: TerminalOwner, terminalId: string): Promise<void> {
    const terminal = this.find(owner, terminalId);
    if (terminal) await this.end(terminal);
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    if (this.active) await this.end(this.active);
  }

  private requireCurrentStart(owner: TerminalOwner, sequence: number): void {
    if (this.closed || owner.isDestroyed() || sequence !== this.startSequence)
      throw new Error("Login terminal start was cancelled");
  }

  private find(owner: TerminalOwner, id: string): Terminal | undefined {
    const terminal = this.active;
    if (terminal?.id === id && terminal.owner === owner && !terminal.stopping) return terminal;
  }

  private async end(terminal: Terminal): Promise<void> {
    if (!terminal.stopping) {
      terminal.stopping = true;
      try {
        terminal.process.kill(process.platform === "win32" ? undefined : "SIGKILL");
      } catch (error) {
        terminal.stopping = false;
        throw error;
      }
    }
    await terminal.exited;
  }
}
