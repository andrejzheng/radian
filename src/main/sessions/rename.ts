import { randomUUID } from "node:crypto";
import { appendFile, open, stat } from "node:fs/promises";
import { readLines } from "./parse";

/**
 * Names a session no pi has open, the way pi's own `/resume` rename does (SessionManager.appendSessionInfo):
 * a `session_info` entry appended as a child of the last entry, which pi then loads as the leaf.
 */
export async function appendSessionName(file: string, name: string): Promise<void> {
  const before = await stat(file);
  const ids = new Set<string>();
  let leafId: string | null = null;
  let headerSeen = false;
  for await (const line of readLines(file)) {
    if (!line.trim()) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const { type, id } = entry as { type?: unknown; id?: unknown };
    if (!headerSeen) {
      if (type !== "session") throw new Error("Not a pi session file");
      headerSeen = true;
      continue;
    }
    if (typeof id === "string") {
      ids.add(id);
      leafId = id;
    }
  }
  if (!headerSeen) throw new Error("Not a pi session file");

  let id = randomUUID().slice(0, 8);
  while (ids.has(id)) id = randomUUID().slice(0, 8);
  const entry = {
    type: "session_info",
    id,
    parentId: leafId,
    timestamp: new Date().toISOString(),
    name: name.replace(/[\r\n]+/g, " ").trim(),
  };
  // A pi in a terminal may have written meanwhile; naming the old leaf would move its branch back.
  const after = await stat(file);
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
    throw new Error("The session changed while renaming. Try again.");
  // A last line without its newline would otherwise run into the new entry.
  const separator = (await lastByte(file, after.size)) === "\n" ? "" : "\n";
  await appendFile(file, `${separator}${JSON.stringify(entry)}\n`);
}

/** Whether the file ends on a complete line, so no other writer is partway through a record. */
export async function endsWithNewline(file: string): Promise<boolean> {
  const { size } = await stat(file);
  return size === 0 || (await lastByte(file, size)) === "\n";
}

async function lastByte(file: string, size: number): Promise<string> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(1);
    await handle.read(buffer, 0, 1, size - 1);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}
