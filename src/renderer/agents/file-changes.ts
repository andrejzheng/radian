import type { ToolCall, ToolResult } from "../../shared/pi";

/** What an edit or write tool call did to a file, in a form the diff view can show. */
export type FileChange = { path: string; added: number; removed: number } & (
  /** pi's own unified patch for a finished edit, with real line numbers. */
  | { kind: "patch"; patch: string }
  /** The replacements the model asked for, before pi reported a result (or when it failed). */
  | { kind: "edits"; edits: { oldText: string; newText: string }[] }
  /** The full content a write put in the file; what it replaced is unknown. */
  | { kind: "write"; contents: string }
);

const lineCount = (text: string) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);

function patchCounts(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  // File headers come before the first hunk; inside hunks a "---" line is a deleted "--" line.
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

function readEdits(args: Record<string, unknown>): { oldText: string; newText: string }[] {
  const list = Array.isArray(args.edits) ? args.edits : [args];
  return list.flatMap((edit) =>
    edit && typeof edit.oldText === "string" && typeof edit.newText === "string"
      ? [{ oldText: edit.oldText as string, newText: edit.newText as string }]
      : [],
  );
}

/** Built-in `edit` and `write` calls only; other tools (and extension overrides with other shapes) get none. */
export function fileChange(call: ToolCall, result?: ToolResult, failed = false): FileChange | undefined {
  const args = call.arguments ?? {};
  const path = typeof args.path === "string" ? args.path : undefined;
  if (!path) return;
  if (call.name === "edit") {
    const patch = (result?.details as { patch?: unknown } | undefined)?.patch;
    if (!failed && typeof patch === "string" && patch.includes("@@")) return { kind: "patch", path, patch, ...patchCounts(patch) };
    const edits = readEdits(args);
    if (!edits.length) return;
    return {
      kind: "edits",
      path,
      edits,
      added: edits.reduce((n, e) => n + lineCount(e.newText), 0),
      removed: edits.reduce((n, e) => n + lineCount(e.oldText), 0),
    };
  }
  if (call.name === "write" && typeof args.content === "string")
    return { kind: "write", path, contents: args.content, added: lineCount(args.content), removed: 0 };
}
