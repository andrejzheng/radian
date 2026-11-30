import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createScratchDirectory } from "./scratch";

describe("createScratchDirectory", () => {
  let base: string | undefined;
  afterEach(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });

  it("creates a new, empty, dated directory under the root, creating the root first", async () => {
    base = await mkdtemp(join(tmpdir(), "radian-scratch-"));
    const root = join(base, "scratch");
    const dir = await createScratchDirectory(root, new Date(2026, 10, 9));
    expect(dirname(dir)).toBe(root);
    expect(basename(dir)).toMatch(/^scratch-2026-11-09-[0-9a-f]{6}$/);
    expect((await stat(dir)).isDirectory()).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  });

  it("never hands out the same directory twice", async () => {
    base = await mkdtemp(join(tmpdir(), "radian-scratch-"));
    const dirs = await Promise.all(Array.from({ length: 20 }, () => createScratchDirectory(base!)));
    expect(new Set(dirs).size).toBe(20);
  });
});
