import { IconTerminal2, type Icon } from "@tabler/icons-react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { useTerminalRoom } from "@/components/terminal/terminal-panel";
import { useTerminals } from "@/stores/terminals";

/** The shown session: its terminal scope and folder. Undefined on the New screen. */
type Current = { scope: string; cwd: string } | undefined;

interface SideTool {
  id: string;
  label: string;
  icon: Icon;
  shortcut: string;
  open(current: NonNullable<Current>): void;
}

/** What the side pane can open, in the order the launcher lists them. */
const SIDE_TOOLS: SideTool[] = [
  {
    id: "terminal",
    label: "Terminal",
    icon: IconTerminal2,
    shortcut: "⌘J",
    open: (current) => useTerminals.getState().addTab(current.scope, current.cwd),
  },
];

/** Why a tool cannot open now, or undefined when it can. */
function useBlocked(current: Current): Record<string, string | undefined> {
  const room = useTerminalRoom();
  return {
    terminal: !current ? "Open or start a session to use a terminal in its folder" : !room ? "Close a terminal to open another" : undefined,
  };
}

/** The pane's empty state, as in Claude Code: the tools it can open, with their shortcuts. */
export function SideLauncher({ current, shown }: { current: Current; shown: boolean }) {
  const blocked = useBlocked(current);
  const list = useRef<HTMLDivElement>(null);

  // Focus the first tool when the launcher appears, so the keyboard can pick one right away.
  useEffect(() => {
    if (shown) list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [shown]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (!buttons.length) return;
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  }

  return (
    <div className="absolute inset-0 flex items-center justify-center overflow-y-auto px-6">
      <div ref={list} role="menu" aria-label="Open in side pane" onKeyDown={onKeyDown} className="flex w-full max-w-[22rem] flex-col gap-0.5">
        {SIDE_TOOLS.map((tool) => {
          const reason = blocked[tool.id];
          return (
            <button
              key={tool.id}
              type="button"
              role="menuitem"
              disabled={!!reason}
              title={reason}
              onClick={() => current && tool.open(current)}
              className="flex h-9 items-center gap-2.5 rounded-lg px-3 text-[14px] text-foreground outline-none hover:bg-secondary focus-visible:bg-secondary disabled:pointer-events-auto disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
            >
              <tool.icon className="size-[18px] shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-left">{tool.label}</span>
              <kbd className="shrink-0 font-sans text-[12px] text-muted-foreground">{tool.shortcut}</kbd>
            </button>
          );
        })}
      </div>
    </div>
  );
}
