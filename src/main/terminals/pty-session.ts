import type { WebContents } from "electron";
import { randomUUID } from "node:crypto";
import type { IPty, IPtyForkOptions } from "node-pty";
import type { TerminalEvent } from "../../shared/contracts";

const BATCH_DELAY_MS = 16;
export const TERM = "xterm-256color";

export type TerminalOwner = Pick<WebContents, "isDestroyed" | "once" | "removeListener" | "send">;
type TerminalProcess = Pick<IPty, "onData" | "onExit" | "write" | "resize" | "kill">;
export type SpawnPty = (path: string, args: string[], options: IPtyForkOptions) => TerminalProcess;

const owners = new WeakMap<TerminalOwner, { close: Set<() => void>; destroyed: () => void }>();

function trackOwner(owner: TerminalOwner, closeTerminal: () => void): () => void {
  let entry = owners.get(owner);
  if (!entry) {
    // One window can own more terminals than EventEmitter's default listener limit.
    const close = new Set<() => void>();
    const destroyed = () => {
      for (const terminal of close) terminal();
    };
    entry = { close, destroyed };
    owners.set(owner, entry);
    owner.once("destroyed", destroyed);
  }
  const { close, destroyed } = entry;
  close.add(closeTerminal);
  return () => {
    close.delete(closeTerminal);
    if (!close.size) {
      owner.removeListener("destroyed", destroyed);
      owners.delete(owner);
    }
  };
}

export class PtySession {
  readonly id = randomUUID();
  private readonly exited: Promise<void>;
  private stopping = false;

  constructor(
    private readonly owner: TerminalOwner,
    readonly process: TerminalProcess,
    channel: string,
    onExit: (exitCode: number | null) => void,
  ) {
    let resolveExit!: () => void;
    this.exited = new Promise<void>((resolve) => { resolveExit = resolve; });
    let data = "";
    let exit: TerminalEvent | undefined;
    let timer: NodeJS.Timeout | undefined;
    const send = (event: TerminalEvent) => {
      if (!owner.isDestroyed()) owner.send(channel, event);
    };
    // Give the IPC create reply time to reach the window before the first terminal events.
    const scheduleFlush = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        if (data) send({ type: "data", terminalId: this.id, data });
        data = "";
        if (exit) send(exit);
      }, BATCH_DELAY_MS);
    };
    const untrack = trackOwner(owner, () => {
      void this.end().catch((error) => console.warn(`[${channel}] could not close terminal:`, error));
    });
    const output = process.onData((chunk) => {
      if (owner.isDestroyed()) return;
      data += chunk;
      scheduleFlush();
    });
    const completion = process.onExit(({ exitCode, signal }) => {
      output.dispose();
      completion.dispose();
      untrack();
      resolveExit();
      const code = signal ? null : exitCode;
      onExit(code);
      exit = { type: "exit", terminalId: this.id, exitCode: code };
      scheduleFlush();
    });
  }

  isActiveFor(owner: TerminalOwner): boolean {
    return this.owner === owner && !this.stopping;
  }

  async end(): Promise<void> {
    if (!this.stopping) {
      this.stopping = true;
      try {
        if (process.platform === "win32") this.process.kill();
        else this.process.kill("SIGKILL");
      } catch (error) {
        this.stopping = false;
        throw error;
      }
    }
    await this.exited;
  }
}
