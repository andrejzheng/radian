import { execFile, type ExecFileException } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { appendFile, copyFile, lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { WORKTREE_BRANCH_PREFIX, WORKTREE_DIR, type CreatedWorktree, type GitRepoInfo } from "../../shared/contracts";

const GIT_TIMEOUT_MS = 30_000;
const FETCH_TIMEOUT_MS = 15_000;

function runGit(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  { timeout = GIT_TIMEOUT_MS, input, allowNoMatches }: {
    timeout?: number;
    input?: string;
    allowNoMatches?: boolean;
  } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const git = execFile("git", ["-C", cwd, ...args], {
      env, timeout, killSignal: "SIGKILL", maxBuffer: 10 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (!error || (allowNoMatches && error.code === 1 && !stderr.trim())) resolve(stdout);
      else reject(new Error(stderr.trim() || error.message, { cause: error }));
    });
    // When Git exits early, the command's error contains the reason the pipe was closed.
    git.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    git.stdin?.end(input);
  });
}

function worktreeSlug(hint: string): string {
  return hint.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    .split("-", 5).join("-").slice(0, 40).replace(/-$/, "") || "session";
}

async function excludeWorktrees(repoRoot: string): Promise<void> {
  const info = join(repoRoot, ".git", "info");
  const exclude = join(info, "exclude");
  const contents = await readFile(exclude, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  const rule = `/${WORKTREE_DIR}/`;
  if (contents.split(/\r?\n/).some((line) => line === rule || line === rule.slice(1))) return;
  await mkdir(info, { recursive: true });
  await appendFile(exclude, `${contents && !contents.endsWith("\n") ? "\n" : ""}${rule}\n`);
}

async function defaultBranch(cwd: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const ref = await runGit(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], env)
    .then((output) => output.trim(), () => "");
  return ref.startsWith("origin/") ? ref.slice("origin/".length) || undefined : undefined;
}

export function isManagedWorktree(repoRoot: string, path: string): boolean {
  if (!isAbsolute(path)) return false;
  const folder = resolve(repoRoot, WORKTREE_DIR);
  return dirname(resolve(path)) === folder;
}

