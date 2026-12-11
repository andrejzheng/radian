import { IconAlertTriangle, IconLayoutSidebarRight, IconGitBranch, IconLoader2 } from "@tabler/icons-react";
import { Composer } from "@/components/conversation/composer";
import { FolderShortcuts } from "@/components/conversation/folder-picker";
import { SessionTree } from "@/components/conversation/session-tree";
import { NoticeLine, Transcript } from "@/components/conversation/transcript";
import { toggleTerminal, useTerminalShortcut } from "@/components/terminal/terminal-panel";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { NEW_DRAFT, newSessionFolder, useActiveAgent, useAgents } from "@/stores/agents";
import { useLayout } from "@/stores/layout";
import { usePi } from "@/stores/pi";
import { projectLabel, sessionTitle, useSessions } from "@/stores/sessions";
import { terminalScope, useTerminals } from "@/stores/terminals";
import { PiGate } from "./pi-status";
import { SessionInfoButton, SessionInfoDock, useSessionPlace } from "./session-info";
import { useLeadOwner, WindowLead } from "./window-lead";

type AgentsStateUnsent = ReturnType<typeof useAgents.getState>["unsent"][number];

function Header() {
  const side = useLayout((s) => s.side);
  const lead = useLeadOwner() === "conversation";
  const { view, summary, cwd, worktree, created, home, folder } = useSessionPlace();
  const title = view?.sessionName ?? (summary ? sessionTitle(summary) : "New session");
  return (
    <header className={`app-drag flex h-12 shrink-0 items-center gap-2 border-b border-border pr-3 ${lead ? "pl-2" : "pl-4"}`}>
      {lead && <WindowLead />}
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h1 className="truncate text-[13.5px] font-medium">{title}</h1>
        {cwd && worktree ? (
          <span
            className="flex min-w-0 items-center gap-1 truncate text-[12px] text-muted-foreground"
            title={[cwd, created && `Branched from ${created.base}`, created?.fallbackReason].filter(Boolean).join("\n")}
          >
            {projectLabel(worktree.repoRoot, home)}
            <IconGitBranch className={`size-3.5 shrink-0 ${created?.fallbackReason ? "text-warning" : ""}`} />
            <span className="truncate">{worktree.branch ?? "detached"}</span>
          </span>
        ) : (
          cwd && (
            <span className="truncate text-[12px] text-muted-foreground" title={cwd}>
              {folder}
            </span>
          )
        )}
      </div>
      {view && view.status !== "exited" && <SessionTree view={view} />}
      <SessionInfoButton />
      {/* As in Claude Code, the toggle moves into the pane's own header while the pane is open. */}
      {!side && (
        <Button variant="ghost" size="icon-sm" aria-label="Open side pane" title="Terminal (⌘J)"
          onClick={() => toggleTerminal(view && { scope: terminalScope(view), cwd: view.cwd })}
        >
          <IconLayoutSidebarRight />
        </Button>
      )}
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
  const scope = view && terminalScope(view);
  const current = view && scope ? { scope, cwd: view.cwd } : undefined;
  useTerminalShortcut(current);
  // Docked while the side pane is closed; with the pane open, the header button shows a card instead.
  const dock = useLayout((s) => s.info && !s.side);
  return (
    <main className="flex min-w-0 flex-1 flex-col bg-background">
      <Header />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <Body />
          <Composer view={view} />
        </div>
        {dock && <SessionInfoDock />}
      </div>
    </main>
  );
}
