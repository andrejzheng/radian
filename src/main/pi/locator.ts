import { execFile } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import semver from "semver";
import { shellEnv } from "shell-env";
import { MIN_PI_VERSION, type PiStatus } from "../../shared/contracts";

const run = promisify(execFile);
const SHELL_TIMEOUT_MS = 5_000;
const VERSION_TIMEOUT_MS = 10_000;

/** X_OK also passes for searchable directories, so require a file (symlinks are followed). */
async function isExecutableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findExecutable(
  name: string,
  pathValue: string,
  check: (path: string) => Promise<boolean> = isExecutableFile,
): Promise<string | undefined> {
  for (const directory of pathValue.split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, name);
    if (await check(candidate)) return candidate;
  }
  return undefined;
}

/** Accepts only a whole stdout line such as `1.7.0`, `v1.7.0` or `pi 1.7.0`. */
export function parseVersion(stdout: string): string | undefined {
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(?:pi\s+)?v?(\S+)$/i);
    const version = match && semver.valid(match[1]);
    if (version) return version;
  }
  return undefined;
}

export function classify(
  path: string,
  stdout: string,
  stderr = "",
  minimum = MIN_PI_VERSION,
): PiStatus {
  const version = parseVersion(stdout);
  if (!version)
    return {
      state: "unrecognized",
      path,
      output: [stdout, stderr].filter(Boolean).join("\n").trim(),
      minimum,
    };
  if (semver.lt(version, minimum))
    return { state: "outdated", path, version, minimum };
  return { state: "ready", path, version };
}

/**
 * Apps launched from Finder or the Dock do not inherit the user's shell PATH,
 * so pi installed through npm, nvm or bun is only visible via the login shell.
 * A hanging shell startup script must not block detection forever.
 */
async function userEnvironment(): Promise<NodeJS.ProcessEnv> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`login shell did not answer within ${SHELL_TIMEOUT_MS} ms`)),
      SHELL_TIMEOUT_MS,
    );
  });
  try {
    return { ...process.env, ...(await Promise.race([shellEnv(), deadline])) };
  } catch (error) {
    console.error("[pi] using inherited environment:", error);
    return process.env;
  } finally {
    clearTimeout(timer);
  }
}

/** Resolved on every call: an nvm switch can move or remove pi at any time. */
export async function locatePi(): Promise<PiStatus> {
  const env = await userEnvironment();
  const path = await findExecutable("pi", env.PATH ?? "");
  if (!path) return { state: "missing", minimum: MIN_PI_VERSION };
  const { stdout, stderr } = await run(path, ["--version"], {
    env,
    timeout: VERSION_TIMEOUT_MS,
  });
  return classify(path, stdout, stderr);
}
