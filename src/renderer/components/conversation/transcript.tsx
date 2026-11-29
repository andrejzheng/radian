import { IconAlertTriangle, IconInfoCircle, IconRefresh, IconTerminal2 } from "@tabler/icons-react";
import { useMemo } from "react";
import { Virtuoso } from "react-virtuoso";
import type {
  AgentMessage,
  BashExecutionMessage,
  CustomMessage,
  ImageContent,
  TextContent,
  UserMessage,
} from "../../../shared/pi";
import type { AgentView, Notice } from "@/agents/reduce";
import { buildRows, type Row } from "@/agents/rows";
import { Button } from "@/components/ui/button";
import { useAgents } from "@/stores/agents";
import { Activity } from "./activity";
import { Markdown } from "./markdown";

function plainText(content: string | (TextContent | ImageContent)[]): string {
  if (typeof content === "string") return content;
  return content.map((b) => (b.type === "text" ? b.text : "[image]")).join("\n");
}

function UserRow({ message }: { message: UserMessage }) {
  const blocks = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
  const images = blocks.filter((b): b is ImageContent => b.type === "image");
  const text = blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
  return (
    <div className="flex flex-col items-end gap-2 pt-3">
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

function MessageRow({ message }: { message: AgentMessage }) {
  switch (message.role) {
    case "user":
      return <UserRow message={message as UserMessage} />;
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

function RowView({ row }: { row: Row }) {
  switch (row.kind) {
    case "message":
      return <MessageRow message={row.message} />;
    case "text":
      return <Markdown text={row.text} streaming={row.streaming} />;
    case "activity":
      return <Activity steps={row.steps} />;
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

export function Transcript({ view }: { view: AgentView }) {
  const rows = useMemo(() => buildRows(view), [view]);
  return (
    <Virtuoso
      key={view.agentId}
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
          <RowView row={row} />
        </div>
      )}
      components={{ Header: () => <div className="h-4" />, Footer: () => <div className="h-4" /> }}
    />
  );
}
