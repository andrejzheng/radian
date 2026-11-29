import { IconLoader2, IconTerminal2 } from "@tabler/icons-react";
import { useEffect, useState, type ReactNode } from "react";
import type { SessionStats } from "../../../shared/contracts";
import { tokens, type AgentView } from "@/agents/reduce";
import { Button } from "@/components/ui/button";
import { useActiveAgent, useAgents } from "@/stores/agents";
import { useLogin } from "@/stores/login";
import { usePi } from "@/stores/pi";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-border px-4 py-4 last:border-b-0">
      <h2 className="mb-2.5 text-[12px] font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

function PiRow() {
  const pi = usePi();
  if (pi.phase !== "done") return <span className="text-muted-foreground">—</span>;
  const s = pi.status;
  if (s.state === "missing") return <span className="text-warning">Not found</span>;
  return (
    <div className="min-w-0">
      <div>{"version" in s ? `pi ${s.version}` : "pi (unknown version)"}</div>
      <div className="truncate font-mono text-[11px] text-muted-foreground" title={s.path}>
        {s.path}
      </div>
    </div>
  );
}

function cost(value: number): string {
  if (value === 0) return "$0";
  if (value < 0.01) return "<$0.01";
  return `$${value.toFixed(2)}`;
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

/** Keeps the figures current: on opening a session, after each run, and after compaction. */
function useStats(view: AgentView): SessionStats | undefined {
  const loadStats = useAgents((s) => s.loadStats);
  const stats = useAgents((s) => s.stats[view.agentId]);
  const { agentId } = view;
  const live = view.status !== "exited" && view.status !== "starting";
  // A new message or a settled run changes the totals; streaming deltas do not.
  // The model sets the context window.
  const revision = `${view.messages.length}:${view.status}:${view.compacting}:${view.model?.provider}/${view.model?.id}`;
  useEffect(() => {
    if (!live) return;
    const timer = setTimeout(() => void loadStats(agentId), 300);
    return () => clearTimeout(timer);
  }, [agentId, live, revision, loadStats]);
  return stats;
}

function ContextMeter({ view, stats }: { view: AgentView; stats?: SessionStats }) {
  const compact = useAgents((s) => s.compact);
  const [compacting, setCompacting] = useState(false);
  const context = stats?.context;
  const busy = compacting || !!view.compacting;
  const percent = context?.percent ?? undefined;
  return (
    <div className="flex flex-col gap-2.5">
      {context ? (
        <>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full rounded-full ${percent !== undefined && percent >= 80 ? "bg-warning" : "bg-primary"}`}
              style={{ width: `${Math.min(100, percent ?? 0)}%` }}
            />
          </div>
          <Figure
            label={context.tokens === null ? "Recounted after the next reply" : `${(percent ?? 0).toFixed(0)}% used`}
            value={`${context.tokens === null ? "—" : tokens(context.tokens)} / ${tokens(context.window)}`}
          />
        </>
      ) : (
        <p className="text-muted-foreground">{stats ? "No model selected." : "Loading…"}</p>
      )}
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        disabled={busy || view.status !== "idle"}
        title={view.status === "running" ? "Available when pi finishes" : "Summarize earlier messages to free context (same as /compact)"}
        onClick={async () => {
          setCompacting(true);
          await compact(view.agentId);
          setCompacting(false);
        }}
      >
        {busy && <IconLoader2 className="animate-spin" />}
        {busy ? "Compacting…" : "Compact"}
      </Button>
    </div>
  );
}

function SessionPanels({ view }: { view: AgentView }) {
  const stats = useStats(view);
  return (
    <>
      <Section title="Context">
        <ContextMeter view={view} stats={stats} />
      </Section>
      {stats && (
        <Section title="Usage">
          <div className="flex flex-col gap-1.5">
            <Figure label="Cost" value={cost(stats.cost)} />
            <Figure label="Input" value={tokens(stats.tokens.input)} />
            <Figure label="Output" value={tokens(stats.tokens.output)} />
            <Figure label="Cache" value={`${tokens(stats.tokens.cacheRead)} read · ${tokens(stats.tokens.cacheWrite)} write`} />
            <Figure label="Messages" value={`${stats.userMessages} sent · ${stats.toolCalls} tool calls`} />
          </div>
          <p className="mt-2.5 text-[11.5px] text-muted-foreground">Whole session, including summaries.</p>
        </Section>
      )}
    </>
  );
}

export function Inspector() {
  const view = useActiveAgent();
  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-border bg-panel text-[13px]">
      <div className="app-drag h-12 shrink-0 border-b border-border" />
      <Section title="Environment">
        <div className="flex items-start gap-2.5">
          <IconTerminal2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <PiRow />
        </div>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => useLogin.getState().setOpen(true)}>
          Sign in…
        </Button>
      </Section>
      {view && view.status !== "exited" ? (
        <SessionPanels key={view.agentId} view={view} />
      ) : (
        <Section title="Context">
          <p className="text-muted-foreground">Token usage and cost appear when a session is open.</p>
        </Section>
      )}
    </aside>
  );
}
