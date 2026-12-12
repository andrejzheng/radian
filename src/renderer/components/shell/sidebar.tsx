import { IconPlus, IconPuzzle, IconSearch } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useAgents } from "@/stores/agents";
import { useExtensions } from "@/stores/extensions";
import { useLayout } from "@/stores/layout";
import { cn } from "@/utils/cn";
import { SessionList } from "./session-list";
import { WindowLead } from "./window-lead";

function NavItem({
  icon,
  label,
  selected,
  onClick,
  count,
}: {
  icon: ReactNode;
  label: string;
  selected?: boolean;
  onClick?: () => void;
  /** A number shown at the end, such as available updates. */
  count?: number;
}) {
  return (
    <button
      type="button"
      disabled={!onClick}
      onClick={onClick}
      aria-current={selected ? "page" : undefined}
      className={cn(
        "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] text-foreground/90 hover:bg-secondary disabled:hover:bg-transparent disabled:opacity-60 [&_svg]:size-4 [&_svg]:text-muted-foreground",
        selected && "bg-secondary text-foreground",
      )}
    >
      {icon}
      {label}
      {!!count && (
        <span className="ml-auto rounded-full bg-primary px-1.5 text-[10.5px] leading-4 font-medium text-primary-foreground tabular-nums">
          {count}
        </span>
      )}
    </button>
  );
}

export function Sidebar() {
  const startNew = useAgents((s) => s.startNew);
  const view = useLayout((s) => s.view);
  const showView = useLayout((s) => s.showView);
  const updateCount = useExtensions((s) => Object.keys(s.updates).length);
  const onNew = useAgents((s) => !s.active && !s.opening) && view === "chat";
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-sidebar">
      {/* The window's title bar starts here while the sidebar is open: traffic lights, then the toggle. */}
      <div className="app-drag flex h-12 shrink-0 items-center px-2">
        <WindowLead fill />
      </div>
      <nav className="flex flex-col gap-0.5 px-2">
        <NavItem icon={<IconPlus />} label="New" selected={onNew} onClick={() => {
            startNew();
            showView("chat");
          }}
        />
        <NavItem icon={<IconSearch />} label="Search" />
        <NavItem
          icon={<IconPuzzle />}
          label="Extensions"
          count={updateCount}
          selected={view === "extensions"}
          onClick={() => showView("extensions")}
        />
      </nav>
      <div className="mt-5 px-4 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        Projects
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-1.5 pb-3">
        <SessionList />
      </div>
    </aside>
  );
}
