import type { BrowserWindow } from "electron";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IPC, WORKTREE_DIR, type SessionSummary } from "../shared/contracts";
import { registerIpcHandlers } from "./ipc";

const handle = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcMain: { handle } }));
vi.mock("./platform/user-env", () => ({ userEnvironment: async () => ({}) }));
vi.mock("./pi/files", () => ({ findFd: async () => undefined }));

function session(file: string, cwd: string, repoRoot: string): SessionSummary {
  return { file, cwd, id: file, createdAt: "", updatedAt: 0, supported: true, worktree: { repoRoot } };
}

function setup(repoRoot: string, sessions: SessionSummary[] = []) {
  handle.mockClear();
  const mainFrame = {};
  const webContents = { mainFrame };
  const window = { webContents } as unknown as BrowserWindow;
  const cwd = join(repoRoot, WORKTREE_DIR, "checkout");
  const worktree = { path: cwd, branch: "radian/checkout", base: "HEAD" };
  const snapshot = { agentId: "new", cwd, status: "idle" };
  const agents = {
    create: vi.fn(async () => snapshot),
    deleteSession: vi.fn(async (file: string) => {
      sessions = sessions.filter((session) => session.file !== file);
      return null;
    }),
  };
  const worktrees = {
    inspectRepo: vi.fn(async () => ({ repoRoot })),
    createWorktree: vi.fn(async () => worktree),
    discardNewWorktree: vi.fn(async () => {}),
    removeWorktree: vi.fn(async () => {}),
  };
  const listSessions = async () => ({ root: repoRoot, home: repoRoot, scratchRoot: repoRoot, sessions });

  registerIpcHandlers(() => window, listSessions,
    agents as unknown as Parameters<typeof registerIpcHandlers>[2],
    {} as Parameters<typeof registerIpcHandlers>[3],
    {} as Parameters<typeof registerIpcHandlers>[4], repoRoot,
    async () => ({ thinkingLevel: "off", modelThinkingLevels: {} }), {
      piSettingsFile: async () => "",
      loadPiRuntime: async () => ({ path: "", env: {} }),
      terminals: {} as Parameters<typeof registerIpcHandlers>[7]["terminals"],
      worktrees: worktrees as unknown as Parameters<typeof registerIpcHandlers>[7]["worktrees"],
    });

  function invoke(channel: string, input: unknown): Promise<unknown> {
    const handler = handle.mock.calls.find(([name]) => name === channel)?.[1];
    return handler({ sender: webContents, senderFrame: mainFrame }, input);
  }
  return { agents, worktrees, worktree, snapshot, invoke };
}

describe("worktree IPC", () => {
  const repo = resolve("repo");
  const cwd = join(repo, WORKTREE_DIR, "checkout");
  afterEach(() => vi.restoreAllMocks());

  it("creates a worktree in the main checkout before starting pi, and returns its metadata", async () => {
    const { invoke, agents, worktrees, worktree, snapshot } = setup(repo);
    const result = await invoke(IPC.agentsCreate, { cwd: join(repo, "subdir"), worktree: { hint: "New task" } });
    expect(worktrees.inspectRepo).toHaveBeenCalledExactlyOnceWith(join(repo, "subdir"));
    expect(worktrees.createWorktree).toHaveBeenCalledExactlyOnceWith(repo, "New task");
    expect(agents.create).toHaveBeenCalledExactlyOnceWith(worktree.path);
    expect(result).toStrictEqual({ ok: true, data: { ...snapshot, worktree } });
  });

  it("preserves the pi error when worktree rollback also fails", async () => {
    const { invoke, agents, worktrees, worktree } = setup(repo);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("rollback failed");
    agents.create.mockRejectedValueOnce(new Error("pi failed"));
    worktrees.discardNewWorktree.mockRejectedValueOnce(error);

    await expect(invoke(IPC.agentsCreate, { cwd: repo, worktree: { hint: "" } }))
      .resolves.toStrictEqual({ ok: false, error: { code: "INTERNAL", message: "pi failed" } });
    expect(worktrees.discardNewWorktree).toHaveBeenCalledExactlyOnceWith(worktree);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("roll back"), error);
  });

  it("removes the worktree only once when deleting its last two sessions concurrently", async () => {
    const { invoke, agents, worktrees } = setup(repo, [session("one", cwd, repo), session("two", cwd, repo)]);
    const results = await Promise.all([
      invoke(IPC.sessionsDelete, { file: "one", removeWorktree: true }),
      invoke(IPC.sessionsDelete, { file: "two", removeWorktree: true }),
    ]);
    expect(results).toStrictEqual(Array(2).fill({ ok: true, data: {} }));
    expect(agents.deleteSession).toHaveBeenCalledTimes(2);
    expect(worktrees.removeWorktree).toHaveBeenCalledExactlyOnceWith(repo, cwd);
    expect(agents.deleteSession).toHaveBeenCalledBefore(worktrees.removeWorktree);
  });

  it("keeps a worktree when another session uses the same directory via a symlink", async () => {
    const temp = await mkdtemp(join(tmpdir(), "radian-ipc-worktree-"));
    try {
      const repo = join(temp, "repo");
      const cwd = join(repo, WORKTREE_DIR, "checkout");
      const alias = join(temp, "alias");
      await mkdir(cwd, { recursive: true });
      await symlink(cwd, alias, "junction");
      const { invoke, worktrees } = setup(repo, [session("one", cwd, repo), session("two", alias, repo)]);

      await expect(invoke(IPC.sessionsDelete, { file: "one", removeWorktree: true }))
        .resolves.toStrictEqual({ ok: true, data: {} });
      expect(worktrees.removeWorktree).not.toHaveBeenCalled();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("returns the worktree error after a successful session deletion", async () => {
    const { invoke, agents, worktrees } = setup(repo, [session("one", cwd, repo)]);
    worktrees.removeWorktree.mockRejectedValueOnce(new Error("worktree has modified files"));
    await expect(invoke(IPC.sessionsDelete, { file: "one", removeWorktree: true }))
      .resolves.toStrictEqual({ ok: true, data: { worktreeError: "worktree has modified files" } });
    expect(agents.deleteSession).toHaveBeenCalledExactlyOnceWith("one");
    expect(agents.deleteSession).toHaveBeenCalledBefore(worktrees.removeWorktree);
  });
});
