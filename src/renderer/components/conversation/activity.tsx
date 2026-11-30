import { IconAlertCircle, IconChevronRight, IconLoader2 } from "@tabler/icons-react";
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { ToolCall, ToolResult } from "../../../shared/pi";
import { fileChange, type FileChange } from "@/agents/file-changes";
import type { Step } from "@/agents/rows";
import { cn } from "@/utils/cn";

const MAX_LINES = 40;
const DiffView = lazy(() => import("./diff-view"));

/** Shows `fallback` if the diff cannot be rendered (an unusual patch), instead of blanking the window. */
class DiffBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn("[diff] could not render a file change:", error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function changeOf(step: Step): FileChange | undefined {
  return step.kind === "tool" ? fileChange(step.call, step.result, step.state === "error") : undefined;
}

/** "+3 −1", green and red like the diff itself. */
function LineCounts({ change }: { change: FileChange }) {
  return (
    <span className="shrink-0 text-[11px] tabular-nums">
      {change.added > 0 && <span className="text-diff-added">+{change.added}</span>}
      {change.added > 0 && change.removed > 0 && " "}
      {change.removed > 0 && <span className="text-diff-removed">−{change.removed}</span>}
    </span>
  );
}


type Verb = { past: string; present: string; noun: [string, string] };

const verbs: Record<string, Verb> = {
  bash: { past: "Ran", present: "Running", noun: ["command", "commands"] },
  read: { past: "Read", present: "Reading", noun: ["file", "files"] },
  edit: { past: "Edited", present: "Editing", noun: ["file", "files"] },
  write: { past: "Wrote", present: "Writing", noun: ["file", "files"] },
  grep: { past: "Searched", present: "Searching", noun: ["time", "times"] },
  find: { past: "Searched", present: "Searching", noun: ["time", "times"] },
  ls: { past: "Listed", present: "Listing", noun: ["directory", "directories"] },
};

function verbFor(name: string): Verb {
  return verbs[name] ?? { past: "Used", present: "Using", noun: [name, name] };
}

function basename(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

/** The argument most tools lead with, shortened to one line. */
function target(call: ToolCall): string {
  const args = call.arguments ?? {};
  for (const key of ["path", "file_path"]) {
    const value = args[key];
    if (typeof value === "string" && value) return basename(value);
  }
  for (const key of ["command", "pattern", "query", "url"]) {
    const value = args[key];
    if (typeof value === "string" && value) return value.split("\n")[0];
  }
  return "";
}

function stepLabel(step: Step, live: boolean): string {
  if (step.kind === "thinking") return live ? "Thinking" : "Thought";
  const verb = verbFor(step.call.name);
  const object = target(step.call);
  const action = verbs[step.call.name] ? (live ? verb.present : verb.past) : `${live ? "Using" : "Used"} ${step.call.name}`;
  return object ? `${action} ${object}` : action;
}

/** "Ran 2 commands, read 3 files" — or the step itself when there is only one. */
function summarize(steps: Step[]): string {
  const tools = steps.filter((s): s is Extract<Step, { kind: "tool" }> => s.kind === "tool");
  if (tools.length === 0) return "Thought";
  if (tools.length === 1) return stepLabel(tools[0], false);
  const counts = new Map<string, number>();
  for (const step of tools) {
    const verb = verbFor(step.call.name);
    const key = verbs[step.call.name] ? `${verb.past}|${verb.noun[0]}|${verb.noun[1]}` : `Used|${step.call.name}|${step.call.name}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts].map(([key, n]) => {
    const [past, one, many] = key.split("|");
    return past === "Used" ? `used ${one}${n > 1 ? ` ${n} times` : ""}` : `${past.toLowerCase()} ${n} ${n === 1 ? one : many}`;
  });
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function resultText(result: ToolResult | undefined): string {
  if (!result) return "";
  return result.content.map((b) => (b.type === "text" ? b.text : `[${b.mimeType} image]`)).join("\n");
}

function Output({ text, error }: { text: string; error?: boolean }) {
  const [all, setAll] = useState(false);
  const lines = text.split("\n");
  return (
    <>
      <pre
        className={cn(
          "max-h-[420px] overflow-auto px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap",
          error ? "text-destructive" : "text-foreground/85",
        )}
      >
        {(all ? lines : lines.slice(0, MAX_LINES)).join("\n")}
      </pre>
      {lines.length > MAX_LINES && !all && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="w-full border-t border-border px-3 py-1.5 text-left text-[12px] text-muted-foreground hover:text-foreground"
        >
          Show {lines.length - MAX_LINES} more lines
        </button>
      )}
    </>
  );
}

function StepDetail({ step }: { step: Step }) {
  if (step.kind === "thinking")
    return <div className="px-3 py-2 text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground">{step.text}</div>;
  const change = changeOf(step);
  if (change) {
    const failure = step.state === "error" ? resultText(step.result) : "";
    return (
      <>
        {failure && <Output text={failure} error />}
        <div className="max-h-[480px] overflow-auto">
          <DiffBoundary fallback={<Output text={resultText(step.result) || JSON.stringify(step.call.arguments ?? {}, null, 2)} />}>
            <Suspense fallback={<p className="px-3 py-2 text-[12px] text-muted-foreground">Loading diff…</p>}>
              <DiffView change={change} />
            </Suspense>
          </DiffBoundary>
        </div>
      </>
    );
  }
  const command = step.call.arguments?.command;
  const args = typeof command === "string" ? `$ ${command}` : JSON.stringify(step.call.arguments ?? {}, null, 2);
  const text = resultText(step.result);
  return (
    <>
      {args !== "{}" && (
        <pre className="max-h-60 overflow-auto border-b border-border bg-muted/40 px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {args}
        </pre>
      )}
      {text ? (
        <Output text={text} error={step.state === "error"} />
      ) : (
        <p className="px-3 py-2 text-[12px] text-muted-foreground">
          {step.state === "running" || step.state === "pending" ? "Running…" : "No output"}
        </p>
      )}
    </>
  );
}

function StepRow({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  const live = step.kind === "tool" ? step.state === "running" || step.state === "pending" : !!step.streaming;
  const failed = step.kind === "tool" && step.state === "error";
  const change = changeOf(step);
  if (step.kind === "thinking" && !step.text.trim()) return null;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted/60"
      >
        <span className={cn("min-w-0 flex-1 truncate", failed ? "text-destructive" : "text-foreground/80")}>
          {stepLabel(step, live)}
        </span>
        {change && !failed && <LineCounts change={change} />}
        {step.kind === "tool" && step.durationMs !== undefined && !live && (
          <span className="text-[11px] text-muted-foreground tabular-nums">{elapsed(step.durationMs)}</span>
        )}
        {live && <IconLoader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
        {failed && <IconAlertCircle className="size-3.5 shrink-0 text-destructive" />}
        <IconChevronRight
          className={cn("size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")}
        />
      </button>
      {open && (
        <div className="my-1 ml-2 overflow-hidden rounded-lg border border-border bg-panel">
          <StepDetail step={step} />
        </div>
      )}
    </div>
  );
}

/**
 * Consecutive tool calls and thinking fold into one line, the way Claude Code shows agent work:
 * a summary when done, the current step with a timer while running.
 */
export function Activity({ steps }: { steps: Step[] }) {
  const [open, setOpen] = useState(false);
  const current = steps.findLast((s) =>
    s.kind === "tool" ? s.state === "running" || s.state === "pending" : !!s.streaming,
  );
  const startedAt = current?.kind === "tool" ? current.startedAt : undefined;
  const now = useNow(!!current);
  const failures = steps.filter((s) => s.kind === "tool" && s.state === "error").length;
  const title = current ? stepLabel(current, true) : summarize(steps);
  return (
    <div className="text-[13.5px]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="group flex max-w-full items-center gap-1.5 text-left text-muted-foreground hover:text-foreground"
      >
        {current && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
        <span className="truncate">{title}</span>
        {current && startedAt !== undefined && (
          <span className="shrink-0 tabular-nums">{elapsed(now - startedAt)}</span>
        )}
        {failures > 0 && <span className="shrink-0 text-destructive">· {failures} failed</span>}
        <IconChevronRight
          className={cn("size-3.5 shrink-0 motion-safe:transition-transform", open && "rotate-90")}
        />
      </button>
      {open && (
        <div className="mt-1.5 flex flex-col rounded-lg border border-border px-1 py-1">
          {steps.map((step, i) => (
            <StepRow key={step.kind === "tool" ? step.call.id || i : `t${i}`} step={step} />
          ))}
        </div>
      )}
    </div>
  );
}
