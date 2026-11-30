import { IconChevronRight, IconPlus } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import type { SessionSummary } from "../../../shared/contracts";
import { useAgents } from "@/stores/agents";
import { displayPath, isScratch, projectLabel, sessionTitle, useSessions } from "@/stores/sessions";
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
 * Groups by working directory, with every no-folder session in one group; projects are ordered
 * by their most recent session.
 */
function groupByProject(sessions: SessionSummary[], home: string | undefined, scratchRoot: string | undefined): Project[] {
  const projects = new Map<string | null, Project>();
  for (const session of sessions) {
    const cwd = isScratch(session.cwd, scratchRoot) ? null : session.cwd;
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
  const selected = useAgents(
    (s) => s.opening === session.file || (!!s.active && s.agents[s.active]?.sessionFile === session.file),
  );
  const open = useAgents((s) => s.open);
  return (
    <button
      type="button"
      onClick={() => void open(session.file)}
      title={sessionTitle(session)}
      className={cn(
        "group flex h-8 w-full items-center gap-2 rounded-md pr-2 pl-7 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        selected ? "bg-secondary text-foreground" : "text-foreground/85 hover:bg-secondary/60",
      )}
    >
      <span className={cn("min-w-0 flex-1 truncate", !session.supported && "text-muted-foreground")}>
        {sessionTitle(session)}
      </span>
      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
        {relativeTime(session.updatedAt)}
      </span>
    </button>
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
          onClick={() => startNew(project.cwd)}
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
    </>
  );
}
