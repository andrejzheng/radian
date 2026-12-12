import { create } from "zustand";
import type { MarketPackage, PackageListing, PackageUpdate, Result } from "../../shared/contracts";
import { useAgents } from "./agents";

/** What is running for one package, keyed by its settings source (installed) or `npm:<name>` (market). */
export type PackageAction = "toggling" | "removing" | "installing" | "updating";

interface Market {
  query: string;
  items: MarketPackage[];
  total: number;
  /** npm offset of the next page. */
  next: number;
  loading: boolean;
  error?: string;
  /** Set once the first search ran, so an empty list can say "no results" instead of nothing. */
  searched: boolean;
}

interface ExtensionsState {
  listing?: PackageListing;
  listLoading: boolean;
  listError?: string;
  busy: Record<string, PackageAction>;
  /** The last failed change, shown until the next one. */
  actionError?: string;
  market: Market;
  /** User packages with a newer release, by source, from pi's last check. */
  updates: Record<string, PackageUpdate>;
  /** When pi last answered a check, in ms since the epoch. */
  updatesCheckedAt?: number;
  load(): Promise<void>;
  /**
   * Asks pi which packages have a newer release, unless it answered within `maxAge` ms. A failed check
   * keeps what was known, as pi's own startup check does.
   */
  checkUpdates(maxAge?: number): Promise<void>;
  update(source: string): Promise<boolean>;
  updateAll(): Promise<boolean>;
  setEnabled(source: string, enabled: boolean): Promise<void>;
  remove(source: string): Promise<boolean>;
  install(name: string): Promise<boolean>;
  search(query: string): Promise<void>;
  loadMore(): Promise<void>;
  dismissError(): void;
}

/** The settings source pi writes for a gallery package. */
export function npmSource(name: string): string {
  return `npm:${name}`;
}

/** Whether a settings source is this npm package, with or without a pinned version. */
export function isNpmSourceFor(source: string, name: string): boolean {
  const base = npmSource(name);
  return source === base || source.startsWith(`${base}@`);
}

async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  const result = await call;
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Ignores answers to a search the user already replaced. */
let searchId = 0;
let listId = 0;
/** Bumped by each update, so a check that started before it cannot bring back what it updated. */
let updateRuns = 0;

export const useExtensions = create<ExtensionsState>((set, get) => {
  /** Runs one package change, then re-reads what pi now loads. */
  async function change(key: string, action: PackageAction, run: () => Promise<unknown>): Promise<boolean> {
    if (get().busy[key]) return false;
    set((s) => ({ busy: { ...s.busy, [key]: action }, actionError: undefined }));
    let ok = true;
    try {
      await run();
    } catch (error) {
      ok = false;
      set({ actionError: message(error) });
    }
    await get().load();
    set((s) => {
      const { [key]: _, ...busy } = s.busy;
      return { busy };
    });
    // New sessions list the commands of what loads now.
    if (ok) void useAgents.getState().loadStartupCatalog();
    return ok;
  }

  return {
    listLoading: false,
    busy: {},
    updates: {},
    market: { query: "", items: [], total: 0, next: 0, loading: false, searched: false },

    async load() {
      const id = ++listId;
      set({ listLoading: true });
      try {
        const listing = await unwrap(window.radian.packages.list());
        // Updates are only for packages still configured, as after a removal.
        if (id === listId) set((s) => ({
          listing,
          listError: undefined,
          updates: Object.fromEntries(Object.entries(s.updates).filter(([source]) =>
            listing.packages.some((pkg) => pkg.source === source))),
        }));
      } catch (error) {
        if (id === listId) set({ listError: message(error) });
      } finally {
        if (id === listId) set({ listLoading: false });
      }
    },

    async checkUpdates(maxAge = 0) {
      const { updatesCheckedAt, busy } = get();
      if (updatesCheckedAt !== undefined && Date.now() - updatesCheckedAt < maxAge) return;
      if (Object.values(busy).includes("updating")) return;
      const started = updateRuns;
      try {
        const updates = await unwrap(window.radian.packages.updates());
        if (started !== updateRuns) return;
        set({ updates: Object.fromEntries(updates.map((u) => [u.source, u])), updatesCheckedAt: Date.now() });
      } catch {
        // Offline or npm unavailable: pi stays quiet about updates too.
      }
    },

    async update(source) {
      updateRuns++;
      const ok = await change(source, "updating", () => unwrap(window.radian.packages.update({ source })));
      if (ok) set((s) => {
        const { [source]: _, ...updates } = s.updates;
        return { updates };
      });
      // pi can exit cleanly without changing a package (stale registry data, say); ask again.
      void get().checkUpdates();
      return ok;
    },

    async updateAll() {
      const sources = Object.keys(get().updates).filter((source) => !get().busy[source]);
      if (sources.length === 0) return false;
      updateRuns++;
      set((s) => ({
        busy: { ...s.busy, ...Object.fromEntries(sources.map((source) => [source, "updating" as const])) },
        actionError: undefined,
      }));
      let ok = true;
      try {
        await unwrap(window.radian.packages.updateAll());
      } catch (error) {
        ok = false;
        set({ actionError: message(error) });
      }
      await get().load();
      set((s) => {
        const busy = { ...s.busy };
        for (const source of sources) delete busy[source];
        return { busy, ...(ok ? { updates: {} } : {}) };
      });
      if (ok) void useAgents.getState().loadStartupCatalog();
      // Some may not have updated, after a failure or a clean exit alike; ask again.
      void get().checkUpdates();
      return ok;
    },

    async setEnabled(source, enabled) {
      // Show the switch's new position at once; the reload confirms or reverts it.
      set((s) => ({
        listing: s.listing && {
          ...s.listing,
          packages: s.listing.packages.map((p) => (p.source === source ? { ...p, enabled, partial: false } : p)),
        },
      }));
      await change(source, "toggling", () => unwrap(window.radian.packages.setEnabled({ source, enabled })));
    },

    remove(source) {
      return change(source, "removing", () => unwrap(window.radian.packages.remove({ source })));
    },

    install(name) {
      return change(npmSource(name), "installing", () => unwrap(window.radian.packages.install({ name })));
    },

    async search(query) {
      const id = ++searchId;
      set((s) => ({ market: { ...s.market, query, loading: true, error: undefined } }));
      try {
        const page = await unwrap(window.radian.market.search({ query, from: 0 }));
        if (id === searchId)
          set({ market: { query, items: page.items, total: page.total, next: page.next, loading: false, searched: true } });
      } catch (error) {
        if (id === searchId)
          set({ market: { query, items: [], total: 0, next: 0, loading: false, searched: true, error: message(error) } });
      }
    },

    async loadMore() {
      const { market } = get();
      if (market.loading || market.next >= market.total) return;
      const id = ++searchId;
      set({ market: { ...market, loading: true, error: undefined } });
      try {
        const page = await unwrap(window.radian.market.search({ query: market.query, from: market.next }));
        if (id !== searchId) return;
        set((s) => {
          const seen = new Set(s.market.items.map((p) => p.name));
          const items = [...s.market.items, ...page.items.filter((p) => !seen.has(p.name))];
          // An empty page means npm has nothing more, whatever its total says.
          const next = page.next > s.market.next ? page.next : s.market.total;
          return { market: { ...s.market, items, total: page.total, next, loading: false } };
        });
      } catch (error) {
        if (id === searchId) set((s) => ({ market: { ...s.market, loading: false, error: message(error) } }));
      }
    },

    dismissError() {
      set({ actionError: undefined });
    },
  };
});
