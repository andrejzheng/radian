import { IconMessagePlus, IconSearch } from "@tabler/icons-react";
import type { ReactNode } from "react";

function NavItem({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <button
      type="button"
      disabled
      title="Available once sessions land"
      className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] text-foreground/90 hover:bg-secondary disabled:hover:bg-transparent disabled:opacity-60 [&_svg]:size-4 [&_svg]:text-muted-foreground"
    >
      {icon}
      {label}
    </button>
  );
}

export function Sidebar() {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-sidebar">
      {/* Leaves room for the macOS traffic lights. */}
      <div className="app-drag h-12 shrink-0" />
      <nav className="flex flex-col gap-0.5 px-2">
        <NavItem icon={<IconMessagePlus />} label="New session" />
        <NavItem icon={<IconSearch />} label="Search" />
      </nav>
      <div className="mt-5 px-4 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        Projects
      </div>
      <div className="flex flex-1 flex-col px-4 pt-2 text-[13px] text-muted-foreground">
        <p className="leading-relaxed">
          pi sessions from <code className="font-mono text-xs">~/.pi/agent/sessions</code>{" "}
          will be listed here, grouped by project.
        </p>
      </div>
    </aside>
  );
}
