import { watch } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { RpcClient } from "./rpc-client";

const DEBOUNCE_MS = 200;
const CHECKPOINT_BYTES = 256;
const READ_BUFFER_BYTES = 64 * 1024;

interface DirectoryWatcher {
  close(): void;
  on(event: "error", listener: (error: Error) => void): void;
}

export type WatchSessionDirectory = (
  directory: string, onChange: (filename: string | null) => void,
) => DirectoryWatcher;

const watchDirectory: WatchSessionDirectory = (directory, onChange) =>
  watch(directory, (_event, filename) => onChange(filename));

interface Clock {
  setTimeout(callback: () => void, delay: number): NodeJS.Timeout;
  clearTimeout(timer: NodeJS.Timeout | undefined): void;
}

interface FileCursor {
  dev: number;
  ino: number;
  size: number;
  offset: number;
  head: Buffer;
  tail: Buffer;
}

function missingPath(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

function entryId(line: string): string | undefined {
  try {
    const entry = JSON.parse(line) as { type?: unknown; id?: unknown } | null;
    if (entry?.type !== "session" && typeof entry?.id === "string") return entry.id;
  } catch {
    // pi skips malformed lines when loading a session, too.
  }
}

async function readCheckpoint(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

async function readEntries(
  path: string,
  previous?: FileCursor,
): Promise<{ ids: string[]; cursor?: FileCursor; partialTail?: boolean }> {
  const file = await open(path, "r").catch((error: unknown) => {
    if (!missingPath(error)) throw error;
  });
  if (!file) return { ids: [] };

  try {
    const { dev, ino, size } = await file.stat();
    const head = await readCheckpoint(file, 0, Math.min(size, CHECKPOINT_BYTES));
    let offset = 0;
    // A truncate-and-rewrite can grow past the old offset before the debounce expires.
    if (previous && previous.dev === dev && previous.ino === ino && size > previous.size &&
        previous.head.equals(head.subarray(0, previous.head.length)) &&
        previous.tail.equals(await readCheckpoint(file, previous.offset - previous.tail.length, previous.tail.length))) {
      offset = previous.offset;
    }

    const ids: string[] = [];
    const buffer = Buffer.allocUnsafe(READ_BUFFER_BYTES);
    let pending: Buffer[] = [];
    for (let position = offset; position < size;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - position), position);
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead);
      let start = 0;
      for (let newline = chunk.indexOf(10); newline !== -1; newline = chunk.indexOf(10, start)) {
        const bytes = chunk.subarray(start, newline);
        const line = pending.length ? Buffer.concat([...pending, bytes]) : bytes;
        const id = entryId(line.toString("utf8"));
        if (id !== undefined) ids.push(id);
        pending = [];
        start = newline + 1;
        offset = position + start;
      }
      if (start < bytesRead) pending.push(Buffer.from(chunk.subarray(start)));
      position += bytesRead;
    }
    const tailStart = Math.max(0, offset - CHECKPOINT_BYTES);
    const tail = tailStart === 0 ? head.subarray(0, offset) : await readCheckpoint(file, tailStart, offset - tailStart);
    return { ids, cursor: { dev, ino, size, offset, head, tail }, partialTail: pending.length > 0 };
  } finally {
    await file.close();
  }
}

export class SessionMonitor {
  private watcher?: DirectoryWatcher;
  private timer?: NodeJS.Timeout;
  private initial?: Promise<void>;
  private checking?: Promise<void>;
  private checkAgain = false;
  private disposed = false;
  private cursor?: FileCursor;
  private readonly knownIds = new Set<string>();
  private since?: string;

  constructor(
    readonly file: string,
    private readonly rpc: RpcClient,
    private readonly onExternalChange: () => void,
    private readonly clock: Clock,
    private readonly watchParent = watchDirectory,
  ) {}

  start(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.ensureWatcher();
    return this.initial ??= (this.checking ?? this.check()).catch((error) => {
      this.initial = undefined;
      throw error;
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stopWatching();
  }

  private ensureWatcher(): void {
    if (this.watcher) return;
    try {
      const filename = basename(this.file);
      const watcher = this.watchParent(dirname(this.file), (changed) => {
        if (this.watcher === watcher && (changed === null || changed === filename)) this.scheduleCheck();
      });
      this.watcher = watcher;
      watcher.on("error", (error) => {
        if (this.watcher !== watcher) return;
        this.stopWatching();
        if (!missingPath(error)) console.warn("[agents] could not watch pi session:", error);
      });
      // A previously missing directory may already contain the file by the time we can watch it.
      if (this.initial) this.scheduleCheck();
    } catch (error) {
      if (!missingPath(error)) console.warn("[agents] could not watch pi session:", error);
    }
  }

  private stopWatching(): void {
    this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    const watcher = this.watcher;
    this.watcher = undefined;
    watcher?.close();
  }

  private scheduleCheck(): void {
    if (this.disposed || !this.watcher) return;
    this.clock.clearTimeout(this.timer);
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      if (this.checking) {
        this.checkAgain = true;
        return;
      }
      void this.check().catch((error) => {
        if (!this.disposed) console.warn("[agents] could not check pi session for changes:", error);
      });
    }, DEBOUNCE_MS);
  }

  private check(): Promise<void> {
    this.checking = this.readAndCompare().finally(() => {
      this.checking = undefined;
      if (this.checkAgain) {
        this.checkAgain = false;
        this.scheduleCheck();
      }
    });
    return this.checking;
  }

  private async readAndCompare(): Promise<void> {
    // pi updates its in-memory entries before appending, so ask it after reading the disk.
    const { ids, cursor, partialTail } = await readEntries(this.file, this.cursor);
    if (this.disposed) return;
    const getEntries = (since?: string) =>
      this.rpc.request<{ entries: { id: string }[] }>("get_entries", { since });
    const since = this.since;
    let entries: { id: string }[];
    try {
      try {
        ({ entries } = await getEntries(since));
      } catch (error) {
        if (this.disposed) return;
        if (since === undefined || (error as Error).message !== `Entry not found: ${since}`) throw error;
        ({ entries } = await getEntries());
        this.knownIds.clear();
        this.since = undefined;
      }
    } catch (error) {
      if ((error as Error).message !== "Unknown command: get_entries") throw error;
      this.dispose();
      return;
    }
    if (this.disposed) return;
    for (const { id } of entries) {
      this.knownIds.add(id);
      this.since = id;
    }
    this.cursor = cursor;
    // Reopening the file mid-write would let pi terminate the unfinished line and split the record.
    // The writer's next append triggers another check, so wait for a complete tail.
    if (partialTail) return;
    if (ids.some((id) => !this.knownIds.has(id))) this.onExternalChange();
  }
}