async function ensureDirectory(root: string, path: string): Promise<boolean> {
  if (path === ".") return true;
  if (!(await ensureDirectory(root, dirname(path)))) return false;
  const target = join(root, path);
  try {
    await mkdir(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // The new checkout may contain a symlink where the original checkout had a directory.
    return (await lstat(target)).isDirectory();
  }
}

/** The ignored files in `checkout` that the repository's `.worktreeinclude` lists, such as `.env`. */
async function includedFiles(repoRoot: string, checkout: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const list = join(repoRoot, ".worktreeinclude");
  try {
    if (!(await stat(list)).isFile()) return [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const candidates = await runGit(checkout, ["ls-files", "--others", "--ignored", `--exclude-from=${list}`, "-z"], env);
  if (!candidates) return [];
  const included = await runGit(checkout, ["check-ignore", "-z", "--stdin"], env, { input: candidates, allowNoMatches: true });
  return included.split("\0").filter(Boolean);
}

async function sameFile(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([readFile(a).catch(() => undefined), readFile(b).catch(() => undefined)]);
  return !!left && !!right && left.equals(right);
}

async function copyIncludedFiles(repoRoot: string, worktree: string, env: NodeJS.ProcessEnv): Promise<void> {
  const paths = await includedFiles(repoRoot, repoRoot, env);
  if (paths.length === 0) return;
  // Copied only where the new checkout ignores them too: its base may lack the rule, and a copy git
  // sees there would be one `git add .` away from a commit.
  const ignoredThere = new Set(
    (await runGit(worktree, ["check-ignore", "-z", "--stdin"], env, { input: paths.join("\0"), allowNoMatches: true }))
      .split("\0")
      .filter(Boolean),
  );
  for (const path of paths) {
    if (!ignoredThere.has(path)) continue;
    const source = join(repoRoot, path);
    const file = await lstat(source).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!file?.isFile() || !(await ensureDirectory(worktree, dirname(path)))) continue;
    try {
      await copyFile(source, join(worktree, path), constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

export class Worktrees {
  private excludeUpdates = Promise.resolve();

  constructor(private readonly loadEnv: () => Promise<NodeJS.ProcessEnv>) {}

  async inspectRepo(cwd: string): Promise<GitRepoInfo | null> {
    const env = await this.loadEnv();
    try {
      const output = await runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], env);
      const commonDir = output.trimEnd();
      if (!isAbsolute(commonDir) || basename(commonDir) !== ".git") return null;
      if ((await runGit(cwd, ["rev-parse", "--is-bare-repository"], env)).trim() === "true") return null;
      const branch = await defaultBranch(cwd, env);
      return { repoRoot: dirname(commonDir), ...(branch ? { defaultBranch: branch } : {}) };
    } catch {
      return null;
    }
  }

  async createWorktree(repoRoot: string, hint: string): Promise<CreatedWorktree> {
    const env = await this.loadEnv();
    const name = `${worktreeSlug(hint)}-${randomBytes(3).toString("hex")}`;
    const path = join(repoRoot, WORKTREE_DIR, name);
    const branch = WORKTREE_BRANCH_PREFIX + name;
    const excludeUpdate = this.excludeUpdates.then(() => excludeWorktrees(repoRoot));
    this.excludeUpdates = excludeUpdate.catch(() => {});
    await excludeUpdate;

    const defaultRef = await defaultBranch(repoRoot, env);
    let base = "HEAD";
    let fallbackReason: string | undefined;
    if (defaultRef) {
      try {
        // An explicit destination, so the base is what this fetch brought even if origin's refspec differs.
        const refspec = `+refs/heads/${defaultRef}:refs/remotes/origin/${defaultRef}`;
        await runGit(repoRoot, ["fetch", "--", "origin", refspec], { ...env, GIT_TERMINAL_PROMPT: "0" }, { timeout: FETCH_TIMEOUT_MS });
        base = `origin/${defaultRef}`;
      } catch (error) {
        const timedOut = ((error as Error).cause as ExecFileException | undefined)?.killed;
        fallbackReason = timedOut ? "Fetching from origin timed out; using HEAD." : "Fetching from origin failed; using HEAD.";
      }
    } else {
      fallbackReason = "Origin has no known default branch; using HEAD.";
    }
    if (!(await ensureDirectory(repoRoot, WORKTREE_DIR)))
      throw new Error(`Worktree directory must be a directory inside the repository: ${WORKTREE_DIR}`);
    try {
      await runGit(repoRoot, ["worktree", "add", "-b", branch, path, base], env);
    } catch (error) {
      // A failing post-checkout hook fails the command after git made the checkout and branch.
      // Both names are new to this call, so removing what exists of them touches nothing else.
      await runGit(repoRoot, ["worktree", "remove", "--force", path], env).catch(() => {});
      await runGit(repoRoot, ["branch", "-D", branch], env).catch(() => {});
      throw error;
    }
    const created = { path, branch, base, ...(fallbackReason ? { fallbackReason } : {}) };
    try {
      await copyIncludedFiles(repoRoot, path, env);
    } catch (error) {
      await this.discardNewWorktree(created).catch((rollbackError) => {
        console.error("[git] could not roll back worktree creation:", rollbackError);
      });
      throw error;
    }
    return created;
  }

  async removeWorktree(repoRoot: string, path: string): Promise<void> {
    if (!isManagedWorktree(repoRoot, path)) throw new Error(`Worktree must be directly inside ${WORKTREE_DIR}`);
    const normalized = resolve(path);
    const expected = join(await realpath(repoRoot), WORKTREE_DIR);
    const actual = await realpath(normalized).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (actual && relative(expected, actual) !== basename(normalized))
      throw new Error(`Worktree must be directly inside ${WORKTREE_DIR}`);
    const env = await this.loadEnv();
    // `git worktree remove` deletes ignored files without asking. Files copied in through
    // `.worktreeinclude` (such as `.env`) are the ones a user edits, so changes to them keep it.
    if (actual) {
      const changed: string[] = [];
      for (const file of await includedFiles(repoRoot, normalized, env)) {
        if (!(await sameFile(join(normalized, file), join(repoRoot, file)))) changed.push(file);
      }
      if (changed.length > 0)
        throw new Error(`'${normalized}' has changes to ignored files from .worktreeinclude: ${changed.join(", ")}`);
    }
    await runGit(repoRoot, ["worktree", "remove", normalized], env);
  }

  /** Only for rolling back a newly created worktree that has never been used. */
  async discardNewWorktree(created: CreatedWorktree): Promise<void> {
    const repoRoot = resolve(created.path, "../../..");
    const env = await this.loadEnv();
    await runGit(repoRoot, ["worktree", "remove", "--force", created.path], env);
    await runGit(repoRoot, ["branch", "-D", created.branch], env);
  }
}
