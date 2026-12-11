import { watch } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { SessionList, SessionSummary, WorktreeLink } from "../../shared/contracts";
import { parseSessionFile } from "./parse";
import { readWorktreeLink } from "./worktree-link";

/** What the index knows; the caller adds the home and scratch directories. */
export type IndexedSessions = Omit<SessionList, "home" | "scratchRoot">;

const MAX_DIRECTORY_DEPTH = 3;
const REFRESH_DELAY_MS = 250;

interface CachedFile {
  mtimeMs: number;
  size: number;
  summary: SessionSummary | undefined;
}

interface SessionWatcher {
  close(): void;
  on(event: "error", listener: (error: Error) => void): void;
}

type WatchRoot = (root: string, onEvent: () => void) => SessionWatcher;

function pathDisappeared(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** One unreadable entry must not hide every other session. */
function skippable(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return pathDisappeared(error) || code === "EACCES" || code === "EPERM";
}

async function metadata(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (!skippable(error)) throw error;
  }
}

async function* sessionFiles(directory: string, depth = 0): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    // The root itself must be readable; nested directories are skipped.
    if (!pathDisappeared(error) && (depth === 0 || !skippable(error))) throw error;
    return;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && depth < MAX_DIRECTORY_DEPTH)
      yield* sessionFiles(path, depth + 1);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) yield path;
  }
}

export class SessionIndex {
  private root?: string;
  private cache = new Map<string, CachedFile>();
  private lastList?: IndexedSessions;
  private watcher?: SessionWatcher;
  private timer?: NodeJS.Timeout;
  private scanning?: Promise<IndexedSessions>;
  private queuedScan?: Promise<IndexedSessions>;
  private disposed = false;

  constructor(
    private readonly loadRoot: () => Promise<string>,
    private readonly onChanged: (list: IndexedSessions) => void,
    private readonly parseFile = parseSessionFile,
    private readonly watchRoot: WatchRoot = (root, onEvent) =>
      watch(root, { recursive: true }, onEvent),
  ) {}

  list(): Promise<IndexedSessions> {
    if (this.disposed) return Promise.reject(new Error("Session index is disposed"));
    if (this.queuedScan) return this.queuedScan;
    if (this.scanning) {
      const scanNext = () => {
        this.queuedScan = undefined;
        return this.list();
      };
      this.queuedScan = this.scanning.then(scanNext, scanNext);
      return this.queuedScan;
    }

    this.scanning = this.scan().finally(() => {
      this.scanning = undefined;
    });
    return this.scanning;
  }

  dispose(): void {
    this.disposed = true;
    this.closeWatcher();
  }

  private async scan(): Promise<IndexedSessions> {
    const root = (this.root ??= await this.loadRoot());
    const nextCache = new Map<string, CachedFile>();
    const worktrees = new Map<string, WorktreeLink | undefined>();
    const sessions: SessionSummary[] = [];
    // The configured root may be a symlink; nested symlinks are still not followed.
    const rootInfo = await stat(root).catch((error: unknown) => {
      if (!pathDisappeared(error)) throw error;
    });
    if (rootInfo?.isDirectory()) {
      // Watch before reading the snapshot so writes during the scan can trigger a refresh.
      this.ensureWatcher(root);
      for await (const file of sessionFiles(root)) {
        const info = await metadata(file);
        if (!info?.isFile()) continue;
        const { mtimeMs, size } = info;
        const cached = this.cache.get(file);
        let summary: SessionSummary | undefined;
        if (cached?.mtimeMs === mtimeMs && cached.size === size) summary = cached.summary;
        else {
          try {
            summary = await this.parseFile(file);
          } catch (error) {
            if (!skippable(error)) throw error;
            console.error("[sessions] skipping unreadable file:", file, error);
            continue;
          }
        }
        nextCache.set(file, { mtimeMs, size, summary });
        if (summary) {
          if (!worktrees.has(summary.cwd)) worktrees.set(summary.cwd, await readWorktreeLink(summary.cwd));
          const worktree = worktrees.get(summary.cwd);
          sessions.push(worktree ? { ...summary, worktree } : summary);
        }
      }
    } else this.closeWatcher();

    this.cache = nextCache;
    sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.file.localeCompare(b.file));
    const list = { root, sessions };
    const previous = this.lastList;
    this.lastList = list;
    if (!this.disposed && previous && !isDeepStrictEqual(previous, list)) this.onChanged(list);
    return list;
  }

  private ensureWatcher(root: string): void {
    if (this.watcher || this.disposed) return;
    try {
      const watcher = this.watchRoot(root, () => this.scheduleRefresh());
      this.watcher = watcher;
      watcher.on("error", () => {
        if (this.watcher === watcher) this.closeWatcher();
      });
    } catch (error) {
      if (!pathDisappeared(error)) console.error("[sessions] could not watch session directory:", error);
    }
  }

  private scheduleRefresh(): void {
    if (this.disposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.list().catch((error) => console.error("[sessions] could not refresh sessions:", error));
    }, REFRESH_DELAY_MS);
  }

  private closeWatcher(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const watcher = this.watcher;
    this.watcher = undefined;
    watcher?.close();
  }
}
