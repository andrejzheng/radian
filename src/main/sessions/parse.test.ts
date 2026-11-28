import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_SESSION_VERSION } from "../../shared/contracts";
import { parseSessionFile, parseSessionLines } from "./parse";

const header = { type: "session", id: "session-id", timestamp: "2026-11-28T00:00:00.000Z", cwd: "/project" };
const headerLine = JSON.stringify({ ...header, version: MAX_SESSION_VERSION });
const file = join(tmpdir(), "session.jsonl");
const updatedAt = 1_700_000_000_000;

function message(content: unknown, role = "user"): string {
  return JSON.stringify({ type: "message", message: { role, content } });
}

function info(name?: unknown): string {
  return JSON.stringify({ type: "session_info", name });
}

describe("parseSessionLines", () => {
  it("uses the first nonempty user message and folds whitespace before truncating", async () => {
    const summary = await parseSessionLines([
      headerLine,
      message("ignore this", "assistant"),
      message(" \t \n "),
      message(`  first\n\tsecond  ${"😀".repeat(200)}`),
      message("ignore this later user message"),
    ], file, updatedAt);
    expect(summary?.preview).toBe(`first second ${"😀".repeat(187)}`);
  });

  it("uses only text blocks in array content and tolerates malformed or unknown records", async () => {
    const summary = await parseSessionLines([
      headerLine,
      ' {"type":"session_info",',
      ' {"type":"message","message":{"role":"user",',
      '{"type":"custom","message":{"role":"user","content":"ignore this"}}',
      message([{ type: "image", data: "image only" }]),
      message([
        { type: "text", text: " one " },
        null,
        { type: "image", text: "not text" },
        { type: "text", text: false },
        { type: "text", text: "two\n three" },
      ]),
      info(" old name "),
      info(" new name \t"),
    ], file, updatedAt);
    expect(summary).toMatchObject({ preview: "one two three", name: "new name" });
  });

  it.each([
    ["a missing name", info()],
    ["a non-string name", info(42)],
    ["a whitespace-only name", info(" \t ")],
  ])("clears the old name with %s", async (_label, clear) => {
    const summary = await parseSessionLines([headerLine, info("old name"), clear], file, updatedAt);
    expect(summary).toBeDefined();
    expect(summary).not.toHaveProperty("name");
  });

  it("reads entries from version 1 files without a version field", async () => {
    const summary = await parseSessionLines([JSON.stringify(header), message("legacy")], file, updatedAt);
    expect(summary).toMatchObject({ supported: true, preview: "legacy" });
  });

  it.each([0, -1, 1.5, "3", null, true])("rejects an invalid version %s", async (version) => {
    const line = JSON.stringify({ ...header, version });
    await expect(parseSessionLines([line], file, updatedAt)).resolves.toBeUndefined();
  });

  it.each([
    ["malformed header", ["{", headerLine]],
    ["non-header first line", [info("name"), headerLine]],
    ["blank first line", ["", headerLine]],
    ["missing id", [JSON.stringify({ ...header, id: undefined })]],
    ["missing cwd", [JSON.stringify({ ...header, cwd: undefined })]],
    ["missing timestamp", [JSON.stringify({ ...header, timestamp: undefined })]],
    ["empty file", []],
  ])("rejects %s", async (_label, lines) => {
    await expect(parseSessionLines(lines, file, updatedAt)).resolves.toBeUndefined();
  });

  it("returns only header fields and stops consuming lines for a newer version", async () => {
    function* lines() {
      yield JSON.stringify({ ...header, version: MAX_SESSION_VERSION + 1 });
      throw new Error("Unsupported session body was read");
    }

    await expect(parseSessionLines(lines(), file, updatedAt)).resolves.toEqual({
      id: header.id, cwd: header.cwd, file, createdAt: header.timestamp, updatedAt, supported: false,
    });
  });
});

describe("parseSessionFile", () => {
  it("streams CRLF records across chunks, including a final line with no terminator", async () => {
    const dir = await mkdtemp(join(tmpdir(), "radian-parse-"));
    try {
      const path = join(dir, "session.jsonl");
      const largeEntry = JSON.stringify({ type: "custom", data: "x".repeat(9 * 1024 * 1024) });
      await writeFile(path, [headerLine, message("  a real\nuser message  "), largeEntry, info("Example")].join("\r\n"));
      await utimes(path, updatedAt / 1000, updatedAt / 1000);

      await expect(parseSessionFile(path)).resolves.toEqual({
        id: header.id,
        file: path,
        cwd: header.cwd,
        name: "Example",
        preview: "a real user message",
        createdAt: header.timestamp,
        updatedAt: (await stat(path)).mtimeMs,
        supported: true,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
