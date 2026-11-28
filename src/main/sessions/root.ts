import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

function agentDirectory(env: NodeJS.ProcessEnv, home: string): string {
  const override = env.PI_CODING_AGENT_DIR;
  return override ? expandHome(override, home) : join(home, ".pi", "agent");
}

export function resolveSessionRoot(
  env: NodeJS.ProcessEnv,
  home: string,
  settings: unknown,
): string {
  const override = env.PI_CODING_AGENT_SESSION_DIR;
  if (override) return expandHome(override, home);

  const sessionDir =
    settings && typeof settings === "object" && "sessionDir" in settings
      ? settings.sessionDir
      : undefined;
  // Relative settings apply to individual working directories in pi.
  if (typeof sessionDir === "string" && (isAbsolute(sessionDir) || sessionDir === "~" || sessionDir.startsWith("~/")))
    return expandHome(sessionDir, home);

  return join(agentDirectory(env, home), "sessions");
}

export async function readSessionRoot(
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<string> {
  if (env.PI_CODING_AGENT_SESSION_DIR)
    return resolve(resolveSessionRoot(env, home, undefined));

  let settings: unknown;
  try {
    settings = JSON.parse(await readFile(join(agentDirectory(env, home), "settings.json"), "utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT")
      throw error;
  }
  return resolve(resolveSessionRoot(env, home, settings));
}
