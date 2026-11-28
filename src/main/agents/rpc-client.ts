import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { PiEvent } from "../../shared/pi";

const STDERR_LIMIT = 4 * 1024;

interface RpcExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  error?: Error;
}

export interface ExtensionUiRequest extends Record<string, unknown> {
  type: "extension_ui_request";
  id: string;
  method: string;
}

interface RpcClientOptions {
  onEvent: (event: PiEvent) => void;
  onExtensionUi: (request: ExtensionUiRequest) => void;
  onExit: (exit: RpcExit) => void;
  terminateAfterMs?: number;
  killAfterMs?: number;
}

interface PendingRequest {
  resolve(data: unknown): void;
  reject(error: Error): void;
  timer?: NodeJS.Timeout;
  written?: true;
  response?: { data: unknown };
}

export function rpcExitReason({ code, signal, stderr, error }: RpcExit): string {
  const status = signal ? `signal ${signal}` : code === null ? undefined : `code ${code}`;
  // Keep the subprocess diagnostic while excluding Node stack frames from user-facing errors.
  const diagnostic = stderr.split("\n").filter((line) => !/^\s+at\s/.test(line)).join("\n").trim();
  return [
    status ? `pi exited (${status})` : "pi process stopped",
    error?.message,
    diagnostic,
  ].filter(Boolean).join(": ");
}

export class RpcClient {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly decoder = new StringDecoder("utf8");
  private readonly closed: Promise<void>;
  private stdout = "";
  private stderr = Buffer.alloc(0);
  private writes = Promise.resolve();
  private drain?: { resolve: () => void; reject: (error: Error) => void };
  private closing = false;
  private exited = false;
  private failure?: Error;
  private terminateTimer?: NodeJS.Timeout;
  private killTimer?: NodeJS.Timeout;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options: RpcClientOptions,
  ) {
    child.stdout.on("data", (chunk: Buffer) => this.read(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderr = chunk.length >= STDERR_LIMIT
        ? Buffer.from(chunk.subarray(-STDERR_LIMIT))
        : Buffer.concat([this.stderr, chunk]).subarray(-STDERR_LIMIT);
    });
    child.stdin.on("drain", () => {
      this.drain?.resolve();
      this.drain = undefined;
    });
    child.stdin.on("error", (error) => {
      this.failure ??= new Error(`Could not write to pi: ${error.message}`);
      this.rejectPending(this.failure);
      void this.close();
    });
    child.stdin.on("close", () => {
      void this.close();
    });
    child.on("error", (error) => {
      this.failure ??= error;
      void this.close();
    });
    child.once("exit", () => {
      this.exited = true;
      this.clearShutdownTimers();
    });
    this.closed = new Promise((resolve) => {
      // 'close' follows 'exit' and lets the final stdout/stderr bytes arrive first.
      child.once("close", (code, signal) => {
        this.exited = true;
        this.clearShutdownTimers();
        const exit = { code, signal, stderr: this.stderr.toString("utf8"), error: this.failure };
        this.stdout = "";
        this.stderr = Buffer.alloc(0);
        this.failure = new Error(rpcExitReason(exit));
        this.rejectPending(this.failure);
        resolve();
        options.onExit(exit);
      });
    });
  }

  request<T = void>(
    type: string,
    params: Record<string, unknown> = {},
    /** `false` waits as long as the process lives. */
    { timeoutMs = type === "abort" ? 120_000 : 30_000 }: { timeoutMs?: number | false } = {},
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = randomUUID();
      const timer = timeoutMs === false ? undefined : setTimeout(() => {
        this.rejectRequest(id, new Error(`pi ${type} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: (data) => resolve(data as T), reject, timer });
      void this.write({ ...params, type, id }, () => this.pending.has(id)).then(
        () => {
          const pending = this.pending.get(id);
          if (!pending) return;
          pending.written = true;
          this.resolveRequest(id, pending);
        },
        (error: Error) => this.rejectRequest(id, error),
      );
    });
  }

  send(record: Record<string, unknown>): Promise<void> {
    return this.write(record);
  }

  close(): Promise<void> {
    if (this.closing || this.exited) return this.closed;
    this.closing = true;
    this.child.stdin.end();
    this.terminateTimer = setTimeout(() => {
      this.child.kill("SIGTERM");
      this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), this.options.killAfterMs ?? 3_000);
    }, this.options.terminateAfterMs ?? 5_000);
    return this.closed;
  }

  private clearShutdownTimers(): void {
    clearTimeout(this.terminateTimer);
    clearTimeout(this.killTimer);
  }

  private write(record: Record<string, unknown>, shouldWrite = () => true): Promise<void> {
    const written = this.writes.then(async () => {
      if (!shouldWrite()) return;
      if (this.failure) throw this.failure;
      if (this.closing || this.exited || !this.child.stdin.writable)
        throw new Error("pi command stream is closed");
      if (!this.child.stdin.write(`${JSON.stringify(record)}\n`)) {
        await new Promise<void>((resolve, reject) => {
          this.drain = { resolve, reject };
        });
      }
    });
    this.writes = written.catch(() => {});
    return written;
  }

  private read(chunk: Buffer): void {
    const lines = this.decoder.write(chunk).split("\n");
    this.stdout += lines[0];
    if (lines.length === 1) return;
    this.dispatch(this.stdout);
    for (let index = 1; index < lines.length - 1; index++) this.dispatch(lines[index]);
    this.stdout = lines[lines.length - 1];
  }

  private dispatch(rawLine: string): void {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    let record: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || !("type" in parsed) || typeof parsed.type !== "string")
        throw new Error("Missing record type");
      record = parsed as Record<string, unknown>;
    } catch {
      console.warn("[pi rpc] skipping invalid stdout record:", line.slice(0, 512));
      return;
    }

    if (record.type === "response") {
      if (typeof record.id !== "string" || !record.id) {
        console.warn("[pi rpc] response without an id:", record.command, record.error);
        return;
      }
      if (record.success === true) {
        const pending = this.pending.get(record.id);
        if (pending) {
          pending.response = { data: record.data };
          this.resolveRequest(record.id, pending);
        }
      } else {
        const error = typeof record.error === "string" ? record.error : "pi rejected the RPC request";
        this.rejectRequest(record.id, new Error(error));
      }
      return;
    }

    if (record.type === "extension_ui_request") {
      const { type, id, method } = record;
      if (typeof id === "string" && id && typeof method === "string" && method)
        this.options.onExtensionUi({ ...record, type, id, method });
      return;
    }
    this.options.onEvent(record as PiEvent);
  }

  private takePending(id: string): PendingRequest | undefined {
    const pending = this.pending.get(id);
    if (pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
    }
    return pending;
  }

  private rejectRequest(id: string, error: Error): void {
    this.takePending(id)?.reject(error);
  }

  private resolveRequest(id: string, pending: PendingRequest): void {
    if (pending.written && pending.response)
      this.takePending(id)?.resolve(pending.response.data);
  }

  private rejectPending(error: Error): void {
    this.drain?.reject(error);
    this.drain = undefined;
    for (const id of this.pending.keys()) this.rejectRequest(id, error);
  }
}
