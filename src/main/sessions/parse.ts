import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { MAX_SESSION_VERSION, type SessionSummary } from "../../shared/contracts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseObject(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (isObject(value)) return value;
  } catch {
    // The last record may still be getting written by pi.
  }
}

function parseHeader(line: string, file: string, updatedAt: number): SessionSummary | undefined {
  const header = parseObject(line);
  if (header?.type !== "session") return;

  const { id, cwd, timestamp } = header;
  const version = header.version === undefined ? 1 : header.version;
  if (typeof id !== "string" || !id || typeof cwd !== "string" || !cwd ||
      typeof timestamp !== "string" || typeof version !== "number" ||
      !Number.isInteger(version) || version <= 0) return;

  return { id, file, cwd, createdAt: timestamp, updatedAt, supported: version <= MAX_SESSION_VERSION };
}

function userPreview(content: unknown): string | undefined {
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (isObject(block) && block.type === "text" && typeof block.text === "string")
        parts.push(block.text);
    }
    text = parts.join(" ");
  }
  return text.replace(/\s+/g, " ").trim().match(/^.{1,200}/u)?.[0];
}

export async function parseSessionLines(
  lines: Iterable<string> | AsyncIterable<string>,
  file: string,
  updatedAt: number,
): Promise<SessionSummary | undefined> {
  let summary: SessionSummary | undefined;
  for await (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!summary) {
      summary = parseHeader(line, file, updatedAt);
      if (!summary?.supported) return summary;
      continue;
    }

    // Pi writes compact JSON, so most records can be skipped without decoding them.
    if (!line.includes('"type":"session_info"') &&
        (summary.preview || !line.includes('"role":"user"'))) continue;

    const entry = parseObject(line);
    if (entry?.type === "session_info") {
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      if (name) summary.name = name;
      else delete summary.name;
    } else if (!summary.preview && entry?.type === "message" &&
        isObject(entry.message) && entry.message.role === "user") {
      const preview = userPreview(entry.message.content);
      if (preview) summary.preview = preview;
    }
  }
  return summary;
}

export async function* readLines(file: string): AsyncGenerator<string> {
  let pending = "";
  for await (const chunk of createReadStream(file, { encoding: "utf8" })) {
    const parts = (chunk as string).split("\n");
    pending += parts[0];
    if (parts.length === 1) continue;
    yield pending;
    for (let i = 1; i < parts.length - 1; i++) yield parts[i];
    pending = parts[parts.length - 1];
  }
  if (pending) yield pending;
}

export async function parseSessionFile(file: string): Promise<SessionSummary | undefined> {
  const path = resolve(file);
  try {
    const { mtimeMs } = await stat(path);
    return await parseSessionLines(readLines(path), path, mtimeMs);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
}
