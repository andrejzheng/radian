import { IconAlertCircle, IconCheck, IconClock, IconLoader2 } from "@tabler/icons-react";
import { Component, lazy, Suspense, type ReactNode } from "react";
import type { FileChange } from "@/agents/file-changes";
import type { ToolStep } from "@/agents/rows";
import { cn } from "@/utils/cn";

const MAX_LINES = 40;
const DiffView = lazy(() => import("./diff-view"));

/** A malformed patch should fall back to text without taking down the conversation. */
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

function duration(ms: number): string {
  if (ms < 100) return `${ms}ms`;
  if (ms < 60_000) return `${Number((ms / 1000).toFixed(1))}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.floor(ms / 1000) % 60}s`;
}

function Output({ text, onShowMore }: { text: string; onShowMore?: () => void }) {
  const lines = onShowMore ? text.split("\n") : [];
  const more = lines.length > MAX_LINES;
  return (
    <>
      <pre className="max-h-[420px] overflow-auto font-mono text-[12.5px] leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/80">
        {more ? lines.slice(0, MAX_LINES).join("\n") : text}
      </pre>
      {more && (
        <button type="button" onClick={onShowMore} className="mt-1 text-left hover:text-foreground">
          Show {lines.length - MAX_LINES} more lines
        </button>
      )}
    </>
  );
}

const statuses = {
  pending: { icon: IconClock, label: "Pending" },
  running: { icon: IconLoader2, label: "Running…" },
  done: { icon: IconCheck, label: "Success" },
  error: { icon: IconAlertCircle, label: "Failed" },
};

interface ToolDetailProps {
  step: ToolStep;
  change?: FileChange;
  /** Omitted once the reader has requested all lines. */
  onShowMore?: () => void;
}

export function ToolDetail({ step, change, onShowMore }: ToolDetailProps) {
  const { call, state, result, durationMs } = step;
  const { icon: Icon, label } = statuses[state];
  const shell = call.name === "bash";
  const failed = state === "error";
  const exitCode = (result?.details as { exitCode?: unknown } | undefined)?.exitCode;
  const command = call.arguments?.command;
  const args = typeof command === "string" ? `$ ${command}` : JSON.stringify(call.arguments ?? {}, null, 2);
  const output = result?.content.map((b) => (b.type === "text" ? b.text : `[${b.mimeType} image]`)).join("\n");
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-muted/60 text-[12px] text-muted-foreground">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <span className="truncate">{shell ? "Shell" : call.name}</span>
        {durationMs !== undefined && <span className="shrink-0 tabular-nums">{duration(durationMs)}</span>}
      </div>
      {change ? (
        <>
          {failed && output && <div className="px-3 pb-2"><Output text={output} onShowMore={onShowMore} /></div>}
          <div className="max-h-[480px] overflow-auto">
            <DiffBoundary fallback={<div className="px-3"><Output text={failed ? args : output || args} onShowMore={onShowMore} /></div>}>
              <Suspense fallback={<p className="px-3">Loading diff…</p>}>
                <DiffView change={change} />
              </Suspense>
            </DiffBoundary>
          </div>
        </>
      ) : (
        <div className="space-y-1 px-3">
          {args !== "{}" && (
            <pre className="max-h-60 overflow-auto font-mono text-[12.5px] leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/80">
              {args}
            </pre>
          )}
          {output ? <Output text={output} onShowMore={onShowMore} /> : (failed || state === "done") && <p>No output</p>}
        </div>
      )}
      <div className={cn("flex items-center justify-end gap-1 px-3 py-2", failed && "text-destructive")}>
        <Icon aria-hidden="true" className={cn("size-3.5", state === "running" && "motion-safe:animate-spin")} />
        {failed && shell && typeof exitCode === "number" && exitCode !== 0 ? `Exit ${exitCode}` : label}
      </div>
    </div>
  );
}
