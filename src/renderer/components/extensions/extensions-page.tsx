import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconBook2,
  IconBrush,
  IconChevronRight,
  IconDots,
  IconDownload,
  IconLoader2,
  IconPackage,
  IconPuzzle,
  IconRefresh,
  IconSearch,
  IconSparkles,
  IconTemplate,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  InstalledPackage,
  MarketPackage,
  PackageResource,
  PackageResourceType,
} from "../../../shared/contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { isNpmSourceFor, npmSource, useExtensions } from "@/stores/extensions";
import { displayPath, useSessions } from "@/stores/sessions";
import { usePi } from "@/stores/pi";
import { cn } from "@/utils/cn";
import { relativeTime } from "@/utils/time";
import { PiGate } from "../shell/pi-status";
import { useLeadOwner, WindowLead } from "../shell/window-lead";

type Tab = "installed" | "browse";

const GALLERY_URL = "https://pi.dev/packages";

const RESOURCE_LABELS: Record<PackageResourceType, [string, string]> = {
  extension: ["extension", "extensions"],
  skill: ["skill", "skills"],
  prompt: ["prompt", "prompts"],
  theme: ["theme", "themes"],
};

const RESOURCE_ICONS: Record<PackageResourceType, ReactNode> = {
  extension: <IconPuzzle />,
  skill: <IconSparkles />,
  prompt: <IconTemplate />,
  theme: <IconBrush />,
};

const RESOURCE_ORDER: PackageResourceType[] = ["extension", "skill", "prompt", "theme"];

/** "2 extensions · 1 skill" */
function resourceSummary(resources: PackageResource[]): string {
  return RESOURCE_ORDER.flatMap((type) => {
    const count = resources.filter((r) => r.type === type).length;
    if (!count) return [];
    const [one, many] = RESOURCE_LABELS[type];
    return [`${count} ${count === 1 ? one : many}`];
  }).join(" · ");
}

/** Shortest readable form of a resource path: inside the package, or under `~`. */
function resourceLabel(path: string, root?: string): string {
  if (root && path.startsWith(`${root}/`)) return path.slice(root.length + 1);
  return path;
}

function packageTitle(pkg: InstalledPackage): string {
  return pkg.name ?? pkg.source.replace(/^npm:/, "");
}

