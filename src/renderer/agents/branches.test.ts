import { describe, expect, it } from "vitest";
import type { SessionTree, TreeEntry } from "../../shared/contracts";
import type { AgentMessage } from "../../shared/pi";
import { userBranches } from "./branches";

const e = (id: string, parentId: string | null, kind: TreeEntry["kind"], preview?: string): TreeEntry =>
  ({ id, parentId, kind, timestamp: "2026-01-01T00:00:00Z", ...(preview && { preview }) });
const user = (text: string) => ({ role: "user", content: text, timestamp: 1 }) as AgentMessage;
const reply = { role: "assistant", content: [], timestamp: 1 } as unknown as AgentMessage;

// u1 ─ a1 ─┬─ u2 ─ a2            (first answer to a1)
//          ├─ u2b ─ a2b ─ u3b    (re-edited second message, continued further)
//          └─ (a1 retry) a1x ─ u2c
const entries: TreeEntry[] = [
  e("u1", null, "user", "one"), e("a1", "u1", "assistant"),
  e("u2", "a1", "user", "two"), e("a2", "u2", "assistant"),
  e("u2b", "a1", "user", "two b"), e("a2b", "u2b", "assistant"), e("u3b", "a2b", "user", "three"),
  e("a1x", "u1", "assistant"), e("u2c", "a1x", "user", "two c"), e("m", "u2c", "other"),
];

describe("userBranches", () => {
  it("groups messages sent after the same earlier turn and finds where each branch continues", () => {
    const tree: SessionTree = { leafId: "a2", entries };
    const branches = userBranches(tree, [user("one"), reply, user("two"), reply]);
    expect(branches.get(0)).toMatchObject({ entryId: "u1", siblings: ["u1"], index: 0 });
    expect(branches.get(2)).toEqual({
      entryId: "u2",
      siblings: ["u2", "u2b", "u2c"],
      index: 0,
      // pi cannot stop on a user message, so u2b's version continues after its last reply.
      tips: { u2: "a2", u2b: "a2b", u2c: "m" },
    });
  });

  it("lines up from the end when compaction dropped earlier messages", () => {
    const tree: SessionTree = { leafId: "u3b", entries };
    const summary = { role: "compactionSummary", summary: "", tokensBefore: 1, timestamp: 1 } as AgentMessage;
    const branches = userBranches(tree, [summary, user("two b"), reply, user("three")]);
    expect([...branches.keys()]).toEqual([3, 1]);
    expect(branches.get(1)).toMatchObject({ entryId: "u2b", index: 1 });
    expect(branches.get(3)).toMatchObject({ entryId: "u3b", siblings: ["u3b"] });
  });

  it("stops pairing at a message that does not match its entry", () => {
    const tree: SessionTree = { leafId: "a2", entries };
    // A context edit hid "two" from pi's messages, so "one" would otherwise land on u2.
    const branches = userBranches(tree, [user("one"), reply]);
    expect(branches.size).toBe(0);
  });

  it("handles an empty session", () => {
    expect(userBranches({ leafId: null, entries: [] }, []).size).toBe(0);
  });
});
