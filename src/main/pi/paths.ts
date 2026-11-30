import { join } from "node:path";

export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/** pi's agent directory, where its user settings, credentials and sessions live. */
export function agentDirectory(env: NodeJS.ProcessEnv, home: string): string {
  const override = env.PI_CODING_AGENT_DIR;
  return override ? expandHome(override, home) : join(home, ".pi", "agent");
}
