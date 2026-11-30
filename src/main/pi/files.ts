import { spawn } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";
import type { FileSuggestion } from "../../shared/contracts";
import { agentDirectory, expandHome } from "./paths";

// `@` file suggestions, the way pi's own editor makes them (pi-tui autocomplete.js): `fd` walks the
// folder (fast, respects .gitignore), entries are scored by name, and the best 20 are offered.

const MAX_WALK_RESULTS = 100;
const MAX_SUGGESTIONS = 20;
const FD_TIMEOUT_MS = 3000;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** fd's pattern for a query; one with `/` matches across path segments. */
export function fdPattern(query: string): string {
  if (!query.includes("/")) return escapeRegex(query);
  const trimmed = query.replace(/^\/+|\/+$/g, "");
  if (!trimmed) return query;
  const separator = "[\\\\/]";
  const pattern = trimmed.split("/").filter(Boolean).map(escapeRegex).join(separator);
  return query.endsWith("/") ? pattern + separator : pattern;
}

/** Higher is better; 0 drops the entry. Directories come first among equals. */
export function scoreEntry(path: string, query: string, isDirectory: boolean): number {
  const name = basename(path).toLowerCase();
  const q = query.toLowerCase();
  let score = 0;
  if (name === q) score = 100;
  else if (name.startsWith(q)) score = 80;
  else if (name.includes(q)) score = 50;
  else if (path.toLowerCase().includes(q)) score = 30;
  return isDirectory && score > 0 ? score + 10 : score;
}

interface Entry {
  path: string;
  isDirectory: boolean;
}

/** Best first: score, then shallower, then shorter, then alphabetical. */
export function rankEntries(entries: Entry[], query: string): Entry[] {
  const seen = new Set<string>();
  return entries
    .filter((e) => !seen.has(e.path) && !!seen.add(e.path))
    .map((e) => ({ ...e, score: query ? scoreEntry(e.path, query, e.isDirectory) : 1 }))
    .filter((e) => e.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.path.split("/").length - b.path.split("/").length ||
        a.path.length - b.path.length ||
        a.path.localeCompare(b.path),
    )
    .slice(0, MAX_SUGGESTIONS)
    .map(({ path, isDirectory }) => ({ path, isDirectory }));
}

async function isExecutable(path: string): Promise<boolean> {
  return access(path, constants.X_OK).then(() => true, () => false);
}

/** pi's own fd (it installs one under its agent directory), else one on the user's PATH. */
export async function findFd(env: NodeJS.ProcessEnv, home: string): Promise<string | undefined> {
  const piFd = join(agentDirectory(env, home), "bin", "fd");
  if (await isExecutable(piFd)) return piFd;
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    if (await isExecutable(join(dir, "fd"))) return join(dir, "fd");
  }
}

function walk(fd: string, baseDir: string, query: string, maxDepth?: number): Promise<Entry[]> {
  const args = ["--base-directory", baseDir, "--max-results", String(MAX_WALK_RESULTS), "--type", "f", "--type", "d",
    "--follow", "--hidden", "--exclude", ".git"];
  if (maxDepth !== undefined) args.push("--max-depth", String(maxDepth));
  if (query.includes("/")) args.push("--full-path");
  // After `--`, a query starting with "-" is a pattern, never an fd option.
  if (query) args.push("--", fdPattern(query));
  return new Promise((resolve) => {
    const child = spawn(fd, args, { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), FD_TIMEOUT_MS);
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.on("error", () => resolve([]));
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve([]);
      resolve(
        stdout.split("\n").filter(Boolean).map((line) => {
          const isDirectory = line.endsWith("/");
          return { path: isDirectory ? line.slice(0, -1) : line, isDirectory };
        }),
      );
    });
  });
}

/**
 * Suggestions for `@query` in a session working in `cwd`. A query with a `/` searches inside that
 * directory (relative, `~/` or absolute) and keeps the typed part in front of each path.
 */
export async function suggestFiles(fd: string, cwd: string, home: string, query: string): Promise<FileSuggestion[]> {
  let baseDir = cwd;
  let typedBase = "";
  let search = query;
  const slash = query.lastIndexOf("/");
  if (slash !== -1) {
    const base = query.slice(0, slash + 1);
    const dir = base.startsWith("~/") ? expandHome(base, home) : isAbsolute(base) ? base : join(cwd, base);
    if (await stat(dir).then((s) => s.isDirectory(), () => false)) {
      baseDir = dir;
      typedBase = base;
      search = query.slice(slash + 1);
    }
  }
  const [near, deep] = await Promise.all([walk(fd, baseDir, search, 1), walk(fd, baseDir, search)]);
  return rankEntries([...near, ...deep], search).map(({ path, isDirectory }) => ({ path: typedBase + path, isDirectory }));
}
