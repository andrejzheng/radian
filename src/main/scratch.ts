import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Makes a fresh, empty working directory for a session started without a folder, so files from
 * different conversations never mix: `<root>/scratch-YYYY-MM-DD-xxxxxx`, like Claude Code's scratch workspaces.
 */
export async function createScratchDirectory(root: string, now = new Date()): Promise<string> {
  await mkdir(root, { recursive: true });
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  // A clash in 2^24 names is unlikely; mkdir without `recursive` fails rather than reuse one.
  for (let attempt = 0; ; attempt++) {
    const dir = join(root, `scratch-${date}-${randomBytes(3).toString("hex")}`);
    try {
      await mkdir(dir);
      return dir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 4) throw error;
    }
  }
}
