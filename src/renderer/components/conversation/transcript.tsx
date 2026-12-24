import {
  IconAlertTriangle,
  IconChevronLeft,
  IconChevronRight,
  IconInfoCircle,
  IconPencil,
  IconRefresh,
  IconTerminal2,
} from "@tabler/icons-react";
import { useEffect, useMemo, type ReactNode } from "react";
import { Virtuoso } from "react-virtuoso";
import type {
  AgentMessage,
  BashExecutionMessage,
  CustomMessage,
  ImageContent,
  TextContent,
  UserMessage,
} from "../../../shared/pi";
import { userBranches, type UserBranch } from "@/agents/branches";
import type { AgentView, Notice } from "@/agents/reduce";
import { buildRows, type Row } from "@/agents/rows";
import { Button } from "@/components/ui/button";
import { useAgents } from "@/stores/agents";
import { Activity, ActivityProvider } from "./activity";
import { Markdown } from "./markdown";

function plainText(content: string | (TextContent | ImageContent)[]): string {
  if (typeof content === "string") return content;
  return content.map((b) => (b.type === "text" ? b.text : "[image]")).join("\n");
}

/** Actions under a user message: switch between the alternatives sent in its place, or edit it. */
function BranchBar({ agentId, branch, idle }: { agentId: string; branch?: UserBranch; idle: boolean }) {
  const navigate = useAgents((s) => s.navigate);
  if (!branch) return null;
  const { siblings, index, tips } = branch;
  const go = (i: number) => void navigate(agentId, tips[siblings[i]]);
  const hint = idle ? undefined : "Available when pi finishes";
  return (
    <div className="flex items-center gap-0.5 text-[12px] text-muted-foreground">
      {siblings.length > 1 && (
        <>
          <Button variant="ghost" size="icon-xs" aria-label="Previous version" title={hint} disabled={!idle || index === 0} onClick={() => go(index - 1)}>
            <IconChevronLeft />
          </Button>
          <span className="tabular-nums">{index + 1} / {siblings.length}</span>
          <Button variant="ghost" size="icon-xs" aria-label="Next version" title={hint} disabled={!idle || index === siblings.length - 1} onClick={() => go(index + 1)}>
            <IconChevronRight />
          </Button>
        </>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Edit message"
        title={hint ?? "Edit and resend; the current replies stay as another version"}
        disabled={!idle}
        className={siblings.length > 1 ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}
        onClick={() => void navigate(agentId, branch.entryId)}
      >
        <IconPencil />
      </Button>
    </div>
  );
}

function UserRow({ message, bar }: { message: UserMessage; bar?: ReactNode }) {
  const blocks = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
  const images = blocks.filter((b): b is ImageContent => b.type === "image");
  const text = blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
  return (
    <div className="group flex flex-col items-end gap-1.5 pt-3">
      {images.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
          {images.map((image, i) => (
            <img
              key={i}
              src={`data:${image.mimeType};base64,${image.data}`}
              alt=""
              className="max-h-48 max-w-64 rounded-xl border border-border object-contain"
            />
          ))}
        </div>
      )}
      {text.trim() && (
        <div className="max-w-[85%] rounded-2xl bg-secondary px-4 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap">
          {text}
        </div>
      )}
      {bar}
    </div>
  );
}

function BashRow({ message }: { message: BashExecutionMessage }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-panel font-mono text-[12px]">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-foreground">
        <IconTerminal2 className="size-4 text-muted-foreground" />
        <span className="truncate">$ {message.command}</span>
        {message.exitCode !== undefined && message.exitCode !== 0 && (
          <span className="ml-auto text-destructive">exit {message.exitCode}</span>
        )}
      </div>
      <pre className="max-h-80 overflow-auto px-3 py-2 whitespace-pre-wrap text-foreground/85">{message.output}</pre>
    </div>
  );
}

function Divider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 py-1 text-[12px] text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      {label}
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

function MessageRow({ message, bar }: { message: AgentMessage; bar?: ReactNode }) {
  switch (message.role) {
    case "user":
      return <UserRow message={message as UserMessage} bar={bar} />;
    case "bashExecution":
      return <BashRow message={message as BashExecutionMessage} />;
    case "compactionSummary":
      return <Divider label="Earlier context was compacted" />;
    case "branchSummary":
      return <Divider label="Continued from another branch" />;
    case "custom":
      return (
        <div className="rounded-lg border border-dashed border-border px-3 py-2 text-[13px] whitespace-pre-wrap text-muted-foreground">
          {plainText((message as CustomMessage).content)}
        </div>
      );
    default:
      return <p className="text-[12px] text-muted-foreground">[{message.role} message]</p>;
  }
}

