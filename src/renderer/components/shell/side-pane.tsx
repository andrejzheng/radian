import {
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize2,
  IconLayoutSidebarRight,
  IconPlus,
  IconTerminal2,
  IconX,
} from "@tabler/icons-react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { TerminalView, useTerminalRoom } from "@/components/terminal/terminal-panel";
import { Button } from "@/components/ui/button";
import { useActiveAgent } from "@/stores/agents";
import { MIN_SIDE_WIDTH, useLayout } from "@/stores/layout";
import { terminalScope, useTerminals } from "@/stores/terminals";
import { cn } from "@/utils/cn";
import { SideLauncher } from "./side-launcher";
import { useLeadOwner, WindowLead } from "./window-lead";

/** The sidebar's width, and the room the conversation always keeps beside the pane. */
const SIDEBAR_WIDTH = 256;
const MIN_CONVERSATION_WIDTH = 420;

/** Drags the pane's left edge; the conversation keeps at least MIN_CONVERSATION_WIDTH. */
function ResizeEdge() {
  function start(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const { sideWidth, setSideWidth, sidebar } = useLayout.getState();
    const max = Math.max(MIN_SIDE_WIDTH, window.innerWidth - (sidebar ? SIDEBAR_WIDTH : 0) - MIN_CONVERSATION_WIDTH);
    const move = (e: PointerEvent) => setSideWidth(Math.min(max, Math.max(MIN_SIDE_WIDTH, sideWidth + startX - e.clientX)));
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize side pane"
      onPointerDown={start}
      className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize after:absolute after:inset-y-0 after:left-1 after:w-px hover:after:bg-ring/60"
    />
  );
}

/** The shown session's terminals as the pane's tabs, as in Claude Code's side pane. */
function TerminalTabs({ scope, cwd }: { scope: string; cwd: string }) {
  const list = useTerminals((s) => s.tabs[scope]);
  const active = useTerminals((s) => s.selected[scope]);
  const { addTab, closeTab, select } = useTerminals.getState();
  const room = useTerminalRoom();
  return (
    <div className="flex min-w-0 items-center gap-1 overflow-x-auto" role="tablist">
      {list?.map((tab) => {
        const selected = tab.key === active;
        return (
          <div
            key={tab.key}
            className={cn(
              "group/tab flex h-8 shrink-0 items-center rounded-lg text-[13px]",
              selected ? "bg-secondary text-foreground ring-1 ring-border" : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => select(scope, tab.key)}
              title={tab.exited ? `${tab.title} (exited)` : tab.cwd}
              className="flex h-full items-center gap-1.5 rounded-lg pr-1 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <IconTerminal2 className="size-4 shrink-0" />
              <span className={cn(tab.exited && "line-through decoration-muted-foreground/60")}>{tab.title}</span>
            </button>
            <button
              type="button"
              aria-label={`Close ${tab.title}`}
              onClick={() => closeTab(scope, tab.key)}
              className={cn(
                "mr-1 flex size-5 items-center justify-center rounded text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50",
                selected ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100",
              )}
            >
              <IconX className="size-3" />
            </button>
          </div>
        );
      })}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="New terminal"
        title={room ? "New terminal" : "Close a terminal to open another"}
        disabled={!room}
        onClick={() => addTab(scope, cwd)}
      >
        <IconPlus />
      </Button>
    </div>
  );
}

/**
 * The right-hand pane, after Claude Code's: a strip of tool tabs (terminals, for now) over the
 * selected tool, or the tools it can open while it has none. It stays mounted while closed so shells keep running and keep their output.
 */
export function SidePane({ visible }: { visible: boolean }) {
  const { side, sideExpanded, sideWidth, sidebar, toggleSide, toggleSideExpanded } = useLayout();
  const agent = useActiveAgent();
  const current = agent ? { scope: terminalScope(agent), cwd: agent.cwd } : undefined;
  const shown = visible && side;
  const expanded = shown && sideExpanded;
  const lead = useLeadOwner() === "side" && shown;
  const empty = useTerminals((s) => !current || !s.tabs[current.scope]?.length);
  return (
    <aside
      className={cn(
        "relative flex min-w-0 flex-col bg-panel",
        expanded ? "flex-1" : "shrink-0 border-l border-border",
        !shown && "hidden",
      )}
      // The remembered width, but never so wide that a smaller window squeezes the conversation out.
      style={
        expanded
          ? undefined
          : {
              width: sideWidth,
              maxWidth: `max(${MIN_SIDE_WIDTH}px, calc(100vw - ${(sidebar ? SIDEBAR_WIDTH : 0) + MIN_CONVERSATION_WIDTH}px))`,
            }
      }
    >
      {!expanded && <ResizeEdge />}
      <div
        className={cn(
          "app-drag flex h-12 shrink-0 items-center gap-2 border-b border-border pr-3",
          "pl-2",
        )}
      >
        {lead && <WindowLead />}
        <div className="min-w-0 flex-1">{current && <TerminalTabs scope={current.scope} cwd={current.cwd} />}</div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={sideExpanded ? "Restore side pane" : "Expand side pane"}
          title={sideExpanded ? "Restore" : "Expand"}
          onClick={toggleSideExpanded}
        >
          {sideExpanded ? <IconArrowsDiagonalMinimize2 /> : <IconArrowsDiagonal />}
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Close side pane" title="Close side pane" onClick={toggleSide}>
          <IconLayoutSidebarRight />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <TerminalView current={current} shown={shown} />
        {empty && <SideLauncher current={current} shown={shown} />}
      </div>
    </aside>
  );
}
