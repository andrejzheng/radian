import { useEffect } from "react";
import { create } from "zustand";
import { WORKTREE_DIR, type GitRepoInfo, type SessionSummary } from "../../shared/contracts";

const CHOICE_KEY = "radian.worktreeFolders";

/** Folders the user last started with Worktree switched on. A convenience only, so failures are ignored. */
function rememberedChoices(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

interface WorktreesState {
  /** The repository each inspected folder is in; `null` when it is in none. */
  repos: Record<string, GitRepoInfo | null | undefined>;
  /** Whether the New screen starts a worktree, per folder. */
  wanted: Record<string, boolean>;
  inspect(folder: string): Promise<GitRepoInfo | null>;
  setWanted(folder: string, on: boolean): void;
}

const inspecting = new Map<string, Promise<GitRepoInfo | null>>();

export const useWorktrees = create<WorktreesState>((set, get) => ({
  repos: {},
  wanted: rememberedChoices(),

  inspect(folder) {
    const pending = inspecting.get(folder);
    if (pending) return pending;
    const inspection = window.radian.git
      .inspect({ cwd: folder })
      .then((result) => (result.ok ? result.data : null), () => null)
      .then((repo) => {
        set((s) => ({ repos: { ...s.repos, [folder]: repo } }));
        return repo;
      })
      .finally(() => inspecting.delete(folder));
    inspecting.set(folder, inspection);
    return inspection;
  },

  setWanted(folder, on) {
    const wanted = { ...get().wanted, [folder]: on };
    set({ wanted });
    try {
      localStorage.setItem(CHOICE_KEY, JSON.stringify(wanted));
    } catch {
      // Not remembered; the switch starts off next time.
    }
  },
}));

/** The repository `folder` is in, inspected again whenever the folder is chosen (it may have become one). */
export function useRepo(folder: string | null | undefined): GitRepoInfo | null | undefined {
  const repo = useWorktrees((s) => (folder ? s.repos[folder] : null));
  useEffect(() => {
    if (folder) void useWorktrees.getState().inspect(folder);
  }, [folder]);
  return repo;
}

/**
 * Whether a new session in `folder` starts in its own worktree. A saved choice waits for the folder's
 * inspection rather than starting in the checkout the user meant to keep apart.
 */
export async function worktreeWanted(folder: string | null): Promise<boolean> {
  if (!folder) return false;
  const { repos, wanted, inspect } = useWorktrees.getState();
  if (!wanted[folder]) return false;
  // A cached answer is used only when no newer inspection is under way.
  return !!(repos[folder] === undefined || inspecting.has(folder) ? await inspect(folder) : repos[folder]);
}

/** A worktree Radian made (under WORKTREE_DIR), which deleting its last session may remove. */
export function isRadianWorktree(session: Pick<SessionSummary, "cwd" | "worktree">): boolean {
  const root = session.worktree?.repoRoot;
  if (!root) return false;
  const prefix = `${root}/${WORKTREE_DIR}/`;
  return session.cwd.startsWith(prefix) && !session.cwd.slice(prefix.length).includes("/");
}
