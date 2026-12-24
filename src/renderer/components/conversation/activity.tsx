import {
  IconAlertCircle, IconBrain, IconChevronRight, IconClock, IconDots, IconFilePencil, IconFilePlus,
  IconFileText, IconFiles, IconFolder, IconLoader2, IconSearch, IconTerminal2, IconTool, IconWorld,
} from "@tabler/icons-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ToolCall } from "../../../shared/pi";
import { fileChange, type FileChange } from "@/agents/file-changes";
import { groupActivity, recentActivity, type Step, type ToolStep } from "@/agents/rows";
import { cn } from "@/utils/cn";
import { ToolDetail } from "./tool-detail";

type Action = { icon: typeof IconTool; past: string; present: string; plural: string };
const actions: Record<string, Action> = {
  bash: { icon: IconTerminal2, past: "Ran", present: "Running", plural: "commands" },
  read: { icon: IconFileText, past: "Read", present: "Reading", plural: "files" },
  edit: { icon: IconFilePencil, past: "Edited", present: "Editing", plural: "files" },
  write: { icon: IconFilePlus, past: "Wrote", present: "Writing", plural: "files" },
  grep: { icon: IconSearch, past: "Searched", present: "Searching", plural: "times" },
  find: { icon: IconSearch, past: "Searched", present: "Searching", plural: "times" },
  ls: { icon: IconFolder, past: "Listed", present: "Listing", plural: "directories" },
  fetch_content: { icon: IconWorld, past: "Fetched", present: "Fetching", plural: "pages" },
};

function actionFor(name: string): Action {
  return Object.hasOwn(actions, name)
    ? actions[name]
    : { icon: IconTool, past: `Used ${name}`, present: `Using ${name}`, plural: "times" };
}

