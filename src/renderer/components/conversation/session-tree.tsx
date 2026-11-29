import { IconAlertTriangle, IconBinaryTree, IconCornerDownRight, IconLoader2, IconPhoto } from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import { turnTree, type TurnEnd, type TurnNode } from "@/agents/branches";
import type { AgentView } from "@/agents/reduce";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useAgents } from "@/stores/agents";
import { cn } from "@/utils/cn";
import { DialogCard } from "./dialog";

function time(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}

interface Selection {
  turn: string;
  /** A specific place to continue from, when the turn has several. */
  end?: string;
}

const dot = (filled: boolean) =>
  cn("mt-1.5 size-2 shrink-0 rounded-full border", filled ? "border-accent bg-accent" : "border-muted-foreground/60");

function TurnRow({ node, selected, onSelect }: { node: TurnNode; selected: boolean; onSelect: () => void }) {
  // With one place to continue from, its reply sits under the message; several get rows of their own.
  const only = node.ends.length === 1 ? node.ends[0] : undefined;
  const reply = only?.label && (only.kind === "summary" ? `Summary: ${only.label}` : only.label);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn("flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-muted/70", selected && "bg-muted")}
    >
      <span className={dot(node.onPath)} />
      <span className="min-w-0 flex-1">
        <span className={cn("flex items-center gap-1.5 text-[13px]", !node.onPath && "text-muted-foreground")}>
          {node.hasImages && <IconPhoto className="size-3.5 shrink-0" />}
          <span className="truncate">{node.preview || "(image)"}</span>
          {node.current && <span className="shrink-0 rounded bg-accent/15 px-1.5 text-[11px] text-accent">current</span>}
        </span>
        {reply && <span className="block truncate text-[12px] text-muted-foreground">{reply}</span>}
      </span>
      <span className="shrink-0 pt-0.5 text-[11px] text-muted-foreground tabular-nums">{time(node.timestamp)}</span>
    </button>
  );
}

function EndRow({ end, selected, onSelect }: { end: TurnEnd; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "flex w-full items-center gap-2 rounded-md py-1 pr-2 pl-7 text-left text-[12px] text-muted-foreground hover:bg-muted/70",
        selected && "bg-muted",
      )}
    >
      <IconCornerDownRight className="size-3.5 shrink-0" />
      <span className={cn("truncate", end.onPath && "text-foreground")}>
        {end.kind === "summary" ? `Summary: ${end.label ?? ""}` : (end.label ?? "(no reply)")}
      </span>
    </button>
  );
}

/** Turns that follow one another stay at one level; the tree only indents where the session branched. */
function Turns({ nodes, selection, onSelect }: { nodes: TurnNode[]; selection?: Selection; onSelect: (s: Selection) => void }) {
  return (
    <>
      {nodes.map((node) => (
        <div key={node.id}>
          <TurnRow node={node} selected={selection?.turn === node.id && !selection.end} onSelect={() => onSelect({ turn: node.id })} />
          {node.ends.length > 1 &&
            node.ends.map((end) => (
              <EndRow
                key={end.id}
                end={end}
                selected={selection?.end === end.id}
                onSelect={() => onSelect({ turn: node.id, end: end.id })}
              />
            ))}
          {node.children.length === 1 && <Turns nodes={node.children} selection={selection} onSelect={onSelect} />}
          {node.children.length > 1 && (
            <div className="ml-3 border-l border-border pl-2">
              <Turns nodes={node.children} selection={selection} onSelect={onSelect} />
            </div>
          )}
        </div>
      ))}
    </>
  );
}

function find(nodes: TurnNode[], id: string): TurnNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    const hit = find(node.children, id);
    if (hit) return hit;
  }
}

/**
 * The whole session at a glance, like `/tree` in the pi terminal app: pick any turn to continue after
 * its reply or to edit it, optionally summarizing the branch being left.
 */
