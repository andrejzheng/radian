import { shellEnv } from "shell-env";

const SHELL_TIMEOUT_MS = 5_000;

// Finder and the Dock may omit pi's PATH and configuration from the inherited environment.
export async function userEnvironment(): Promise<NodeJS.ProcessEnv> {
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
