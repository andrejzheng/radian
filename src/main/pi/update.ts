import type { net } from "electron";
import semver from "semver";
import { execPi } from "./packages";

/** Where pi itself looks for its latest release, for its own "Update Available" notice. */
export const LATEST_VERSION_URL = "https://pi.dev/api/latest-version";
const LATEST_TIMEOUT_MS = 10_000;

/**
 * The newest pi release when it is newer than `installed`, else null. Honours pi's own switches
 * for skipping the check (PI_OFFLINE, PI_SKIP_VERSION_CHECK).
 */
export async function newerPiVersion(
  installed: string,
  env: NodeJS.ProcessEnv,
  fetch: typeof net.fetch,
): Promise<string | null> {
  if (env.PI_OFFLINE || env.PI_SKIP_VERSION_CHECK) return null;
  const response = await fetch(LATEST_VERSION_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(LATEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`pi version check failed (HTTP ${response.status}).`);
  const data: unknown = await response.json();
  const version = data && typeof data === "object" && "version" in data && typeof data.version === "string"
    ? semver.valid(data.version.trim())
    : null;
  if (!version) throw new Error("pi.dev returned an invalid latest-version response.");
  return semver.gt(version, installed) ? version : null;
}

/**
 * Runs `pi update --self`, which updates pi the way it was installed (pi's installer, npm, pnpm,
 * bun or a configured selfUpdateCommand) and explains how to update it by hand when it cannot.
 * `--no-approve` keeps project-local pi files in `cwd` out of it. No timeout: a timeout would stop pi
 * but not the installer it started, which would then race a retry over the same installation.
 */
export async function updatePi(
  loadRuntime: () => Promise<{ path: string; env: NodeJS.ProcessEnv }>,
  cwd: string,
): Promise<void> {
  const { path, env } = await loadRuntime();
  await execPi(path, ["update", "--self", "--no-approve"], { cwd, env, timeout: 0 }, "pi update");
}
