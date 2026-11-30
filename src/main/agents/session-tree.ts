import { PROMPT_IMAGE_TYPES, type PromptImage, type SessionTree, type TreeEntry } from "../../shared/contracts";
import type { RpcClient } from "./rpc-client";

export interface PiEntry {
  id: string;
  parentId: string | null;
  timestamp: string;
  type: string;
  message?: { role?: string; content?: unknown };
  content?: unknown;
  summary?: string;
  /** label entries */
  targetId?: string;
  label?: string;
}

/**
 * Reads the session as flat entries. `get_tree` would be the natural call, but pi serializes its
 * nested reply recursively and overflows the stack on long conversations; `get_entries` does not.
 * Entries come in append order, so every parent precedes its children.
 */
export async function readEntries(rpc: RpcClient): Promise<{ leafId: string | null; entries: PiEntry[] }> {
  const { entries, leafId } = await rpc.request<{ entries: PiEntry[]; leafId: string | null }>("get_entries");
  return { leafId: leafId ?? null, entries };
}

function textContent(content: unknown, separator: string): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join(separator);
}

function editableContent(entry: PiEntry): unknown {
  if (entry.type === "message" && entry.message?.role === "user") return entry.message.content;
  if (entry.type === "custom_message") return entry.content;
}

/** What `navigateTree` puts back in the editor when it rewinds to before this entry, if anything. */
export function editorContent(entry: PiEntry): { editorText: string; editorImages?: PromptImage[] } | undefined {
  const content = editableContent(entry);
  if (content === undefined) return;
  const images = Array.isArray(content)
    ? content.flatMap((block) =>
        block?.type === "image" && typeof block.data === "string" && PROMPT_IMAGE_TYPES.includes(block.mimeType)
          ? [{ data: block.data as string, mimeType: block.mimeType as PromptImage["mimeType"] }]
          : [])
    : [];
  return { editorText: textContent(content, ""), ...(images.length ? { editorImages: images } : {}) };
}

function treeEntry(entry: PiEntry, label: string | undefined): TreeEntry {
  const { id, parentId, timestamp, message } = entry;
  let kind: TreeEntry["kind"] = "other";
  let content: unknown;
  switch (entry.type) {
    case "message":
      if (message?.role === "user" || message?.role === "assistant") {
        kind = message.role;
        content = message.content;
      } else if (message?.role === "toolResult" || message?.role === "bashExecution") {
        kind = "tool";
      }
      break;
    case "custom_message":
      kind = "custom";
      content = entry.content;
      break;
    case "compaction":
    case "branch_summary":
      kind = entry.type === "compaction" ? "compaction" : "branchSummary";
      content = entry.summary;
      break;
  }
  const preview = textContent(content, " ").replace(/\s+/g, " ").trim().match(/^.{1,200}/u)?.[0];
  const hasImages = (kind === "user" || kind === "custom") &&
    Array.isArray(content) && content.some((block) => block?.type === "image");
  return { id, parentId, timestamp, kind, ...(preview && { preview }), ...(hasImages && { hasImages }),
    ...(label !== undefined && { label }) };
}

export async function publicTree(rpc: RpcClient): Promise<SessionTree> {
  const { leafId, entries } = await readEntries(rpc);
  // Labels are entries of their own; the latest one for a target wins and an empty one clears it.
  const labels = new Map<string, string | undefined>();
  for (const entry of entries)
    if (entry.type === "label" && entry.targetId) labels.set(entry.targetId, entry.label || undefined);
  return { leafId, entries: entries.map((entry) => treeEntry(entry, labels.get(entry.id))) };
}
