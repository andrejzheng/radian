import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseSessionFile } from "./parse";
import { appendSessionName } from "./rename";

describe("appendSessionName", () => {
  let temp: string;
  beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), "radian-rename-")); });
  afterEach(() => rm(temp, { recursive: true, force: true }));

  const header = { type: "session", version: 3, id: "s1", timestamp: "2026-11-28T00:00:00.000Z", cwd: "/project" };
  const message = { type: "message", id: "a1", parentId: null, timestamp: "2026-11-28T00:00:01.000Z", message: { role: "user", content: "hi" } };

  it("appends a session_info entry as a child of the last entry", async () => {
    const file = join(temp, "s.jsonl");
    await writeFile(file, `${JSON.stringify(header)}\n${JSON.stringify(message)}\n`);
    await appendSessionName(file, "  New\nname ");
    const lines = (await readFile(file, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(3);
    expect(lines[2]).toMatchObject({ type: "session_info", parentId: "a1", name: "New name" });
    expect(lines[2].id).toMatch(/^[0-9a-f]{8}$/);
    expect((await parseSessionFile(file))?.name).toBe("New name");
  });

  it("starts a new line when the file does not end with one", async () => {
    const file = join(temp, "s.jsonl");
    await writeFile(file, `${JSON.stringify(header)}\n${JSON.stringify(message)}`);
    await appendSessionName(file, "Named");
    expect((await parseSessionFile(file))?.name).toBe("Named");
  });

  it("refuses a file that is not a pi session", async () => {
    const file = join(temp, "s.jsonl");
    await writeFile(file, `${JSON.stringify(message)}\n`);
    await expect(appendSessionName(file, "Named")).rejects.toThrow("Not a pi session file");
  });
});
