import { homedir } from "node:os";
import { IPC, type RadianApi } from "../../shared/contracts";
import { PtySession, TERM, type SpawnPty, type TerminalOwner } from "../terminals/pty-session";

type StartInput = Parameters<RadianApi["login"]["start"]>[0];

interface LoginTerminalsOptions {
  loadRuntime: () => Promise<{ path: string; env: NodeJS.ProcessEnv }>;
  spawn: SpawnPty;
  onSuccess: () => void;
}

export class LoginTerminals {
  private active?: PtySession;
  private startSequence = 0;
  private closed = false;

  constructor(private readonly options: LoginTerminalsOptions) {}

  async start(owner: TerminalOwner, { provider, method, cols, rows }: StartInput): Promise<{ terminalId: string }> {
    const sequence = ++this.startSequence;
    this.requireCurrentStart(owner, sequence);
    if (this.active) await this.active.end();
    this.requireCurrentStart(owner, sequence);
    const { path, env } = await this.options.loadRuntime();
    this.requireCurrentStart(owner, sequence);

    const args = ["auth", "login", provider];
    if (method === "apiKey") args.push("--api-key");
    if (method === "noBrowser") args.push("--no-browser");
    const pty = this.options.spawn(path, args, { cwd: homedir(), name: TERM, env: { ...env, TERM }, cols, rows });
    const terminal = new PtySession(owner, pty, IPC.loginTerminal, (exitCode) => {
      if (this.active === terminal) this.active = undefined;
      if (!this.closed && exitCode === 0) this.options.onSuccess();
    });
    this.active = terminal;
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
    await this.find(owner, terminalId)?.end();
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    await this.active?.end();
  }

  private requireCurrentStart(owner: TerminalOwner, sequence: number): void {
    if (this.closed || owner.isDestroyed() || sequence !== this.startSequence)
      throw new Error("Login terminal start was cancelled");
  }

  private find(owner: TerminalOwner, id: string): PtySession | undefined {
    const terminal = this.active;
    if (terminal?.id === id && terminal.isActiveFor(owner)) return terminal;
  }
}