function target(call: ToolCall): string {
  const args = call.arguments ?? {};
  for (const key of ["path", "file_path", "command", "pattern", "query", "url"]) {
    const value = args[key];
    if (typeof value !== "string" || !value) continue;
    if (key === "path" || key === "file_path") return value.split("/").filter(Boolean).at(-1) ?? value;
    if (key === "url") return value.replace(/^https?:\/\//, "").split(/[?#]/, 1)[0];
    return value.split("\n", 1)[0];
  }
  return "";
}

function stepLabel(step: ToolStep) {
  const action = actionFor(step.call.name);
  if (step.state === "pending") return `Pending · ${target(step.call) || step.call.name}`;
  const verb = step.state === "running" ? action.present : action.past;
  return [verb, target(step.call)].filter(Boolean).join(" ");
}

// Own disclosures above Virtuoso: offscreen rows unmount, and new steps can join an open group.
type Expansion = { open: ReadonlySet<string>; toggle: (key: string, parent?: string) => void };
const ActivityContext = createContext<Expansion | null>(null);

export function ActivityProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(new Set<string>());
  function toggle(key: string, parent?: string) {
    setOpen((current) => {
      const next = new Set(current);
      const show = !current.has(key);
      // A single tool has no heading until a second call arrives.
      for (const id of parent ? [key, parent] : [key]) {
        if (show) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  return <ActivityContext.Provider value={{ open, toggle }}>{children}</ActivityContext.Provider>;
}

function Timer({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.max(0, Math.floor((now - start) / 1000));
  return <span className="shrink-0 text-[12px] tabular-nums">{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</span>;
}

function LineCounts({ change }: { change: FileChange }) {
  return (
    <span className="shrink-0 text-[11px] tabular-nums">
      {change.added > 0 && <span className="text-diff-added">+{change.added}</span>}
      {change.added > 0 && change.removed > 0 && " "}
      {change.removed > 0 && <span className="text-diff-removed">−{change.removed}</span>}
    </span>
  );
}

interface HeadingProps {
  icon: typeof IconTool;
  label: string;
  expanded: boolean;
  onClick: () => void;
  active?: boolean;
  startedAt?: number;
  failure?: string;
  children?: ReactNode;
}

function Heading({ icon: Icon, label, expanded, onClick, active, startedAt, failure, children }: HeadingProps) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onClick}
      className="-mx-1 flex min-h-[34px] w-[calc(100%+0.5rem)] items-center gap-2 rounded-md px-1 py-1 text-left hover:bg-muted/60 hover:text-foreground focus-visible:outline-ring"
    >
      {active ? (
        <IconLoader2 aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
      ) : (
        <Icon aria-hidden="true" className="size-4 shrink-0" stroke={1.65} />
      )}
      <span className={cn("min-w-0 truncate", active && "activity-live")} title={label}>{label}</span>
      {children}
      {active && startedAt !== undefined && <Timer start={startedAt} />}
      {failure && (
        <span className="flex shrink-0 items-center gap-1 text-[12px] text-destructive">
          <IconAlertCircle aria-hidden="true" className="size-3.5" />{failure}
        </span>
      )}
      <IconChevronRight
        aria-hidden="true"
        stroke={1.65}
        className={cn("-ml-1 size-3.5 shrink-0 motion-safe:transition-transform", expanded && "rotate-90")}
      />
    </button>
  );
}

function Earlier({ id, count, noun }: { id: string; count: number; noun: string }) {
  const { open, toggle } = useContext(ActivityContext)!;
  const expanded = open.has(id);
  return (
    <div className="text-[12.5px]">
      <Heading
        icon={IconDots}
        label={expanded ? "Hide earlier steps" : `Show ${count} earlier ${count === 1 ? "step" : noun}`}
        expanded={expanded}
        onClick={() => toggle(id)}
      />
    </div>
  );
}

function ToolRow({ id, step, parent }: { id: string; step: ToolStep; parent?: string }) {
  const { open, toggle } = useContext(ActivityContext)!;
  const expanded = open.has(id);
  const failed = step.state === "error";
  const change = fileChange(step.call, step.result, failed);
  const fullOutput = `${id}:output`;
  return (
    <div>
      <Heading
        icon={step.state === "pending" ? IconClock : actionFor(step.call.name).icon}
        label={stepLabel(step)}
        expanded={expanded}
        onClick={() => toggle(id, parent)}
        active={step.state === "running"}
        startedAt={step.startedAt}
        failure={failed ? "Failed" : undefined}
      >
        {change && !failed && <LineCounts change={change} />}
      </Heading>
      {expanded && (
        <div className="mt-1 mb-2.5">
          <ToolDetail step={step} change={change} onShowMore={open.has(fullOutput) ? undefined : () => toggle(fullOutput)} />
        </div>
      )}
    </div>
  );
}

function ToolGroup({ id, tools }: { id: string; tools: ToolStep[] }) {
  const { open, toggle } = useContext(ActivityContext)!;
  const stepKey = (step: ToolStep) => `${id}:tool:${step.call.id}`;
  const first = tools[0];
  if (tools.length === 1) return <ToolRow id={stepKey(first)} step={first} parent={id} />;

  const expanded = open.has(id);
  const current = tools.findLast((s) => s.state === "running") ?? tools.findLast((s) => s.state === "pending");
  const failures = tools.filter((s) => s.state === "error").length;
  const { icon, past, present, plural } = actionFor(first.call.name);
  const summary = `${current ? present : past} ${tools.length} ${plural}`;
  const groupIcon = first.call.name === "read" ? IconFiles : icon;
  const more = `${id}:earlier`;
  const recent = recentActivity(tools, (step) => step.state !== "done" || open.has(stepKey(step)));
  return (
    <div>
      <Heading
        icon={!expanded && current?.state === "pending" ? IconClock : groupIcon}
        label={current && !expanded ? stepLabel(current) : summary}
        expanded={expanded}
        onClick={() => toggle(id)}
        active={!expanded && current?.state === "running"}
        startedAt={current?.startedAt}
        failure={!expanded && failures ? `${failures} failed` : undefined}
      />
      {expanded && (
        <div className="mt-1 mb-2 ml-[7.5px] border-l border-border pl-[18px]">
          {tools.length > recent.length && (
            <Earlier id={more} count={tools.length - recent.length} noun={first.call.name === "bash" ? "commands" : "steps"} />
          )}
          {(open.has(more) ? tools : recent).map((step) => (
            <ToolRow key={stepKey(step)} id={stepKey(step)} step={step} />
          ))}
        </div>
      )}
    </div>
  );
}

export function Activity({ id, steps }: { id: string; steps: Step[] }) {
  const { open, toggle } = useContext(ActivityContext)!;
  const { thoughts, groups } = groupActivity(steps);
  const thinking = thoughts.some((s) => s.streaming);
  const thoughtId = `${id}:thoughts`;
  const more = `${id}:earlier`;
  const groupKey = (tools: ToolStep[]) => `${id}:group:${tools[0].call.id}`;
  const recent = recentActivity(groups, (tools) => open.has(groupKey(tools)) || tools.some((s) => s.state !== "done"));
  return (
    <div className="space-y-1 text-[13.5px] text-muted-foreground">
      {groups.length > recent.length && <Earlier id={more} count={groups.length - recent.length} noun="groups" />}
      {(open.has(more) ? groups : recent).map((tools) => (
        <ToolGroup key={groupKey(tools)} id={groupKey(tools)} tools={tools} />
      ))}
      {thoughts.length > 0 && (
        <div>
          <Heading
            icon={IconBrain}
            label={thinking ? "Thinking" : "Thoughts"}
            active={thinking}
            expanded={open.has(thoughtId)}
            onClick={() => toggle(thoughtId)}
          />
          {open.has(thoughtId) && (
            <div className="my-1 ml-[7.5px] space-y-3 border-l border-border pl-[18px] text-[13px] leading-relaxed wrap-anywhere whitespace-pre-wrap">
              {thoughts.map((step, i) => <p key={i}>{step.text}</p>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
