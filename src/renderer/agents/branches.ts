import type { SessionTree, TreeEntry } from "../../shared/contracts";
import type { AgentMessage } from "../../shared/pi";

/** Alternatives for one user message on the active branch. */
export interface UserBranch {
  /** The entry this message was saved as; targeting it re-edits the message. */
  entryId: string;
  /** This message and the others sent at the same point, oldest first. */
  siblings: string[];
  /** Position of `entryId` in `siblings`. */
  index: number;
  /** Where to continue for each sibling: the most recent entry of its branch. */
  tips: Record<string, string>;
}

const isTurnStart = (entry: TreeEntry) => entry.kind === "user";

/** Compares a message with an entry preview the way main builds previews. */
function sameText(preview: string | undefined, message: AgentMessage): boolean {
  if (message.role !== "user") return false;
  const { content } = message as { content: unknown };
  const text = typeof content === "string"
    ? content
    : Array.isArray(content) ? content.flatMap((b) => (b?.type === "text" ? [b.text as string] : [])).join(" ") : "";
  const expected = text.replace(/\s+/g, " ").trim().match(/^.{1,200}/u)?.[0];
  return (preview ?? undefined) === (expected ?? undefined);
}

/**
 * Works out, for each user message shown, which other messages were sent in its place.
 * Messages are siblings when they follow the same earlier user turn, however the branch
 * split (re-editing the message, or continuing after a different reply).
 * Returns an entry per index of `messages`, for user messages on the active branch only.
 */
export function userBranches(tree: SessionTree, messages: AgentMessage[]): Map<number, UserBranch> {
  const byId = new Map(tree.entries.map((entry) => [entry.id, entry]));
  const order = new Map(tree.entries.map((entry, i) => [entry.id, i]));

  // The nearest user turn above each entry; null at the top of the session.
  const turnOf = new Map<string, string | null>();
  for (const entry of tree.entries) {
    const parent = entry.parentId === null ? undefined : byId.get(entry.parentId);
    turnOf.set(entry.id, parent ? (isTurnStart(parent) ? parent.id : (turnOf.get(parent.id) ?? null)) : null);
  }

  const siblingsOf = new Map<string | null, string[]>();
  for (const entry of tree.entries) {
    if (!isTurnStart(entry)) continue;
    const key = turnOf.get(entry.id) ?? null;
    siblingsOf.set(key, [...(siblingsOf.get(key) ?? []), entry.id]);
  }

  // The latest entry under each user turn is where its branch continues. Parents come before
  // children, so walking backwards settles every child before its parent.
  // pi cannot stop on a user message (it rewinds to before it), so a tip is the latest other entry
  // where one exists; a version that is only a message falls back to that message.
  const latest = new Map<string, string>();
  for (let i = tree.entries.length - 1; i >= 0; i--) {
    const entry = tree.entries[i];
    const below = latest.get(entry.id);
    const mine = below === undefined || better(entry.id, below) ? entry.id : below;
    latest.set(entry.id, mine);
    if (entry.parentId === null || !byId.has(entry.parentId)) continue;
    const theirs = latest.get(entry.parentId);
    if (theirs === undefined || better(mine, theirs)) latest.set(entry.parentId, mine);
  }
  function better(candidate: string, current: string): boolean {
    const stops = (id: string) => { const kind = byId.get(id)?.kind; return kind !== "user" && kind !== "custom"; };
    if (stops(candidate) !== stops(current)) return stops(candidate);
    return (order.get(candidate) ?? 0) > (order.get(current) ?? 0);
  }
  const tipOf = latest;

  // User turns on the active branch, oldest first.
  const path: string[] = [];
  for (let id = tree.leafId; id !== null; ) {
    const entry = byId.get(id);
    if (!entry) break;
    if (isTurnStart(entry)) path.unshift(entry.id);
    id = entry.parentId;
  }

  // After compaction pi's messages start partway through the branch, so line them up from the end.
  const shown = messages.flatMap((message, i) => (message.role === "user" ? [i] : []));
  const result = new Map<number, UserBranch>();
  for (let k = 1; k <= Math.min(shown.length, path.length); k++) {
    const entryId = path[path.length - k];
    // pi can leave an entry out of the conversation (context edits); stop at the first message that
    // does not match its entry rather than attach controls to the wrong one.
    if (!sameText(byId.get(entryId)?.preview, messages[shown[shown.length - k]])) break;
    const siblings = siblingsOf.get(turnOf.get(entryId) ?? null) ?? [entryId];
    result.set(shown[shown.length - k], {
      entryId,
      siblings,
      index: siblings.indexOf(entryId),
      tips: Object.fromEntries(siblings.map((id) => [id, tipOf.get(id) ?? id])),
    });
  }
  return result;
}
