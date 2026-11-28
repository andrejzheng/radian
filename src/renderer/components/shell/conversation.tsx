import { IconArrowUp, IconLayoutSidebar, IconLayoutSidebarRight } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { useLayout } from "@/stores/layout";
import { PiGate } from "./pi-status";

export function Conversation() {
  const { sidebar, toggleSidebar, toggleInspector } = useLayout();
  return (
    <main className="flex min-w-0 flex-1 flex-col bg-background">
      <header
        className={`app-drag flex h-12 shrink-0 items-center gap-2 border-b border-border pr-3 ${sidebar ? "pl-3" : "pl-20"}`}
      >
        <Button variant="ghost" size="icon-sm" aria-label="Toggle sidebar" onClick={toggleSidebar}>
          <IconLayoutSidebar />
        </Button>
        <h1 className="flex-1 truncate text-[13.5px] font-medium">New session</h1>
        <Button variant="ghost" size="icon-sm" aria-label="Toggle inspector" onClick={toggleInspector}>
          <IconLayoutSidebarRight />
        </Button>
      </header>
      <div className="flex flex-1 items-center justify-center overflow-y-auto px-8">
        <PiGate />
      </div>
      <div className="mx-auto w-full max-w-3xl px-6 pb-5">
        <div className="rounded-2xl border border-border bg-panel shadow-sm focus-within:border-input">
          <textarea
            disabled
            rows={2}
            placeholder="Message pi"
            className="block w-full resize-none bg-transparent px-4 pt-3 text-[14px] outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          />
          <div className="flex items-center justify-end px-2.5 pb-2.5">
            <Button size="icon-sm" disabled aria-label="Send" className="rounded-full">
              <IconArrowUp />
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
