import { IconChevronDown, IconClock, IconLoader2, IconTerminal2 } from "@tabler/icons-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AutoCompactSetting, SessionStats } from "../../../shared/contracts";
import { autoCompactLabel, contextLevel, parseAutoCompactInput, sameAutoCompact } from "@/agents/context-level";
import { tokens, type AgentView } from "@/agents/reduce";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/utils/cn";
import { useSettings } from "@/stores/settings";
import { useActiveAgent, useAgents } from "@/stores/agents";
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
  const autoCompact = useSettings((s) => s.autoCompact);
  // The auto-compact setting moves the threshold.
  const revision = `${view.messages.length}:${view.status}:${view.compacting}:${view.model?.provider}/${view.model?.id}:${JSON.stringify(autoCompact)}`;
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
  if (!context) return <p className="text-muted-foreground">{stats ? "No model selected." : "Loading…"}</p>;

  const { tokens: used, window, percent, autoCompactAt, autoCompactPending } = context;
  const level = contextLevel(used, window, autoCompactAt);
  const near = level.level !== "ok";
  return (
    <div className="flex flex-col gap-2.5">
      <div className="relative h-1.5 rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", level.level === "low" ? "bg-destructive" : near ? "bg-warning" : "bg-primary")}
          style={{ width: `${Math.min(100, percent ?? 0)}%` }}
        />
        {autoCompactAt !== undefined && autoCompactAt < window && (
          <div
            className="absolute -top-0.5 h-2.5 w-px bg-muted-foreground/60"
            style={{ left: `${(autoCompactAt / window) * 100}%` }}
            title={`pi compacts automatically at ${tokens(autoCompactAt)}`}
          />
        )}
      </div>
      <Figure
        label={used === null ? "Recounted after the next reply" : `${(percent ?? 0).toFixed(0)}% used`}
        value={`${used === null ? "—" : tokens(used)} / ${tokens(window)}`}
      />
      {/* Like Claude Code: the reminder and the button appear only near the threshold; /compact always works. */}
      {near || busy ? (
        <div className="flex items-center justify-between gap-3">
          {near ? (
            <span className={cn("text-[12px]", level.level === "low" ? "text-destructive" : "text-warning")}>
              {level.level === "low" ? `Context low · ${level.percentLeft}% left` : `${level.percentLeft}% until auto-compact`}
            </span>
          ) : (
            <span />
          )}
          <Button
            variant="outline"
            size="sm"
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
      ) : (
        <p className="text-[12px] text-muted-foreground">
          {autoCompactAt === undefined ? "Automatic compaction is off in pi." : `Auto-compacts at ${tokens(autoCompactAt)}.`}{" "}
          Run /compact anytime.
        </p>
      )}
      {/* pi reads settings only at start; the figures above stay true to the pi running now. */}
      {autoCompactPending && (
        <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <IconClock className="size-3.5 shrink-0" />
          {view.status === "running"
            ? "New auto-compact setting applies when pi finishes this run."
            : "Applying the new auto-compact setting…"}
        </p>
      )}
    </div>
  );
}

const WINDOW_PRESETS = [200_000, 400_000];
const PERCENT_PRESETS = [50, 70];
/** Claude Code's auto mode compacts 1M-window models near 400k (server-tuned, Dec 2026). */
const CLAUDE_CODE_WINDOW = 400_000;

/** Chooses when pi compacts automatically, for every session (like Claude Code's /autocompact). */
function AutoCompactControl() {
  const { autoCompact, load, setAutoCompact } = useSettings();
  const [custom, setCustom] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  // Leaves focus in the custom field instead of returning it to the menu button.
  const customRequested = useRef(false);
  useEffect(() => {
    if (!autoCompact) void load();
  }, [autoCompact, load]);
  if (!autoCompact) return null;

  async function choose(setting: AutoCompactSetting) {
    setError(undefined);
    if (sameAutoCompact(setting, autoCompact!)) return;
    setSaving(true);
    const failure = await setAutoCompact(setting);
    setSaving(false);
    setError(failure);
    if (!failure) setCustom(undefined);
  }

  const options: AutoCompactSetting[] = [
    { kind: "auto" },
    ...WINDOW_PRESETS.map((tokens) => ({ kind: "window" as const, tokens })),
    ...PERCENT_PRESETS.map((percent) => ({ kind: "percent" as const, percent })),
  ];
  const current = JSON.stringify(autoCompact);
  const known = options.some((option) => JSON.stringify(option) === current);
  if (!known) options.push(autoCompact);
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">Auto-compact</span>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="sm" className="-mr-2 gap-1 font-normal" disabled={saving} />}
          >
            {saving && <IconLoader2 className="animate-spin" />}
            {autoCompactLabel(autoCompact)}
            <IconChevronDown className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-64"
            finalFocus={() => {
              const returnFocus = !customRequested.current;
              customRequested.current = false;
              return returnFocus;
            }}
          >
            <DropdownMenuRadioGroup
              value={current}
              onValueChange={(value: string) => void choose(JSON.parse(value) as AutoCompactSetting)}
            >
              {options.map((option) => (
                <DropdownMenuRadioItem key={JSON.stringify(option)} value={JSON.stringify(option)} closeOnClick>
                  <span className="whitespace-nowrap">{autoCompactLabel(option)}</span>
                  {option.kind === "window" && option.tokens === CLAUDE_CODE_WINDOW && (
                    <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground">
                      Claude Code default
                    </span>
                  )}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                customRequested.current = true;
                setCustom("");
              }}
            >
              Custom…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {custom !== undefined && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const setting = parseAutoCompactInput(custom);
            if (!setting) setError("Enter a window like 300k or a share like 60%.");
            else void choose(setting);
          }}
        >
          <input
            autoFocus
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setCustom(undefined);
                setError(undefined);
              }
            }}
            placeholder="300k or 60%"
            className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-[12.5px] outline-none focus-visible:border-ring"
          />
          <Button type="submit" size="sm" variant="outline" disabled={saving}>
            Set
          </Button>
        </form>
      )}
      {error ? (
        <p className="text-[11.5px] text-destructive">{error}</p>
      ) : (
        <p className="text-[11.5px] text-muted-foreground">
          {autoCompact.kind === "auto"
            ? "pi compacts when the window is nearly full."
            : "Applies to every model; written to pi's settings, so the pi terminal app follows it too."}
        </p>
      )}
    </div>
  );
}

function SessionPanels({ view }: { view: AgentView }) {
  const stats = useStats(view);
  return (
    <>
      <Section title="Context">
        <ContextMeter view={view} stats={stats} />
        <AutoCompactControl />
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
