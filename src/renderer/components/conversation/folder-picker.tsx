import { Popover } from "@base-ui/react/popover";
import { IconCheck, IconChevronDown, IconFolder, IconFolderOpen, IconFolderPlus, IconGitBranch } from "@tabler/icons-react";
import { useMemo, useState, type ReactNode } from "react";
import { newSessionFolder, useAgents } from "@/stores/agents";
import { displayPath, projectLabel, recentFolders, useSessions } from "@/stores/sessions";
import { Switch } from "@/components/ui/switch";
import { useRepo, useWorktrees } from "@/stores/worktrees";
import { WORKTREE_BRANCH_PREFIX } from "../../../shared/contracts";
import { cn } from "@/utils/cn";

/** The New screen's folder and the folders to offer: the chosen one first if it has no sessions yet. */
function useFolders() {
  const choice = useAgents((s) => s.newFolder);
  const { sessions, scratchRoot, home } = useSessions();
  const folder = newSessionFolder(choice);
  const folders = useMemo(() => {
    const recent = recentFolders(sessions, scratchRoot);
    return folder && !recent.includes(folder) ? [folder, ...recent] : recent;
  }, [sessions, scratchRoot, folder]);
  return { folder, folders, home };
}

async function openFolder() {
  const { chooseFolder } = useAgents.getState();
  try {
    const result = await window.radian.agents.pickDirectory();
    if (!result.ok) throw new Error(result.error.message);
    if (result.data) chooseFolder(result.data);
  } catch (error) {
    useAgents.setState({ error: error instanceof Error ? error.message : String(error) });
  }
}

function Row({
  icon,
  selected,
  title,
  onClick,
  children,
}: {
  icon?: ReactNode;
  selected?: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] outline-none hover:bg-muted focus-visible:bg-muted [&_svg]:size-4 [&_svg]:shrink-0"
    >
      {icon && <span className="text-muted-foreground">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {selected && <IconCheck className="text-foreground" />}
    </button>
  );
}

/** Folder shortcuts on the New screen: the most recent projects and Open folder…. */
export function FolderShortcuts() {
  const { folder, folders, home } = useFolders();
  const chooseFolder = useAgents((s) => s.chooseFolder);
  return (
    <div className="w-full max-w-sm rounded-xl border border-border bg-panel p-1 shadow-sm">
      {folders.slice(0, 3).map((cwd) => (
        <Row key={cwd} icon={<IconFolder />} selected={cwd === folder} title={displayPath(cwd, home)} onClick={() => chooseFolder(cwd)}>
          {projectLabel(cwd, home)}
        </Row>
      ))}
      {folders.length > 0 && <div className="mx-1.5 my-1 h-px bg-border" />}
      <Row icon={<IconFolderPlus />} onClick={() => void openFolder()}>
        Open folder…
      </Row>
    </div>
  );
}

/** The folder pill under the New screen's composer, with search, No folder, recent folders and Open folder…. */
export function FolderPicker() {
  const { folder, folders, home } = useFolders();
  const chooseFolder = useAgents((s) => s.chooseFolder);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const matches = folders.filter((cwd) => !q || displayPath(cwd, home).toLowerCase().includes(q));
  const showNoFolder = !q || "no folder".includes(q);

  function choose(cwd: string | null) {
    chooseFolder(cwd);
    setOpen(false);
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <Popover.Trigger
        title={folder ? displayPath(folder, home) : "A new empty folder for this session"}
        className="flex h-7 max-w-64 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:bg-muted [&_svg]:size-3.5 [&_svg]:shrink-0"
      >
        {folder ? <IconFolder /> : <IconFolderOpen />}
        <span className="truncate">{folder ? projectLabel(folder, home) : "No folder"}</span>
        <IconChevronDown />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={6} className="isolate z-50 outline-none">
          <Popover.Popup className="flex max-h-[min(28rem,var(--available-height))] w-72 origin-(--transform-origin) flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none duration-100 motion-reduce:animate-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (matches[0]) choose(matches[0]);
                else if (showNoFolder) choose(null);
              }}
              placeholder="Search folders…"
              aria-label="Search folders"
              className="h-10 shrink-0 border-b border-border bg-transparent px-3 text-[13px] outline-none placeholder:text-muted-foreground"
            />
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {showNoFolder && (
                <Row selected={folder === null} title="A new empty folder for this session" onClick={() => choose(null)}>
                  No folder
                </Row>
              )}
              {matches.length > 0 && (
                <p className={cn("px-2.5 pb-1 text-[11.5px] text-muted-foreground", showNoFolder ? "pt-2" : "pt-1")}>Recent</p>
              )}
              {matches.map((cwd) => (
                <Row key={cwd} selected={cwd === folder} title={displayPath(cwd, home)} onClick={() => choose(cwd)}>
                  {projectLabel(cwd, home)}
                </Row>
              ))}
              {!showNoFolder && matches.length === 0 && (
                <p className="px-2.5 py-1.5 text-[12.5px] text-muted-foreground">No matching folders</p>
              )}
            </div>
            <div className="shrink-0 border-t border-border p-1">
              <Row
                onClick={() => {
                  setOpen(false);
                  void openFolder();
                }}
              >
                Open folder…
              </Row>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Next to the New screen's folder: start the session in its own git worktree, so sessions in the
 * same repository can run side by side without touching each other's files. Shown for git folders only.
 */
export function WorktreeToggle() {
  const { folder } = useFolders();
  const repo = useRepo(folder);
  const on = useWorktrees((s) => !!folder && !!s.wanted[folder]);
  const setWanted = useWorktrees((s) => s.setWanted);
  if (!folder || !repo) return null;
  const base = repo.defaultBranch ? `origin/${repo.defaultBranch}` : "the current HEAD";
  return (
    <label
      title={
        on
          ? `Runs in a new worktree on a ${WORKTREE_BRANCH_PREFIX}… branch, based on ${base}. Uncommitted changes in the folder are not included.`
          : "Runs in the folder itself. Switch on to give this session its own git worktree."
      }
      className={cn(
        "flex h-7 cursor-default items-center gap-1.5 rounded-md px-2 text-[12.5px] hover:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring/50 [&>svg]:size-3.5 [&>svg]:shrink-0",
        on ? "text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <IconGitBranch />
      Worktree
      <Switch checked={on} onCheckedChange={(next) => setWanted(folder, next)} className="ml-0.5 focus-visible:ring-0" />
    </label>
  );
}
