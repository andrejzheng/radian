import { describe, expect, it } from "vitest";
import type { ToolCall } from "../../shared/pi";
import { fileChange } from "./file-changes";

const call = (name: string, args: Record<string, unknown>): ToolCall => ({ type: "toolCall", id: "t", name, arguments: args });
const patch = [
  "Index: src/a.ts", "===", "--- src/a.ts", "+++ src/a.ts",
  "@@ -1,3 +1,4 @@", " keep", "-old", "+new", "+added", " keep",
].join("\n");

describe("fileChange", () => {
  it("uses pi's patch for a finished edit and counts its lines", () => {
    expect(fileChange(call("edit", { path: "src/a.ts", edits: [] }), { content: [], details: { patch, diff: "" } }))
      .toEqual({ kind: "patch", path: "src/a.ts", patch, added: 2, removed: 1 });
  });

  it("falls back to the requested replacements while running or after a failure", () => {
    const edit = call("edit", { path: "a.ts", edits: [{ oldText: "a\nb", newText: "c" }, { oldText: "x", newText: "y\nz\n" }] });
    expect(fileChange(edit)).toMatchObject({ kind: "edits", added: 3, removed: 3 });
    expect(fileChange(edit, { content: [], details: { patch } }, true)).toMatchObject({ kind: "edits" });
    // Older pi releases took one replacement at the top level.
    expect(fileChange(call("edit", { path: "a.ts", oldText: "a", newText: "b" }))).toMatchObject({ kind: "edits", added: 1, removed: 1 });
  });

  it("shows a write as its content", () => {
    expect(fileChange(call("write", { path: "n.md", content: "one\ntwo\n" }))).toEqual({
      kind: "write", path: "n.md", contents: "one\ntwo\n", added: 2, removed: 0,
    });
  });

  it("ignores other tools and calls without a path or edits", () => {
    expect(fileChange(call("bash", { command: "ls" }))).toBeUndefined();
    expect(fileChange(call("edit", { edits: [{ oldText: "a", newText: "b" }] }))).toBeUndefined();
    expect(fileChange(call("edit", { path: "a.ts", edits: [{ oldText: 1 }] }))).toBeUndefined();
  });
  it("counts changed lines that look like patch headers", () => {
    const tricky = ["--- a.md", "+++ a.md", "@@ -1,2 +1,2 @@", "----", "+++ heading", " keep"].join("\n");
    expect(fileChange(call("edit", { path: "a.md", edits: [] }), { content: [], details: { patch: tricky } }))
      .toMatchObject({ added: 1, removed: 1 });
  });
});
