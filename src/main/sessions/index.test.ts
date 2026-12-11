import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionIndex } from "./index";
import { parseSessionFile } from "./parse";

const mtime = 1_700_000_000;

async function writeSession(file: string, id: string, seconds = mtime, name?: string): Promise<void> {
  const header = { type: "session", version: 3, id, timestamp: "2026-11-28T00:00:00.000Z", cwd: "/project" };
  const records = [JSON.stringify(header)];
  if (name) records.push(JSON.stringify({ type: "session_info", name }));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, records.join("\n"));
  await utimes(file, seconds, seconds);
}

describe("SessionIndex", () => {
  let temp: string;
  let root: string;
  let index: SessionIndex | undefined;

  function setup(parseFile = parseSessionFile) {
    const onChanged = vi.fn();
    const watchRoot = vi.fn((_root: string, emitChange: () => void) =>
      Object.assign(new EventEmitter(), { close: vi.fn(), emitChange }),
    );
    const current = new SessionIndex(async () => root, onChanged, parseFile, watchRoot);
    index = current;
    return { index: current, onChanged, watchRoot };
  }

  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), "radian-index-"));
    root = join(temp, "sessions");
  });

  afterEach(async () => {
    index?.dispose();
    index = undefined;
    vi.useRealTimers();
    await rm(temp, { recursive: true, force: true });
  });

  it("sorts by mtime and scans up to three directory levels without following links", async () => {
    await writeSession(join(root, "old.jsonl"), "old", mtime);
    await writeSession(join(root, "a", "b", "c", "new.jsonl"), "new", mtime + 1);
    await writeSession(join(root, "a", "b", "c", "d", "deep.jsonl"), "deep", mtime + 2);
    await writeSession(join(temp, "outside", "linked.jsonl"), "linked", mtime + 3);
    await symlink(join(temp, "outside"), join(root, "outside"), "dir");
    await writeSession(join(root, "ignored.txt"), "ignored", mtime + 4);

    const { index } = setup();
    const list = await index.list();
    expect(list.root).toBe(root);
    expect(list.sessions.map(({ id }) => id)).toEqual(["new", "old"]);
  });

  it("reuses unchanged results and evicts removed files even if they return with the same metadata", async () => {
    const first = join(root, "first.jsonl");
    const second = join(root, "second.jsonl");
    await writeSession(first, "old", mtime);
    await writeSession(second, "second", mtime + 1);
    const parseFile = vi.fn(parseSessionFile);
    const { index } = setup(parseFile);

    await index.list();
    await index.list();
    expect(parseFile).toHaveBeenCalledTimes(2);

    await unlink(first);
    expect((await index.list()).sessions.map(({ id }) => id)).toEqual(["second"]);
    expect(parseFile).toHaveBeenCalledTimes(2);

    await writeSession(first, "new", mtime);
    expect((await index.list()).sessions.map(({ id }) => id)).toEqual(["second", "new"]);
    expect(parseFile).toHaveBeenCalledTimes(3);
  });

  it("reads a linked worktree's root and branch and refreshes HEAD without rereading the session files", async () => {
    const repoRoot = join(temp, "repo");
    const cwd = join(temp, "linked");
    const gitdir = join(repoRoot, ".git", "worktrees", "linked");
    const dotGit = join(cwd, ".git");
    const head = join(gitdir, "HEAD");
    await mkdir(cwd);
    await mkdir(gitdir, { recursive: true });
    await writeFile(dotGit, `gitdir: ${relative(cwd, gitdir)}\n`);
    await writeFile(head, "ref: refs/heads/radian/a-task\n");
    await writeSession(join(root, "one.jsonl"), "one");
    await writeSession(join(root, "two.jsonl"), "two");

    const parseFile = vi.fn(async (file: string) => {
      const summary = await parseSessionFile(file);
      return summary && { ...summary, cwd };
    });
    const { index } = setup(parseFile);
    expect((await index.list()).sessions.map((session) => session.worktree))
      .toStrictEqual(Array(2).fill({ repoRoot, branch: "radian/a-task" }));

    await writeFile(dotGit, `gitdir: ${gitdir}\r\n`);
    await writeFile(head, `${"a".repeat(40)}\n`);
    expect((await index.list()).sessions.map((session) => session.worktree))
      .toStrictEqual(Array(2).fill({ repoRoot }));

    await unlink(head);
    expect((await index.list()).sessions.every((session) => session.worktree === undefined)).toBe(true);
    expect(parseFile).toHaveBeenCalledTimes(2);
  });

  it("follows a symlinked root", async () => {
    const real = join(temp, "real-sessions");
    await writeSession(join(real, "--project--", "a.jsonl"), "a");
    await symlink(real, root);
    const { index } = setup();
    expect((await index.list()).sessions.map((s) => s.id)).toEqual(["a"]);
  });

  it("skips unreadable files and directories instead of failing the list", async () => {
    await writeSession(join(root, "--ok--", "a.jsonl"), "a");
    await writeSession(join(root, "--locked--", "b.jsonl"), "b");
    await chmod(join(root, "--locked--"), 0o000);
    try {
      const { index } = setup(async (file) => {
        if (file.endsWith("a.jsonl")) return parseSessionFile(file);
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      });
      expect((await index.list()).sessions.map((s) => s.id)).toEqual(["a"]);
    } finally {
      await chmod(join(root, "--locked--"), 0o755);
    }
  });

  it("debounces watcher events, rescans, and publishes only a changed list", async () => {
    const path = join(root, "session.jsonl");
    await writeSession(path, "session", mtime);
    vi.useFakeTimers();
    const parseFile = vi.fn(parseSessionFile);
    const { index, watchRoot, onChanged } = setup(parseFile);
    await index.list();
    const watcher = watchRoot.mock.results[0].value;
    const list = vi.spyOn(index, "list");

    await writeSession(path, "session", mtime, "renamed");
    watcher.emitChange();
    await vi.advanceTimersByTimeAsync(249);
    watcher.emitChange();
    await vi.advanceTimersByTimeAsync(249);
    expect(list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledTimes(1);
    const changed = await list.mock.results[0].value;
    expect(parseFile).toHaveBeenCalledTimes(2);
    expect(changed.sessions[0]).toMatchObject({ name: "renamed", updatedAt: mtime * 1000 });
    expect(onChanged).toHaveBeenCalledExactlyOnceWith(changed);

    watcher.emitChange();
    await vi.advanceTimersByTimeAsync(250);
    expect(list).toHaveBeenCalledTimes(2);
    await list.mock.results[1].value;
    expect(parseFile).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("starts watching a root that appears later and recreates a failed watcher on the next list", async () => {
    const { index, watchRoot } = setup();
    await expect(index.list()).resolves.toEqual({ root, sessions: [] });
    expect(watchRoot).not.toHaveBeenCalled();

    await mkdir(root);
    await index.list();
    expect(watchRoot).toHaveBeenCalledTimes(1);
    const watcher = watchRoot.mock.results[0].value;
    expect(() => watcher.emit("error", new Error("watch failed"))).not.toThrow();
    expect(watcher.close).toHaveBeenCalledOnce();
    expect(watchRoot).toHaveBeenCalledTimes(1);

    await index.list();
    expect(watchRoot).toHaveBeenCalledTimes(2);
  });

  it("closes the watcher and cancels a pending refresh on dispose", async () => {
    await mkdir(root);
    vi.useFakeTimers();
    const { index, watchRoot } = setup();
    await index.list();
    const watcher = watchRoot.mock.results[0].value;
    const list = vi.spyOn(index, "list");

    watcher.emitChange();
    index.dispose();
    await vi.advanceTimersByTimeAsync(250);
    expect(watcher.close).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
  });

  it("coalesces concurrent triggers into a single follow-up scan", async () => {
    const path = join(root, "session.jsonl");
    await writeSession(path, "old", mtime);
    let markParsed!: () => void;
    let release!: () => void;
    const parsed = new Promise<void>((resolve) => { markParsed = resolve; });
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const parseFile = vi.fn(async (file: string) => {
      const summary = await parseSessionFile(file);
      if (summary?.id === "old") {
        markParsed();
        await blocked;
      }
      return summary;
    });
    const { index } = setup(parseFile);

    const first = index.list();
    await parsed;
    await writeSession(path, "new", mtime + 1);
    const second = index.list();
    const third = index.list();
    expect(second).toBe(third);
    expect(parseFile).toHaveBeenCalledTimes(1);
    release();

    expect((await first).sessions[0].id).toBe("old");
    expect((await second).sessions[0].id).toBe("new");
    expect(parseFile).toHaveBeenCalledTimes(2);
  });
});
