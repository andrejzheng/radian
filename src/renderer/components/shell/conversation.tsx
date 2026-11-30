import { IconAlertTriangle, IconLayoutSidebar, IconLayoutSidebarRight, IconLoader2 } from "@tabler/icons-react";
import { Composer } from "@/components/conversation/composer";
import { FolderShortcuts } from "@/components/conversation/folder-picker";
import { SessionTree } from "@/components/conversation/session-tree";
import { NoticeLine, Transcript } from "@/components/conversation/transcript";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { NEW_DRAFT, newSessionFolder, useActiveAgent, useAgents } from "@/stores/agents";

type AgentsStateUnsent = ReturnType<typeof useAgents.getState>["unsent"][number];
import { useLayout } from "@/stores/layout";
import { usePi } from "@/stores/pi";
import { displayPath, isScratch, projectLabel, sessionTitle, useSessions } from "@/stores/sessions";
import { PiGate } from "./pi-status";

function Header() {
  const { sidebar, toggleSidebar, toggleInspector } = useLayout();
  const view = useActiveAgent();
  const opening = useAgents((s) => s.opening);
  const { home, scratchRoot } = useSessions();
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
            {isScratch(cwd, scratchRoot) ? "No folder" : displayPath(cwd, home)}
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
  if (!piReady)
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8">
        <PiGate />
        {error && <ErrorLine text={error} />}
      </div>
    );
  if (!view && !opening) return <NewScreen error={error} />;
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

/** First messages that were not sent while another draft was on the New screen. */
function UnsentNotices() {
  const unsent = useAgents((s) => s.unsent);
  return unsent.map((entry) => <UnsentNotice key={entry.id} unsent={entry} />);
}

function UnsentNotice({ unsent }: { unsent: AgentsStateUnsent }) {
  const { restoreUnsent, discardUnsent } = useAgents();
  const blocked = useAgents((s) => !!(s.drafts[NEW_DRAFT] ?? "").trim() || !!s.attachments[NEW_DRAFT]?.length);
  const home = useSessions((s) => s.home);
  const where = unsent.folder === null ? "No folder" : projectLabel(unsent.folder, home);
  return (
    <div className="flex w-full max-w-sm items-start gap-3 rounded-xl border border-border bg-panel px-3.5 py-3 text-[13px]">
      <p className="min-w-0 flex-1 leading-relaxed">
        A message for <span className="font-medium">{where}</span> was not sent.
        <span className="mt-0.5 block truncate text-muted-foreground" title={unsent.text}>
          {unsent.text || `${unsent.images.length} image(s)`}
        </span>
        {blocked && <span className="mt-0.5 block text-[12px] text-muted-foreground">Clear the draft below to restore it.</span>}
      </p>
      <Button size="sm" variant="secondary" disabled={blocked} onClick={() => restoreUnsent(unsent.id)}>
        Restore
      </Button>
      <Button size="sm" variant="ghost" onClick={() => discardUnsent(unsent.id)}>
        Discard
      </Button>
    </div>
  );
}

function NewScreen({ error }: { error?: string }) {
  const choice = useAgents((s) => s.newFolder);
  const loaded = useSessions((s) => s.phase === "ready");
  // Fix the default folder once the sessions are known, so a session updating elsewhere while the
  // user types never moves the task to another project.
  useEffect(() => {
    if (choice === undefined && loaded) useAgents.setState({ newFolder: newSessionFolder(undefined) });
  }, [choice, loaded]);
  // Defaults come straight from pi's settings file; the model and command lists
  // need pi, so it loads once in the background and again whenever the model menu opens.
  useEffect(() => {
    const { loadStartupDefaults, loadStartupCatalog, startupModels } = useAgents.getState();
    void loadStartupDefaults();
    if (!startupModels) void loadStartupCatalog();
  }, []);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 px-8">
      <p className="text-[22px] font-medium tracking-tight">What should pi work on?</p>
      <FolderShortcuts />
      <UnsentNotices />
      {error && <ErrorLine text={error} />}
    </div>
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
