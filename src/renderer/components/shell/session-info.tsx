import { IconCheck, IconChevronDown, IconChevronRight, IconClock, IconFolder, IconGitBranch, IconListDetails, IconLoader2, IconTerminal2 } from "@tabler/icons-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { WORKTREE_DIR, type AutoCompactSetting, type SessionStats } from "../../../shared/contracts";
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/utils/cn";
import { displayPath, isScratch, projectLabel, useSessions } from "@/stores/sessions";
import { useSettings } from "@/stores/settings";
import { useActiveAgent, useAgents } from "@/stores/agents";
import { Command } from "@/components/shell/pi-status";
import { usePi } from "@/stores/pi";
import { useLayout } from "@/stores/layout";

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

const UPDATED_NOTICE_MS = 8_000;

/** Under the pi row: a newer release, the update in progress, or how it went. */
function PiUpdateStatus() {
  const { newer, update } = usePi();
  const [details, setDetails] = useState(false);
  useEffect(() => {
    if (update.phase !== "updated") return;
    const timer = setTimeout(() => usePi.setState({ update: { phase: "idle" } }), UPDATED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [update]);
  switch (update.phase) {
    case "updating":
      return <p className="pb-1 text-[12px] text-muted-foreground">Updating to pi {newer}…</p>;
    case "updated":
      return (
        <p className="pb-1 flex items-start gap-1 text-[12px] text-muted-foreground">
          <IconCheck className="mt-0.5 size-3.5 shrink-0" />
          Updated. Open sessions switch to it between turns.
        </p>
      );
    case "failed":
      return (
        <div className="pb-1 flex flex-col gap-1.5 text-[12px]">
          <button
            type="button"
            aria-expanded={details}
            onClick={() => setDetails(!details)}
            className="flex items-center gap-0.5 self-start rounded text-destructive outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            Update failed
            <IconChevronRight className={cn("size-3.5 transition-transform", details && "rotate-90")} />
          </button>
          {details && (
            <>
              <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">
                {update.message}
              </pre>
              <p className="text-muted-foreground">Or run it in a terminal:</p>
              <Command text="pi update --self" />
            </>
          )}
        </div>
      );
    case "idle":
      return newer ? <p className="pb-1 text-[12px] text-muted-foreground">pi {newer} is available</p> : null;
  }
}

/** Beside the pi row while there is something to update to. */
function PiUpdateButton() {
  const { newer, update, runUpdate } = usePi();
  // npm replaces pi in place, under a turn that may still load parts of it.
  const running = useAgents((s) => Object.values(s.agents).some((agent) => agent.status === "running"));
  if (!newer || update.phase === "updated") return null;
  const updating = update.phase === "updating";
  return (
    <Button
      variant="outline"
      size="xs"
      className="self-start"
      disabled={updating || running}
      title={running && !updating ? "Available when pi finishes" : `Update pi to ${newer} (pi update --self)`}
      onClick={() => void runUpdate()}
    >
      {updating && <IconLoader2 className="animate-spin" />}
      {updating ? "Updating…" : update.phase === "failed" ? "Retry" : "Update"}
    </Button>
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
      <div className="relative h-1.5 rounded-full bg-foreground/10">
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

type InfoMode = "dock" | "card";

/** A section that folds to one line with a summary on the right, like Claude Code's Context row. */
function Fold({ mode, name, title, summary, children }: {
  mode: InfoMode;
  name: string;
  title: string;
  summary?: ReactNode;
  children: ReactNode;
}) {
  const key = `${mode}:${name}`;
  const open = useLayout((s) => !!s.folds[key]);
  const setFold = useLayout((s) => s.setFold);
  return (
    <section className="border-b border-border px-2 py-1.5 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setFold(key, !open)}
        className="flex h-8 w-full items-center gap-1 rounded-md px-2 text-left outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="font-medium">{title}</span>
        <IconChevronRight className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-90")} />
        {/* Open, the section itself shows the figures. */}
        {!open && <span className="ml-auto flex items-center gap-2 text-[12px] text-muted-foreground tabular-nums">{summary}</span>}
      </button>
      {open && <div className="px-2 pt-1.5 pb-2.5">{children}</div>}
    </section>
  );
}

function ContextSummary({ stats }: { stats?: SessionStats }) {
  const context = stats?.context;
  if (!context || context.tokens === null) return null;
  const level = contextLevel(context.tokens, context.window, context.autoCompactAt);
  const percent = Math.min(100, context.percent ?? 0);
  return (
    <>
      {percent.toFixed(0)}%
      <span className="relative h-1 w-8 overflow-hidden rounded-full bg-foreground/10">
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full",
            level.level === "low" ? "bg-destructive" : level.level !== "ok" ? "bg-warning" : "bg-primary",
          )}
          style={{ width: `${percent}%` }}
        />
      </span>
    </>
  );
}

function SessionPanels({ view, mode }: { view: AgentView; mode: InfoMode }) {
  const stats = useStats(view);
  return (
    <>
      <Fold mode={mode} name="context" title="Context" summary={<ContextSummary stats={stats} />}>
        <ContextMeter view={view} stats={stats} />
        <AutoCompactControl />
      </Fold>
      {stats && (
        <Fold mode={mode} name="usage" title="Usage" summary={cost(stats.cost)}>
          <div className="flex flex-col gap-1.5">
            <Figure label="Cost" value={cost(stats.cost)} />
            <Figure label="Input" value={tokens(stats.tokens.input)} />
            <Figure label="Output" value={tokens(stats.tokens.output)} />
            <Figure label="Cache" value={`${tokens(stats.tokens.cacheRead)} read · ${tokens(stats.tokens.cacheWrite)} write`} />
            <Figure label="Messages" value={`${stats.userMessages} sent · ${stats.toolCalls} tool calls`} />
          </div>
          <p className="mt-2.5 text-[11.5px] text-muted-foreground">Whole session, including summaries.</p>
        </Fold>
      )}
    </>
  );
}

function SessionInfoContent({ mode }: { mode: InfoMode }) {
  const view = useActiveAgent();
  return (
    <>
      <Environment />
      {view && view.status !== "exited" ? (
        <SessionPanels key={view.agentId} view={view} mode={mode} />
      ) : (
        <Section title="Context">
          <p className="text-muted-foreground">Token usage and cost appear when a session is open.</p>
        </Section>
      )}
    </>
  );
}

/** Where the shown session works: its folder, and the repository and branch when it is a worktree. */
export function useSessionPlace() {
  const view = useActiveAgent();
  const opening = useAgents((s) => s.opening);
  const { home, scratchRoot } = useSessions();
  const file = view?.sessionFile ?? opening;
  const summary = useSessions((s) => s.sessions.find((x) => x.file === file));
  const cwd = view?.cwd ?? summary?.cwd;
  const created = useAgents((s) => (view ? s.worktrees[view.agentId] : undefined));
  // A new session has no summary until pi writes its file; the worktree Radian just made stands in.
  const worktree =
    summary?.worktree ??
    (created && cwd ? { repoRoot: cwd.slice(0, cwd.indexOf(`/${WORKTREE_DIR}/`)), branch: created.branch } : undefined);
  return {
    view,
    summary,
    cwd,
    worktree,
    created,
    home,
    scratch: !!cwd && isScratch(cwd, scratchRoot),
    folder: cwd ? (isScratch(cwd, scratchRoot) ? "No folder" : displayPath(cwd, home)) : undefined,
  };
}

function Row({ icon, children, aside, title }: { icon: ReactNode; children: ReactNode; aside?: ReactNode; title?: string }) {
  return (
    <div className="flex items-center gap-2.5 py-1" title={title}>
      <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
      <div className="min-w-0 flex-1">{children}</div>
      {aside}
    </div>
  );
}

function Environment() {
  const { cwd, worktree, created, home, scratch } = useSessionPlace();
  return (
    <Section title="Environment">
      <Row icon={<IconTerminal2 />} aside={<PiUpdateButton />}>
        <PiRow />
      </Row>
      {/* Below the row, under its text, so pi's explanation gets the full width. */}
      <div className="pl-[26px] empty:hidden">
        <PiUpdateStatus />
      </div>
      {cwd && (
        <Row icon={<IconFolder />} title={cwd}>
          {scratch ? (
            <div className="text-muted-foreground">No folder</div>
          ) : (
            <div className="truncate">
              {projectLabel(worktree?.repoRoot ?? cwd, home)}
              <span className="text-muted-foreground"> · {displayPath(worktree?.repoRoot ?? cwd, home)}</span>
            </div>
          )}
        </Row>
      )}
      {worktree && (
        <Row
          icon={<IconGitBranch className={created?.fallbackReason ? "text-warning" : undefined} />}
          title={[cwd, created && `Branched from ${created.base}`, created?.fallbackReason].filter(Boolean).join("\n")}
          aside={<span className="text-[12px] text-muted-foreground">Worktree</span>}
        >
          <div className="truncate">{worktree.branch ?? "detached"}</div>
        </Row>
      )}
    </Section>
  );
}

/**
 * The header's session-info toggle, as in Claude Code: it docks the details beside the conversation
 * (SessionInfoDock), or, while the side pane takes that room, shows them in a card over the conversation.
 */
export function SessionInfoButton() {
  const { info, side, toggleInfo, setInfo } = useLayout();
  const props = {
    "aria-label": "Session info",
    "aria-pressed": info,
    title: "Session info",
    className: cn(info && "bg-secondary text-foreground"),
  };
  if (!side)
    return (
      <Button variant="ghost" size="icon-sm" {...props} onClick={toggleInfo}>
        <IconListDetails />
      </Button>
    );
  return (
    <Popover open={info} onOpenChange={setInfo}>
      <PopoverTrigger render={<Button variant="ghost" size="icon-sm" {...props} />}>
        <IconListDetails />
      </PopoverTrigger>
      <PopoverContent align="end" className="flex max-h-[min(640px,calc(100vh-72px))] w-[380px] flex-col overflow-y-auto text-[13px]">
        <SessionInfoContent mode="card" />
      </PopoverContent>
    </Popover>
  );
}

/** The docked session details: under the header, beside the transcript, while the side pane is closed. */
export function SessionInfoDock() {
  const sidebar = useLayout((s) => s.sidebar);
  return (
    <aside
      aria-label="Session info"
      className="flex w-[320px] min-w-[240px] shrink-0 flex-col overflow-y-auto border-l border-border text-[13px]"
      // The conversation keeps at least 420px, as it does beside the side pane.
      style={{ maxWidth: `calc(100vw - ${(sidebar ? 256 : 0) + 420}px)` }}
    >
      <SessionInfoContent mode="dock" />
    </aside>
  );
}
