import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { WorktreeLink } from "../../shared/contracts";

export async function readWorktreeLink(cwd: string): Promise<WorktreeLink | undefined> {
  if (!isAbsolute(cwd)) return;
  try {
    const dotGit = join(cwd, ".git");
    if (!(await lstat(dotGit)).isFile()) return;
    const pointer = /^gitdir: (.+)$/.exec((await readFile(dotGit, "utf8")).trimEnd());
    if (!pointer) return;
    const gitdir = resolve(cwd, pointer[1]);
    const worktrees = dirname(gitdir);
    const commonDir = dirname(worktrees);
    if (basename(worktrees) !== "worktrees" || basename(commonDir) !== ".git") return;
    const head = (await readFile(join(gitdir, "HEAD"), "utf8")).trimEnd();
    const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
    return { repoRoot: dirname(commonDir), ...(branch ? { branch } : {}) };
  } catch {
    // A saved session can outlive its checkout.
  }
}