function compactNumber(value: number): string {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function ExtensionsPage() {
  const [tab, setTab] = useState<Tab>("installed");
  const piReady = usePi((s) => s.phase === "done" && s.status.state === "ready");
  const load = useExtensions((s) => s.load);
  useEffect(() => {
    if (piReady) void load();
  }, [piReady, load]);
  return (
    <main className="flex min-w-0 flex-1 flex-col bg-background">
      <Header tab={tab} onTab={setTab} />
      {!piReady ? (
        <div className="flex flex-1 flex-col items-center justify-center px-8">
          <PiGate />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 pt-6 pb-12">
            <ActionError />
            {tab === "installed" ? <InstalledTab onBrowse={() => setTab("browse")} /> : <BrowseTab />}
          </div>
        </div>
      )}
    </main>
  );
}

function Header({ tab, onTab }: { tab: Tab; onTab: (tab: Tab) => void }) {
  const lead = useLeadOwner() === "extensions";
  const installedCount = useExtensions((s) => s.listing?.packages.length);
  return (
    <header
      className={cn("app-drag flex h-12 shrink-0 items-center gap-3 border-b border-border pr-3", lead ? "pl-2" : "pl-4")}
    >
      {lead && <WindowLead />}
      <h1 className="text-[13.5px] font-medium">Extensions</h1>
      <div role="tablist" aria-label="Extensions" className="ml-2 flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
        <TabButton selected={tab === "installed"} onClick={() => onTab("installed")}>
          Installed
          {installedCount !== undefined && (
            <span className="text-[11px] text-muted-foreground tabular-nums">{installedCount}</span>
          )}
        </TabButton>
        <TabButton selected={tab === "browse"} onClick={() => onTab("browse")}>
          Browse
        </TabButton>
      </div>
    </header>
  );
}

function TabButton({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className={cn(
        "flex h-6 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        selected ? "bg-background text-foreground shadow-xs dark:bg-secondary" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function ActionError() {
  const error = useExtensions((s) => s.actionError);
  const dismiss = useExtensions((s) => s.dismissError);
  if (!error) return null;
  return (
    <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-[13px] text-destructive">
      <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{error}</p>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={dismiss}
        className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-destructive/10"
      >
        <IconX className="size-3.5" />
      </button>
    </div>
  );
}

function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between px-1">
      <h2 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{children}</h2>
      {aside}
    </div>
  );
}

/* ---------- Installed ---------- */

/** Opening the page asks pi again unless it answered this recently. */
const UPDATE_CHECK_MAX_AGE_MS = 5 * 60_000;

function InstalledTab({ onBrowse }: { onBrowse: () => void }) {
  const { listing, listLoading, listError, load, updates, busy, checkUpdates, updateAll } = useExtensions();
  const home = useSessions((s) => s.home);
  useEffect(() => {
    void checkUpdates(UPDATE_CHECK_MAX_AGE_MS);
  }, [checkUpdates]);
  if (!listing) {
    if (listError) return <LoadError text={listError} onRetry={() => void load()} />;
    return <Loading label="Asking pi for installed packages…" />;
  }
  const failed = new Map(listing.installFailures.map((f) => [f.source, f.message]));
  const updatable = listing.packages.filter((pkg) => updates[pkg.source]);
  const updatingAll = updatable.length > 1 && updatable.every((pkg) => busy[pkg.source] === "updating");
  return (
    <>
      <section className="flex flex-col gap-2">
        <SectionTitle
          aside={
            <div className="flex items-center gap-1">
              {updatable.length > 1 && (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={updatable.some((pkg) => busy[pkg.source])}
                  onClick={() => void updateAll()}
                >
                  {updatingAll && <IconLoader2 className="animate-spin" />}
                  {updatingAll ? "Updating…" : `Update all (${updatable.length})`}
                </Button>
              )}
              <Button
                variant="ghost"
                size="xs"
                disabled={listLoading}
                title="List packages again and check for updates"
                onClick={() => {
                  void load();
                  void checkUpdates();
                }}
                className="text-muted-foreground"
              >
                <IconRefresh className={cn(listLoading && "animate-spin")} />
                Refresh
              </Button>
            </div>
          }
        >
          Packages
        </SectionTitle>
        {listError && <p className="px-1 text-[12.5px] text-destructive">{listError}</p>}
        {listing.packages.length === 0 ? (
          <EmptyPackages onBrowse={onBrowse} />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
            {listing.packages.map((pkg) => (
              <InstalledRow key={pkg.source} pkg={pkg} failure={failed.get(pkg.source)} />
            ))}
          </ul>
        )}
      </section>
      {listing.local.length > 0 && (
        <section className="flex flex-col gap-2">
          <SectionTitle>Outside packages</SectionTitle>
          <p className="px-1 text-[12.5px] text-muted-foreground">
            Found in pi's resource folders (such as <code className="font-mono text-[11.5px]">~/.pi/agent</code> and{" "}
            <code className="font-mono text-[11.5px]">~/.agents</code>) or listed in pi's settings. Turn these on or off with{" "}
            <code className="font-mono text-[11.5px]">pi config</code> in a terminal.
          </p>
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
            {listing.local.map((resource) => (
              <li key={`${resource.type}:${resource.path}`} className="flex items-center gap-3 px-4 py-2.5">
                <span className="text-muted-foreground [&_svg]:size-4">{RESOURCE_ICONS[resource.type]}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={resource.path}>
                  {displayPath(resource.path, home)}
                </span>
                <span className="shrink-0 text-[11.5px] text-muted-foreground">
                  {RESOURCE_LABELS[resource.type][0]} · {resource.enabled ? "on" : "off"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function EmptyPackages({ onBrowse }: { onBrowse: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
      <IconPackage className="size-6 text-muted-foreground" />
      <div className="flex flex-col gap-1">
        <p className="text-[13.5px] font-medium">No packages installed</p>
        <p className="text-[12.5px] text-muted-foreground">Packages add extensions, skills, prompt templates and themes to pi.</p>
      </div>
      <Button variant="outline" size="sm" onClick={onBrowse}>
        Browse packages
      </Button>
    </div>
  );
}

function InstalledRow({ pkg, failure }: { pkg: InstalledPackage; failure?: string }) {
  const busy = useExtensions((s) => s.busy[pkg.source]);
  const setEnabled = useExtensions((s) => s.setEnabled);
  const available = useExtensions((s) => s.updates[pkg.source]);
  const update = useExtensions((s) => s.update);
  const [expanded, setExpanded] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const title = packageTitle(pkg);
  const summary = resourceSummary(pkg.resources);
  const npmName = pkg.source.startsWith("npm:") ? (pkg.name ?? pkg.source.slice(4).replace(/(.)@.*$/, "$1")) : undefined;
  const canExpand = pkg.resources.length > 0;
  return (
    <li className="group/pkg">
      <div className="flex items-start gap-3 px-4 py-3">
        <button
          type="button"
          disabled={!canExpand}
          aria-expanded={canExpand ? expanded : undefined}
          aria-label={expanded ? `Hide contents of ${title}` : `Show contents of ${title}`}
          onClick={() => setExpanded(!expanded)}
          className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-30"
        >
          <IconChevronRight className={cn("size-3.5 motion-safe:transition-transform", expanded && "rotate-90")} />
        </button>
        <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", !pkg.enabled && "opacity-60")}>
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-[13.5px] font-medium" title={pkg.source}>
              {title}
            </span>
            {pkg.version && <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">v{pkg.version}</span>}
            {available && (
              <span className="shrink-0 text-[11.5px] text-primary tabular-nums">
                {available.latest ? `→ v${available.latest}` : "Update available"}
              </span>
            )}
            {pkg.partial && (
              <span
                className="shrink-0 rounded bg-muted px-1.5 py-px text-[10.5px] text-muted-foreground"
                title="Some of this package's resources are switched off in pi config. Turning the package off and on loads all of them again."
              >
                Custom selection
              </span>
            )}
          </div>
          {pkg.description && <p className="line-clamp-2 text-[12.5px] text-muted-foreground">{pkg.description}</p>}
          {failure ? (
            <p className="flex items-center gap-1.5 text-[12px] text-warning">
              <IconAlertTriangle className="size-3.5 shrink-0" />
              {failure}
            </p>
          ) : (
            summary && <p className="text-[11.5px] text-muted-foreground">{summary}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
          {busy === "removing" || busy === "updating" ? (
            <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <IconLoader2 className="size-3.5 animate-spin" /> {busy === "removing" ? "Removing…" : "Updating…"}
            </span>
          ) : (
            <>
              {available && (
                <Button
                  variant="outline"
                  size="xs"
                  className="mr-1.5"
                  disabled={!!busy}
                  title={available.latest ? `pi update --extension ${pkg.source} (v${available.latest})` : `pi update --extension ${pkg.source}`}
                  onClick={() => void update(pkg.source)}
                >
                  Update
                </Button>
              )}
              {busy === "toggling" && <IconLoader2 className="size-3.5 animate-spin text-muted-foreground" />}
              <Switch
                checked={pkg.enabled}
                disabled={!!busy || !!failure || !pkg.toggleable}
                title={pkg.toggleable ? undefined : "pi loads this single-file package directly, so it can only be removed."}
                aria-label={`${pkg.enabled ? "Turn off" : "Turn on"} ${title}`}
                onCheckedChange={(checked) => void setEnabled(pkg.source, checked)}
              />
            </>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Actions for ${title}`}
              disabled={!!busy}
              className="ml-1 flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40 data-popup-open:bg-muted"
            >
              <IconDots className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              {npmName && (
                <DropdownMenuItem
                  onClick={() => window.open(`https://www.npmjs.com/package/${npmName}`, "_blank")}
                >
                  <IconArrowUpRight className="size-4 text-muted-foreground" />
                  Open on npm
                </DropdownMenuItem>
              )}
              {npmName && <DropdownMenuSeparator />}
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmingRemove(true)}>
                <IconTrash className="size-4" />
                Remove
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {expanded && canExpand && (
        <ul className="flex flex-col gap-0.5 pb-3 pl-12 pr-4">
          {[...pkg.resources]
            .sort((a, b) => RESOURCE_ORDER.indexOf(a.type) - RESOURCE_ORDER.indexOf(b.type))
            .map((resource) => (
              <li
                key={`${resource.type}:${resource.path}`}
                className={cn("flex items-center gap-2 text-[12px]", !resource.enabled && "text-muted-foreground line-through decoration-muted-foreground/50")}
              >
                <span className="text-muted-foreground [&_svg]:size-3.5">{RESOURCE_ICONS[resource.type]}</span>
                <span className="min-w-0 truncate font-mono text-[11.5px]" title={resource.path}>
                  {resourceLabel(resource.path, pkg.installedPath)}
                </span>
              </li>
            ))}
        </ul>
      )}
      <RemoveDialog pkg={pkg} open={confirmingRemove} onOpenChange={setConfirmingRemove} />
    </li>
  );
}

function RemoveDialog({
  pkg,
  open,
  onOpenChange,
}: {
  pkg: InstalledPackage;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const remove = useExtensions((s) => s.remove);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogTitle>Remove {packageTitle(pkg)}?</DialogTitle>
        <DialogDescription>
          Runs <code className="font-mono text-[12px]">pi remove {pkg.source}</code>, which uninstalls it and drops it from
          pi's settings. Open sessions reload without it.
        </DialogDescription>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              onOpenChange(false);
              void remove(pkg.source);
            }}
          >
            Remove
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ---------- Browse ---------- */

function BrowseTab() {
  const { market, search, loadMore, listing } = useExtensions();
  const [query, setQuery] = useState(market.query);
  // Search as the user types, once they pause.
  useEffect(() => {
    if (market.searched && query === market.query) return;
    const timer = setTimeout(() => void search(query.trim()), market.searched ? 300 : 0);
    return () => clearTimeout(timer);
  }, [query]);
  const installed = useMemo(() => listing?.packages.map((p) => p.source) ?? [], [listing]);
  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="relative">
          <IconSearch className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pi packages"
            aria-label="Search pi packages"
            autoFocus
            className="h-9 w-full rounded-lg border border-border bg-background pr-9 pl-9 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 dark:bg-input/30 [&::-webkit-search-cancel-button]:hidden"
          />
          {market.loading && (
            <IconLoader2 className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
          )}
        </div>
        <p className="flex items-center justify-between gap-3 px-1 text-[12px] text-muted-foreground">
          <span>
            npm packages tagged <code className="font-mono text-[11.5px]">pi-package</code>
            {market.query ? ", best matches first" : ", most popular first"}. Packages run code with your permissions; review the
            source before installing.
          </span>
          <a
            href={GALLERY_URL}
            target="_blank"
            rel="noreferrer"
            className="flex shrink-0 items-center gap-0.5 hover:text-foreground"
          >
            pi.dev <IconArrowUpRight className="size-3.5" />
          </a>
        </p>
      </div>
      {market.error && market.items.length === 0 ? (
        <LoadError text={market.error} onRetry={() => void search(query.trim())} />
      ) : !market.searched ? (
        <Loading label="Loading packages…" />
      ) : market.items.length === 0 ? (
        <p className="py-10 text-center text-[13px] text-muted-foreground">No packages match “{market.query}”.</p>
      ) : (
        <section className="flex flex-col gap-2">
          {/* npm's total ignores the search words, so it is only meaningful for the whole gallery. */}
          <SectionTitle>
            {market.query ? "Results" : `${market.total.toLocaleString("en")} ${market.total === 1 ? "package" : "packages"}`}
          </SectionTitle>
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
            {market.items.map((pkg) => (
              <MarketRow key={pkg.name} pkg={pkg} installed={installed.some((s) => isNpmSourceFor(s, pkg.name))} />
            ))}
          </ul>
          {market.error && <p className="px-1 text-[12.5px] text-destructive">{market.error}</p>}
          {market.next < market.total && (
            <Button variant="outline" size="sm" className="self-center" disabled={market.loading} onClick={() => void loadMore()}>
              {market.loading && <IconLoader2 className="animate-spin" />}
              Load more
            </Button>
          )}
        </section>
      )}
    </>
  );
}

function MarketRow({ pkg, installed }: { pkg: MarketPackage; installed: boolean }) {
  const busy = useExtensions((s) => s.busy[npmSource(pkg.name)]);
  const [confirming, setConfirming] = useState(false);
  const updated = Date.parse(pkg.updated);
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <a
            href={pkg.npmUrl}
            target="_blank"
            rel="noreferrer"
            className="truncate text-[13.5px] font-medium hover:underline"
            title={`${pkg.name} on npm`}
          >
            {pkg.name}
          </a>
          <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">v{pkg.version}</span>
        </div>
        {pkg.description && <p className="line-clamp-2 text-[12.5px] text-muted-foreground">{pkg.description}</p>}
        <p className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-muted-foreground">
          {[
            pkg.publisher,
            pkg.monthlyDownloads !== undefined ? `${compactNumber(pkg.monthlyDownloads)}/mo` : undefined,
            Number.isFinite(updated) ? relativeTime(updated) : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
          {pkg.repositoryUrl && (
            <>
              <span>·</span>
              <a href={pkg.repositoryUrl} target="_blank" rel="noreferrer" className="flex items-center gap-0.5 hover:text-foreground">
                <IconBook2 className="size-3" />
                Source
              </a>
            </>
          )}
        </p>
      </div>
      <div className="shrink-0 pt-0.5">
        {installed ? (
          <span className="flex h-7 items-center px-2 text-[12px] text-muted-foreground">Installed</span>
        ) : busy === "installing" ? (
          <span className="flex h-7 items-center gap-1.5 px-2 text-[12px] text-muted-foreground">
            <IconLoader2 className="size-3.5 animate-spin" /> Installing…
          </span>
        ) : (
          <Button variant="outline" size="sm" disabled={!!busy} onClick={() => setConfirming(true)}>
            <IconDownload />
            Install
          </Button>
        )}
      </div>
      <InstallDialog pkg={pkg} open={confirming} onOpenChange={setConfirming} />
    </li>
  );
}

function InstallDialog({
  pkg,
  open,
  onOpenChange,
}: {
  pkg: MarketPackage;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const install = useExtensions((s) => s.install);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle>Install {pkg.name}?</DialogTitle>
        <DialogDescription>
          Runs <code className="font-mono text-[12px]">pi install npm:{pkg.name}</code> and adds it to pi's user settings, so it
          loads in every session, here and in the pi terminal app.
        </DialogDescription>
        <p className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2.5 text-[12.5px]">
          <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>
            Extensions run with your full permissions, and skills can tell the model to run programs. Only install packages you
            trust;{" "}
            {pkg.repositoryUrl ? (
              <a href={pkg.repositoryUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                review the source
              </a>
            ) : (
              <a href={pkg.npmUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                review it on npm
              </a>
            )}{" "}
            first.
          </span>
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              onOpenChange(false);
              void install(pkg.name);
            }}
          >
            Install
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ---------- Shared states ---------- */

function Loading({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-muted-foreground">
      <IconLoader2 className="size-4 animate-spin" /> {label}
    </div>
  );
}

function LoadError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <p className="flex max-w-md items-start gap-2 text-[13px] text-destructive">
        <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
        <span className="break-words">{text}</span>
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <IconRefresh />
        Try again
      </Button>
    </div>
  );
}
