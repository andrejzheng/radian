import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const PROFILE = "radian-notary";
const ATTEMPTS = 20;
const RETRY_DELAY_MS = 15_000;

type NotaryResult = { status?: string; id?: string; message?: string };

function notarytool(args: string[]): NotaryResult {
  const command = ["notarytool", ...args, "--keychain-profile", PROFILE, "--output-format", "json"];
  try {
    return JSON.parse(execFileSync("xcrun", command, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
  } catch (error) {
    // `wait` exits non-zero for a finished-but-rejected submission; that answer is final, not a network error.
    const stdout = (error as { stdout?: string }).stdout;
    const result = stdout ? (JSON.parse(stdout) as NotaryResult) : undefined;
    if (result?.status) return result;
    throw error;
  }
}

/** Retries a notarytool call on network failures; Apple keeps the submission meanwhile. */
async function withRetry<T>(label: string, call: () => T): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return call();
    } catch (error) {
      if (attempt >= ATTEMPTS) throw error;
      console.warn(`notarytool ${label} failed (attempt ${attempt}/${ATTEMPTS}); retrying in ${RETRY_DELAY_MS / 1000}s`);
      await sleep(RETRY_DELAY_MS);
    }
  }
}

/**
 * Notarizes `file` (a .zip of the app, or a .dmg) and returns once Apple accepts it.
 * Submits once, then waits by submission id, so a dropped connection does not restart the upload.
 */
export async function notarize(file: string): Promise<void> {
  const { id } = await withRetry("submit", () => notarytool(["submit", file, "--no-wait"]));
  if (!id) throw new Error(`notarytool did not return a submission id for ${file}`);
  console.log(`Notarizing ${file} (submission ${id})`);
  const { status } = await withRetry("wait", () => notarytool(["wait", id]));
  if (status !== "Accepted") {
    const log = execFileSync("xcrun", ["notarytool", "log", id, "--keychain-profile", PROFILE], { encoding: "utf8" });
    throw new Error(`Notarization of ${file} finished with status ${status}:\n${log}`);
  }
}
