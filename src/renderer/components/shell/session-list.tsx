import { IconChevronRight, IconDots, IconGitBranch, IconPencil, IconPlus, IconTrash } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionSummary } from "../../../shared/contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLayout } from "@/stores/layout";
import { useAgents } from "@/stores/agents";
import { displayPath, isScratch, projectFolder, projectLabel, sessionTitle, useSessions } from "@/stores/sessions";
import { useTerminals } from "@/stores/terminals";
import { isRadianWorktree } from "@/stores/worktrees";
import { cn } from "@/utils/cn";
import { relativeTime } from "@/utils/time";

const VISIBLE_PER_PROJECT = 5;

interface Project {
  /** The project's folder, or `null` for the sessions started without one. */
  cwd: string | null;
  label: string;
  sessions: SessionSummary[];
}

/**
 * Groups by project: the working directory, or the main checkout for sessions in a git worktree, with
 * every no-folder session in one group. Projects are ordered by their most recent session.
 */
function groupByProject(sessions: SessionSummary[], home: string | undefined, scratchRoot: string | undefined): Project[] {
  const projects = new Map<string | null, Project>();
  for (const session of sessions) {
    const cwd = isScratch(session.cwd, scratchRoot) ? null : projectFolder(session);
    let project = projects.get(cwd);
    if (!project) {
      project = { cwd, label: cwd === null ? "No folder" : projectLabel(cwd, home), sessions: [] };
      projects.set(cwd, project);
    }
    project.sessions.push(session);
  }
  return [...projects.values()];
}

function SessionRow({ session }: { session: SessionSummary }) {
  const chat = useLayout((s) => s.view === "chat");
  const selected =
    useAgents((s) => s.opening === session.file || (!!s.active && s.agents[s.active]?.sessionFile === session.file)) && chat;
  const open = useAgents((s) => s.open);
  const running = useAgents((s) =>
    Object.values(s.agents).some((a) => a.sessionFile === session.file && (a.status === "running" || a.status === "starting")),
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string>();
  /** Set by Rename as the menu closes, so the menu does not take focus back from the name field. */
  const renameRequested = useRef(false);
  const title = sessionTitle(session);

  if (renaming)
    return (
      <RenameField
        initial={session.name ?? ""}
        placeholder={title}
        error={error}
        onDone={async (name) => {
          if (name === undefined || name === (session.name ?? "")) {
            setRenaming(false);
            setError(undefined);
            return;
          }
          const failure = await useSessions.getState().rename(session.file, name);
          setError(failure);
          if (!failure) setRenaming(false);
        }}
      />
    );

  return (
    <div
      className="group/session relative"
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      <button
        type="button"
        onClick={() => {
          useLayout.getState().showView("chat");
          void open(session.file);
        }}
        className={cn(
          "flex h-8 w-full items-center gap-2 rounded-md pr-2 pl-7 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          selected || menuOpen ? "bg-secondary text-foreground" : "text-foreground/85 hover:bg-secondary/60",
        )}
      >
        {session.worktree && (
          <IconGitBranch
            aria-label={session.worktree.branch ? `Worktree on ${session.worktree.branch}` : "Worktree"}
            className="-ml-5 size-3.5 shrink-0 text-muted-foreground"
          />
        )}
        <span
          className={cn("min-w-0 flex-1 truncate", !session.supported && "text-muted-foreground", session.worktree && "ml-1.5")}
          title={session.worktree?.branch ? `${title}\n${session.worktree.branch}` : title}
        >
          {title}
        </span>
        <span
          className={cn(
            "shrink-0 text-[11px] text-muted-foreground tabular-nums group-hover/session:invisible group-has-focus-visible/session:invisible",
            menuOpen && "invisible",
          )}
        >
          {running ? (
            <span role="status" aria-label="Running" className="mr-1 inline-block size-1.5 animate-pulse rounded-full bg-accent align-middle" />
          ) : (
            relativeTime(session.updatedAt)
          )}
        </span>
      </button>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          aria-label={`Actions for ${title}`}
          title="More actions"
          className={cn(
            "absolute top-1 right-1 flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
            "opacity-0 group-hover/session:opacity-100 focus-visible:opacity-100",
            menuOpen && "bg-foreground/8 text-foreground opacity-100",
          )}
        >
          <IconDots className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-36" finalFocus={() => {
            const returnFocus = !renameRequested.current;
            renameRequested.current = false;
            return returnFocus;
          }}>
          <DropdownMenuItem
            disabled={!session.supported}
            onClick={() => {
              renameRequested.current = true;
              setRenaming(true);
            }}
          >
            <IconPencil className="size-4 text-muted-foreground" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
            <IconTrash className="size-4" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteDialog session={session} open={confirmingDelete} onOpenChange={setConfirmingDelete} />
    </div>
  );
}

function RenameField({
  initial,
  placeholder,
  error,
  onDone,
}: {
  initial: string;
  placeholder: string;
  error?: string;
  /** `undefined` when cancelled. */
  onDone: (name: string | undefined) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  async function finish(name: string | undefined) {
    if (done.current) return;
    done.current = true;
    setSaving(true);
    await onDone(name === undefined || !name.trim() ? undefined : name.trim());
    done.current = false;
    setSaving(false);
  }
  return (
    <div className="pl-5">
      <input
        ref={input}
        value={value}
        placeholder={placeholder}
        disabled={saving}
        aria-label="Session name"
        aria-invalid={!!error}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => void finish(value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void finish(value);
          } else if (event.key === "Escape") {
            event.preventDefault();
            void finish(undefined);
          }
        }}
        className="h-8 w-full rounded-md bg-background px-2 text-[13px] text-foreground shadow-xs ring-1 ring-ring/60 outline-none placeholder:text-muted-foreground aria-invalid:ring-destructive/60"
      />
      {error && <p className="px-2 pt-1 text-[11.5px] leading-snug text-destructive">{error}</p>}
    </div>
  );
}

