import { IconAlertTriangle, IconLayoutSidebar, IconLayoutSidebarRight, IconLoader2 } from "@tabler/icons-react";
import { Composer } from "@/components/conversation/composer";
import { SessionTree } from "@/components/conversation/session-tree";
import { NoticeLine, Transcript } from "@/components/conversation/transcript";
import { Button } from "@/components/ui/button";
import { useActiveAgent, useAgents } from "@/stores/agents";
import { useLayout } from "@/stores/layout";
import { usePi } from "@/stores/pi";
import { displayPath, sessionTitle, useSessions } from "@/stores/sessions";
import { PiGate } from "./pi-status";

function Header() {
  const { sidebar, toggleSidebar, toggleInspector } = useLayout();
  const view = useActiveAgent();
  const opening = useAgents((s) => s.opening);
  const home = useSessions((s) => s.home);
  const file = view?.sessionFile ?? opening;
  const summary = useSessions((s) => s.sessions.find((x) => x.file === file));
  const title = view?.sessionName ?? (summary ? sessionTitle(summary) : "New session");
  const cwd = view?.cwd ?? summary?.cwd;
  return (
    <header
      className={`app-drag flex h-12 shrink-0 items-center gap-2 border-b border-border pr-3 ${sidebar ? "pl-3" : "pl-20"}`}
    >
      <Button variant="ghost" size="icon-sm" aria-label="Toggle sidebar" onClick={toggleSidebar}>
        <IconLayoutSidebar />
      </Button>
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h1 className="truncate text-[13.5px] font-medium">{title}</h1>
        {cwd && (
          <span className="truncate text-[12px] text-muted-foreground" title={cwd}>
            {displayPath(cwd, home)}
          </span>
        )}
      </div>
      {view && view.status !== "exited" && <SessionTree view={view} />}
      <Button variant="ghost" size="icon-sm" aria-label="Toggle inspector" onClick={toggleInspector}>
        <IconLayoutSidebarRight />
      </Button>
    </header>
  );
}

function Body() {
  const view = useActiveAgent();
  const opening = useAgents((s) => s.opening);
  const error = useAgents((s) => s.error);
  // Setup guidance wins: nothing can open until pi is usable.
  const piReady = usePi((s) => s.phase === "done" && s.status.state === "ready");
  if (!piReady || (!view && !opening))
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8">
        <PiGate />
        {error && <ErrorLine text={error} />}
      </div>
    );
  if (!view)
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-muted-foreground">
        <IconLoader2 className="size-4 animate-spin" /> Starting pi…
      </div>
    );
  const empty = view.messages.every((m) => m.role === "system") && !view.streaming;
  return (
    <>
      {empty ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8">
          <p className="text-[22px] font-medium tracking-tight">What should pi work on?</p>
          {/* Extension commands can report back without adding a message. */}
          {view.notice && <NoticeLine notice={view.notice} />}
        </div>
      ) : (
        <Transcript view={view} />
      )}
      {error && (
        <div className="mx-auto w-full max-w-3xl px-6 pb-2">
          <ErrorLine text={error} />
        </div>
      )}
    </>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-2 text-[13px] text-destructive">
      <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
      {text}
    </p>
  );
}

export function Conversation() {
  const view = useActiveAgent();
  return (
    <main className="flex min-w-0 flex-1 flex-col bg-background">
      <Header />
      <Body />
      <Composer view={view} />
    </main>
  );
}
