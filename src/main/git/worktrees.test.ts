import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WORKTREE_DIR } from "../../shared/contracts";
import { Worktrees } from "./worktrees";

const run = promisify(execFile);

describe("Git worktrees", () => {
  let temp: string;
  let repo: string;
  let env: NodeJS.ProcessEnv;
  let worktrees: Worktrees;

  const git = async (cwd: string, ...args: string[]) =>
    (await run("git", ["-C", cwd, ...args], { env, timeout: 10_000 })).stdout.trim();

  beforeEach(async () => {
    temp = await realpath(await mkdtemp(join(tmpdir(), "radian-worktrees-")));
    repo = join(temp, "main checkout");
    env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(temp, "empty-gitconfig") };
    worktrees = new Worktrees(async () => env);
    await git(temp, "init", "--initial-branch=main", repo);
    await git(repo, "config", "user.email", "test@example.invalid");
    await git(repo, "config", "user.name", "Radian Test");
    await writeFile(join(repo, "tracked.txt"), "checked in");
    await git(repo, "add", "tracked.txt");
    await git(repo, "commit", "-m", "Initial commit");
  });

  afterEach(async () => {
    await rm(temp, { recursive: true, force: true });
  });

  it.each([
    ["  ADD... a GET /users Handler now  ", "add-a-get-users-handler"],
    ["你好…!!!", "session"],
    [`${"a".repeat(39)} b c`, "a".repeat(39)],
    ["x".repeat(50), "x".repeat(40)],
  ])("creates a worktree with the expected slug for %j and falls back without origin", async (hint, slug) => {
    const created = await worktrees.createWorktree(repo, hint);
    const name = basename(created.path);
    expect(name).toMatch(new RegExp(`^${slug}-[a-f0-9]{6}$`));
    expect(dirname(created.path)).toBe(join(repo, WORKTREE_DIR));
    expect(created).toMatchObject({ branch: `radian/${name}`, base: "HEAD", fallbackReason: expect.stringMatching(/origin/i) });
    expect(await git(created.path, "branch", "--show-current")).toBe(created.branch);
    expect(await git(created.path, "rev-parse", "HEAD")).toBe(await git(repo, "rev-parse", "HEAD"));
  });

  it("creates the exclude file when needed and adds the rule only once across concurrent creations", async () => {
    const exclude = join(repo, ".git", "info", "exclude");
    await rm(dirname(exclude), { recursive: true });
    await Promise.all([worktrees.createWorktree(repo, "First"), worktrees.createWorktree(repo, "Second")]);
    expect(await readFile(exclude, "utf8")).toBe("/.radian/worktrees/\n");
  });

  it("preserves an exclude rule's existing spelling and adds a missing newline before appending", async () => {
    const exclude = join(repo, ".git", "info", "exclude");
    await writeFile(exclude, "my-ignore-rule");
    await worktrees.createWorktree(repo, "First");
    expect(await readFile(exclude, "utf8")).toBe("my-ignore-rule\n/.radian/worktrees/\n");
    await writeFile(exclude, ".radian/worktrees/");
    await worktrees.createWorktree(repo, "Second");
    expect(await readFile(exclude, "utf8")).toBe(".radian/worktrees/");
  });

  it("fetches the default branch from a bare origin and falls back when fetching fails", async () => {
    const origin = join(temp, "origin.git");
    const start = await git(repo, "rev-parse", "HEAD");
    await git(temp, "init", "--bare", "--initial-branch=main", origin);
    await git(repo, "remote", "add", "origin", origin);
    await git(repo, "push", "origin", "main");
    await git(repo, "remote", "set-head", "origin", "main");
    await git(repo, "switch", "-c", "remote-only");
    await writeFile(join(repo, "settings.env"), "remote settings");
    await git(repo, "add", "settings.env");
    await git(repo, "commit", "-m", "Remote advance");
    const remoteHead = await git(repo, "rev-parse", "HEAD");
    await git(repo, "push", "origin", "HEAD:refs/heads/main");
    await git(repo, "switch", "main");
    await git(repo, "update-ref", "refs/remotes/origin/main", start);
    await writeFile(join(repo, ".gitignore"), "settings.env\n");
    await writeFile(join(repo, ".worktreeinclude"), "settings.env\n");
    await writeFile(join(repo, "settings.env"), "local settings");

    const created = await worktrees.createWorktree(repo, "From origin");
    expect(created.base).toBe("origin/main");
    expect(created.fallbackReason).toBeUndefined();
    expect(await git(created.path, "rev-parse", "HEAD")).toBe(remoteHead);
    expect(await readFile(join(created.path, "settings.env"), "utf8")).toBe("remote settings");
    expect(await worktrees.inspectRepo(created.path)).toStrictEqual({ repoRoot: repo, defaultBranch: "main" });

    await git(repo, "remote", "set-url", "origin", join(temp, "missing"));
    const fallback = await worktrees.createWorktree(repo, "Fetch unavailable");
    expect(fallback).toMatchObject({ base: "HEAD", fallbackReason: "Fetching from origin failed; using HEAD." });
    expect(await git(fallback.path, "rev-parse", "HEAD")).toBe(start);
    // HEAD lacks the uncommitted .gitignore rule, so a copy there would show up to git: not copied.
    await expect(lstat(join(fallback.path, "settings.env"))).rejects.toMatchObject({ code: "ENOENT" });
    await git(repo, "add", ".gitignore");
    await git(repo, "commit", "-m", "Ignore settings");
    const ignored = await worktrees.createWorktree(repo, "Fetch unavailable again");
    expect(await readFile(join(ignored.path, "settings.env"), "utf8")).toBe("local settings");
  });

  it("copies only regular files matching both .worktreeinclude and the standard Git ignore rules", async () => {
    await writeFile(join(repo, ".gitignore"), "ignored.env\nignored-only.env\nlink.env\nsettings/\n");
    await git(repo, "add", ".gitignore");
    await git(repo, "commit", "-m", "Ignore settings");
    await writeFile(join(repo, ".worktreeinclude"), "ignored.env\nunignored.env\nlink.env\nsettings/\ntracked.txt\n");
    await mkdir(join(repo, "settings"));
    const nestedFile = process.platform === "win32" ? "config local" : "config\nlocal";
    await writeFile(join(repo, "settings", nestedFile), "nested settings");
    await writeFile(join(repo, "ignored.env"), "ignored settings");
    await writeFile(join(repo, "ignored-only.env"), "ignored but not included");
    await writeFile(join(repo, "unignored.env"), "untracked and not ignored");
    await writeFile(join(repo, "tracked.txt"), "main checkout changes");
    await symlink("ignored.env", join(repo, "link.env"));

    const { path } = await worktrees.createWorktree(repo, "Copy settings");
    expect(await readFile(join(path, "ignored.env"), "utf8")).toBe("ignored settings");
    expect(await readFile(join(path, "settings", nestedFile), "utf8")).toBe("nested settings");
    expect(await readFile(join(path, "tracked.txt"), "utf8")).toBe("checked in");
    for (const skipped of ["link.env", "ignored-only.env", "unignored.env"])
      await expect(lstat(join(path, skipped))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("creates the worktree when none of the included files are ignored", async () => {
    await writeFile(join(repo, ".worktreeinclude"), "unignored.env\n");
    await writeFile(join(repo, "unignored.env"), "untracked and not ignored");
    const { path } = await worktrees.createWorktree(repo, "Nothing to copy");
    await expect(lstat(join(path, "unignored.env"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("surfaces Git's refusal to remove a dirty worktree, and keeps the branch on clean removal", async () => {
    const created = await worktrees.createWorktree(repo, "Keep the edits");
    const file = join(created.path, "tracked.txt");
    await writeFile(file, "keep this edit");
    await expect(worktrees.removeWorktree(repo, created.path)).rejects.toThrow(/modified or untracked files/);
    expect(await readFile(file, "utf8")).toBe("keep this edit");
    await writeFile(file, "checked in");
    await worktrees.removeWorktree(repo, created.path);
    await expect(lstat(created.path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await git(repo, "branch", "--list", created.branch)).toBe(created.branch);
  });

  it("keeps a worktree whose included ignored files were changed, and removes it once they match", async () => {
    await writeFile(join(repo, ".gitignore"), "*.env\n");
    await git(repo, "add", ".gitignore");
    await git(repo, "commit", "-m", "Ignore env files");
    await writeFile(join(repo, ".worktreeinclude"), "*.env\n");
    await writeFile(join(repo, "copied.env"), "original");
    const created = await worktrees.createWorktree(repo, "Edit env");

    await writeFile(join(created.path, "copied.env"), "edited");
    await expect(worktrees.removeWorktree(repo, created.path)).rejects.toThrow(/copied\.env/);
    await writeFile(join(created.path, "copied.env"), "original");
    await writeFile(join(created.path, "new.env"), "only here");
    await expect(worktrees.removeWorktree(repo, created.path)).rejects.toThrow(/new\.env/);
    expect(await readFile(join(created.path, "new.env"), "utf8")).toBe("only here");

    await rm(join(created.path, "new.env"));
    await worktrees.removeWorktree(repo, created.path);
    await expect(lstat(created.path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects paths outside the worktree directory and paths more than one level deep", async () => {
    const directory = join(repo, WORKTREE_DIR);
    const paths = [temp, directory, join(directory, "one", "two"), `${directory}/../../elsewhere`];
    for (const path of paths)
      await expect(worktrees.removeWorktree(repo, path)).rejects.toThrow("directly inside");
  });

  it("discards an unused worktree and its branch during rollback", async () => {
    const created = await worktrees.createWorktree(repo, "Discard after startup failure");
    await writeFile(join(created.path, "startup.tmp"), "temporary file");
    await worktrees.discardNewWorktree(created);
    await expect(lstat(created.path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await git(repo, "branch", "--list", created.branch)).toBe("");
  });

  it("finds the main checkout from a linked worktree and ignores non-repositories and bare repositories", async () => {
    const { path } = await worktrees.createWorktree(repo, "Linked");
    await expect(worktrees.inspectRepo(path)).resolves.toStrictEqual({ repoRoot: repo });
    await expect(worktrees.inspectRepo(temp)).resolves.toBeNull();
    const bare = join(temp, "bare", ".git");
    await git(temp, "init", "--bare", bare);
    await expect(worktrees.inspectRepo(bare)).resolves.toBeNull();
  });

  it("returns null when Git cannot be found on the supplied PATH", async () => {
    const noGit = new Worktrees(async () => ({ ...env, PATH: join(temp, "no-git") }));
    await expect(noGit.inspectRepo(repo)).resolves.toBeNull();
  });
});