export function SessionTree({ view }: { view: AgentView }) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [summarize, setSummarize] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [failure, setFailure] = useState<string>();
  const loadTree = useAgents((s) => s.loadTree);
  const navigate = useAgents((s) => s.navigate);
  const abort = useAgents((s) => s.abort);
  const stored = useAgents((s) => s.trees[view.agentId]);
  const busy = useAgents((s) => !!s.navigating[view.agentId]);
  const idle = view.status === "idle" && !view.compacting;
  const roots = useMemo(() => (stored ? turnTree(stored.tree) : []), [stored]);
  const node = selection ? find(roots, selection.turn) : undefined;
  const end = node && (node.ends.find((e) => e.id === selection?.end) ?? node.continueAt);
  const leafId = stored?.tree.leafId;

  useEffect(() => {
    if (open) void loadTree(view.agentId);
  }, [open, view.agentId, loadTree]);

  // Each action is checked on its own: editing the current turn or continuing where pi already is leaves nothing behind.
  const editLeaves = !!node && !node.current;
  const continueLeaves = !!end && end.id !== leafId;

  async function go(targetId: string, leaves: boolean) {
    setFailure(undefined);
    const useSummary = summarize && leaves;
    const moved = await navigate(
      view.agentId,
      targetId,
      useSummary ? { summarize: true, instructions: instructions.trim() || undefined } : undefined,
    );
    if (moved) setOpen(false);
    else setFailure(useAgents.getState().error ?? "The branch did not change.");
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : setOpen(next))}>
      <DialogTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Session tree" title="Session tree" />}>
        <IconBinaryTree />
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <div className="flex flex-col gap-1 pr-8">
          <DialogTitle>Session tree</DialogTitle>
          <DialogDescription>Every version of this conversation. Pick a turn to continue from it or to edit it.</DialogDescription>
        </div>
        <div className="-mx-2 min-h-24 flex-1 overflow-y-auto">
          {!stored && <p className="px-2 text-[13px] text-muted-foreground">Loading…</p>}
          {stored && roots.length === 0 && <p className="px-2 text-[13px] text-muted-foreground">No messages yet.</p>}
          <Turns nodes={roots} selection={selection} onSelect={(s) => { setSelection(s); setFailure(undefined); }} />
        </div>
        {/* An extension may ask something while the branch switches (session_before_tree); answer it here. */}
        {busy && view.ui.dialogs.length > 0 && <DialogCard agentId={view.agentId} dialogs={view.ui.dialogs} />}
        {node && (
          <div className="flex flex-col gap-3 border-t border-border pt-3">
            {(editLeaves || continueLeaves) && (
              <label className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" checked={summarize} onChange={(e) => setSummarize(e.target.checked)} className="accent-accent" />
                Summarize the branch you are leaving
                <span className="text-muted-foreground">(uses the model)</span>
              </label>
            )}
            {(editLeaves || continueLeaves) && summarize && (
              <input
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Optional instructions for the summary"
                className="h-8 rounded-md border border-border bg-background px-2.5 text-[13px] outline-none focus:border-input"
              />
            )}
            {failure && !busy && (
              <p className="flex items-start gap-2 text-[12.5px] text-destructive">
                <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                {failure}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              {busy && (
                <span className="mr-auto flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                  <IconLoader2 className="size-3.5 animate-spin" />
                  Switching…
                  <button type="button" className="rounded px-1 underline-offset-2 hover:text-foreground hover:underline" onClick={() => void abort(view.agentId)}>
                    Stop
                  </button>
                </span>
              )}
              {!idle && !busy && <span className="mr-auto text-[12.5px] text-muted-foreground">Available when pi finishes.</span>}
              <Button variant="outline" size="sm" disabled={!idle || busy} onClick={() => void go(node.id, editLeaves)}>
                Edit this message
              </Button>
              <Button size="sm" disabled={!idle || busy || !continueLeaves} onClick={() => end && void go(end.id, continueLeaves)}>
                Continue from here
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