interface Branching {
  agentId: string;
  idle: boolean;
  branches: Map<number, UserBranch>;
}

function RowView({ row, branching }: { row: Row; branching: Branching }) {
  switch (row.kind) {
    case "message": {
      const branch = branching.branches.get(row.index);
      return (
        <MessageRow
          message={row.message}
          bar={branch && <BranchBar agentId={branching.agentId} branch={branch} idle={branching.idle} />}
        />
      );
    }
    case "text":
      return <Markdown text={row.text} streaming={row.streaming} />;
    case "activity":
      return <Activity id={row.key} steps={row.steps} />;
    case "stopped":
      return row.error ? (
        <p className="text-[13px] text-destructive">{row.error}</p>
      ) : (
        <p className="text-[13px] text-muted-foreground">Stopped.</p>
      );
    case "exited":
      return <Exited reason={row.reason} sessionFile={row.sessionFile} />;
    case "notice":
      return <NoticeLine notice={row.notice} />;
  }
}

const toneClass = { info: "text-muted-foreground", warning: "text-warning", error: "text-destructive" } as const;

export function NoticeLine({ notice }: { notice: Notice }) {
  return (
    <p className={`flex items-start gap-2 text-[13px] ${toneClass[notice.tone]}`}>
      {notice.tone !== "info" ? (
        <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
      ) : (
        <IconInfoCircle className="mt-0.5 size-4 shrink-0" />
      )}
      {notice.text}
    </p>
  );
}

/** pi stopped: idle for 10 minutes (exit code 0) or crashed. Either way the session can be reopened. */
function Exited({ reason, sessionFile }: { reason?: string; sessionFile?: string }) {
  const open = useAgents((s) => s.open);
  const clean = !reason || /\(code 0\)/.test(reason);
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5 text-[13px]">
      <span className={clean ? "flex-1 text-muted-foreground" : "flex-1 text-destructive"}>
        {clean ? "This session was closed after a while without activity." : reason}
      </span>
      {sessionFile && (
        <Button variant="outline" size="sm" onClick={() => void open(sessionFile)}>
          <IconRefresh />
          Reopen
        </Button>
      )}
    </div>
  );
}

/** Keeps the session tree current: on opening, and whenever the conversation settles or moves. */
function useBranches(view: AgentView): Map<number, UserBranch> {
  const loadTree = useAgents((s) => s.loadTree);
  const stored = useAgents((s) => s.trees[view.agentId]);
  const { agentId, branchRevision } = view;
  const live = view.status === "idle";
  const revision = `${view.messages.length}:${view.status}:${branchRevision}`;
  // A tree read before the branch last moved would pair messages with the wrong entries.
  const tree = stored?.revision === branchRevision ? stored.tree : undefined;
  useEffect(() => {
    if (!live) return;
    void loadTree(agentId);
  }, [agentId, live, revision, loadTree]);
  // Mid-run the tree lags the messages, so only line them up once pi is idle.
  return useMemo(
    () => (tree && live ? userBranches(tree, view.messages) : new Map<number, UserBranch>()),
    [tree, live, view.messages],
  );
}

export function Transcript({ view }: { view: AgentView }) {
  const rows = useMemo(() => buildRows(view), [view]);
  const branching: Branching = { agentId: view.agentId, idle: view.status === "idle" && !view.compacting, branches: useBranches(view) };
  return (
    <ActivityProvider key={view.agentId}>
      <Virtuoso
        className="flex-1"
        data={rows}
        computeItemKey={(_, row) => row.key}
        initialTopMostItemIndex={{ index: "LAST", align: "end" }}
        alignToBottom
        // Stay pinned to the newest output only while the reader is already at the bottom.
        followOutput={(atBottom) => (atBottom ? "auto" : false)}
        increaseViewportBy={{ top: 800, bottom: 400 }}
        itemContent={(_, row) => (
          <div className="mx-auto w-full max-w-3xl px-6 py-2">
            <RowView row={row} branching={branching} />
          </div>
        )}
        components={{ Header: () => <div className="h-4" />, Footer: () => <div className="h-4" /> }}
      />
    </ActivityProvider>
  );
}