function DeleteDialog({
  session,
  open,
  onOpenChange,
}: {
  session: SessionSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();
  // Only a worktree Radian made, and only when no other session works in it.
  const removable = useSessions(
    (s) => isRadianWorktree(session) && !s.sessions.some((other) => other.file !== session.file && (other.cwd === session.cwd || other.cwd.startsWith(`${session.cwd}/`))),
  );
  const [removeWorktree, setRemoveWorktree] = useState(true);
  async function remove() {
    setDeleting(true);
    setError(undefined);
    const agents = useAgents.getState();
    const wasSelected =
      agents.opening === session.file || (!!agents.active && agents.agents[agents.active]?.sessionFile === session.file);
    const result = await useSessions.getState().remove(session.file, removable && removeWorktree);
    setDeleting(false);
    if (result.error !== undefined) {
      setError(result.error);
      return;
    }
    useTerminals.getState().drop(session.file);
    if (wasSelected) useAgents.getState().startNew();
    onOpenChange(false);
    // The row, and this dialog with it, goes away with the session; the list says why the worktree stayed.
    if (result.worktreeError) useSessions.setState({ worktreeKept: { path: session.cwd, message: result.worktreeError } });
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (deleting) return;
        if (!next) setError(undefined);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-sm">
        <div className="flex flex-col gap-1.5 pr-6">
          <DialogTitle>Delete session?</DialogTitle>
          <DialogDescription>
            “<span className="break-words text-foreground">{sessionTitle(session)}</span>” will be moved to the Trash.
            {" "}If Radian is running it, it stops first. Close it in any terminal pi before deleting.
          </DialogDescription>
        </div>
        {removable && (
          <label className="flex items-start gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={removeWorktree}
              disabled={deleting}
              onChange={(event) => setRemoveWorktree(event.target.checked)}
              className="mt-0.5 size-3.5 accent-primary"
            />
            <span>
              Also remove its worktree
              <span className="block text-[12px] text-muted-foreground">
                Only if it has no uncommitted changes. The branch{session.worktree?.branch ? ` ${session.worktree.branch}` : ""} is kept.
              </span>
            </span>
          </label>
        )}
        {error && <p className="text-[12.5px] text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" disabled={deleting} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={deleting} onClick={() => void remove()}>
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Shown after a delete when git would not remove the session's worktree (it had changes). */
function WorktreeKeptDialog() {
  const kept = useSessions((s) => s.worktreeKept);
  const dismiss = () => useSessions.setState({ worktreeKept: undefined });
  return (
    <Dialog open={!!kept} onOpenChange={(next) => !next && dismiss()}>
      <DialogContent className="max-w-sm">
        <div className="flex flex-col gap-1.5 pr-6">
          <DialogTitle>Worktree kept</DialogTitle>
          <DialogDescription>
            The session was deleted, but git did not remove its worktree at{" "}
            <span className="font-mono text-[12px] break-all text-foreground">{kept?.path}</span>:
          </DialogDescription>
        </div>
        <p className="rounded-md bg-muted px-2.5 py-2 font-mono text-[11.5px] leading-relaxed break-words whitespace-pre-wrap">
          {kept?.message}
        </p>
        <p className="text-[12.5px] text-muted-foreground">Commit or discard its changes, then run git worktree remove yourself.</p>
        <div className="flex justify-end">
          <Button size="sm" onClick={dismiss}>
            OK
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ProjectGroup({ project, home }: { project: Project; home?: string }) {
  const startNew = useAgents((s) => s.startNew);
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? project.sessions : project.sessions.slice(0, VISIBLE_PER_PROJECT);
  const hidden = project.sessions.length - visible.length;
  return (
    <div className="mb-1">
      <div className="group/project flex items-center gap-1">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          title={project.cwd === null ? "Sessions started without a folder" : displayPath(project.cwd, home)}
          aria-expanded={open}
          className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 text-left text-[12.5px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <IconChevronRight
            className={cn("size-3.5 shrink-0 motion-safe:transition-transform", open && "rotate-90")}
          />
          <span className="truncate">{project.label}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            useLayout.getState().showView("chat");
            startNew(project.cwd);
          }}
          title={`New session in ${project.label}`}
          aria-label={`New session in ${project.label}`}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none group-hover/project:opacity-100 hover:bg-secondary hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <IconPlus className="size-3.5" />
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-px">
          {visible.map((session) => (
            <SessionRow key={session.file} session={session} />
          ))}
          {hidden > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="h-7 rounded-md pl-7 text-left text-[12px] text-muted-foreground hover:text-foreground"
            >
              Show {hidden} more
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function SessionList() {
  const { phase, sessions, root, home, scratchRoot, error } = useSessions();
  const projects = useMemo(() => groupByProject(sessions, home, scratchRoot), [sessions, home, scratchRoot]);
  if (phase === "loading")
    return <p className="px-2.5 text-[12.5px] text-muted-foreground">Loading sessions…</p>;
  if (phase === "failed")
    return (
      <p className="px-2.5 text-[12.5px] leading-relaxed text-muted-foreground">
        Could not read sessions: <span className="font-mono text-[11px]">{error}</span>
      </p>
    );
  if (projects.length === 0)
    return (
      <p className="px-2.5 text-[12.5px] leading-relaxed text-muted-foreground">
        No pi sessions yet in <span className="font-mono text-[11px] break-all">{root && displayPath(root, home)}</span>
      </p>
    );
  return (
    <>
      {projects.map((project) => (
        <ProjectGroup key={project.cwd ?? ""} project={project} home={home} />
      ))}
      <WorktreeKeptDialog />
    </>
  );
}
