import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { IPC, MAX_SHELL_TERMINALS, type RadianApi } from "../../shared/contracts";
import { PtySession, TERM, type SpawnPty, type TerminalOwner } from "./pty-session";

type CreateInput = Parameters<RadianApi["terminals"]["create"]>[0];

interface ShellTerminalsOptions {
  loadEnv: () => Promise<NodeJS.ProcessEnv>;
  isKnownDirectory: (cwd: string) => Promise<boolean>;
  spawn: SpawnPty;
}

export class ShellTerminals {
  private readonly terminals = new Map<string, PtySession>();
  /** Creations past the capacity check that have not spawned yet; they hold their slot meanwhile. */
  private starting = 0;
  private closed = false;

  constructor(private readonly options: ShellTerminalsOptions) {}

  async create(owner: TerminalOwner, input: CreateInput): Promise<{ terminalId: string }> {
    this.requireCapacity(owner);
    this.starting++;
    try {
      return await this.start(owner, input);
    } finally {
      this.starting--;
    }
  }

  private async start(owner: TerminalOwner, { cwd, cols, rows }: CreateInput): Promise<{ terminalId: string }> {
    if (!isAbsolute(cwd)) throw new Error("Terminal working directory must be an absolute path");
    if (!(await this.options.isKnownDirectory(cwd)))
      throw new Error("Terminal working directory must belong to a listed session or an open agent");
    const info = await stat(cwd);
    if (!info.isDirectory()) throw new Error("Terminal working directory is not a directory");
    const env = await this.options.loadEnv();
    if (this.closed || owner.isDestroyed()) throw new Error("Shell terminal creation was cancelled");

    const windows = process.platform === "win32";
    const shell = windows ? env.COMSPEC || "powershell.exe" : env.SHELL || "/bin/zsh";
    const pty = this.options.spawn(shell, windows ? [] : ["-l"], { cwd, name: TERM, env: { ...env, TERM }, cols, rows });
    const terminal = new PtySession(owner, pty, IPC.terminalsEvent, () => this.terminals.delete(terminal.id));
    this.terminals.set(terminal.id, terminal);
    return { terminalId: terminal.id };
  }

  write(owner: TerminalOwner, id: string, data: string): void {
    this.find(owner, id)?.process.write(data);
  }

  resize(owner: TerminalOwner, id: string, cols: number, rows: number): void {
    this.find(owner, id)?.process.resize(cols, rows);
  }

  async close(owner: TerminalOwner, id: string): Promise<void> {
    await this.find(owner, id)?.end();
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    const results = await Promise.allSettled([...this.terminals.values()].map((terminal) => terminal.end()));
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  }

  private requireCapacity(owner: TerminalOwner): void {
    if (this.closed || owner.isDestroyed()) throw new Error("Shell terminal creation was cancelled");
    if (this.terminals.size + this.starting >= MAX_SHELL_TERMINALS)
      throw new Error(`At most ${MAX_SHELL_TERMINALS} shell terminals may be open at once`);
  }

  private find(owner: TerminalOwner, id: string): PtySession | undefined {
    const terminal = this.terminals.get(id);
    if (terminal?.isActiveFor(owner)) return terminal;
  }
}
