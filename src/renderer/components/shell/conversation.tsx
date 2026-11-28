import { IconArrowUp, IconLayoutSidebar, IconLayoutSidebarRight } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { useLayout } from "@/stores/layout";
import { usePi } from "@/stores/pi";
import { displayPath, sessionTitle, useSessions } from "@/stores/sessions";
import { PiGate } from "./pi-status";

export function Conversation() {
  const { sidebar, toggleSidebar, toggleInspector } = useLayout();
  const session = useSessions((s) => s.sessions.find((x) => x.file === s.selected));
  const home = useSessions((s) => s.home);
  // Setup guidance wins over a selected session: nothing can open until pi is usable.
  const piReady = usePi((s) => s.phase === "done" && s.status.state === "ready");
  return (
    <main className="flex min-w-0 flex-1 flex-col bg-background">
      <header
        className={`app-drag flex h-12 shrink-0 items-center gap-2 border-b border-border pr-3 ${sidebar ? "pl-3" : "pl-20"}`}
      >
        <Button variant="ghost" size="icon-sm" aria-label="Toggle sidebar" onClick={toggleSidebar}>
          <IconLayoutSidebar />
        </Button>
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h1 className="truncate text-[13.5px] font-medium">
            {session ? sessionTitle(session) : "New session"}
          </h1>
          {session && (
            <span className="truncate text-[12px] text-muted-foreground" title={session.cwd}>
              {displayPath(session.cwd, home)}
            </span>
          )}
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Toggle inspector" onClick={toggleInspector}>
          <IconLayoutSidebarRight />
        </Button>
      </header>
      <div className="flex flex-1 items-center justify-center overflow-y-auto px-8">
        {session && piReady ? (
          <p className="text-[13px] text-muted-foreground">Opening sessions comes with the next step (AgentHost).</p>
        ) : (
          <PiGate />
        )}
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
