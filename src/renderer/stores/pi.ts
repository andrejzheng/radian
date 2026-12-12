import { create } from "zustand";
import type { PiStatus } from "../../shared/contracts";

type PiState =
  | { phase: "checking" }
  | { phase: "done"; status: PiStatus }
  | { phase: "failed"; message: string };

/** Updating pi itself with `pi update --self`. */
export type PiUpdate =
  | { phase: "idle" }
  | { phase: "updating" }
  | { phase: "updated"; version: string }
  | { phase: "failed"; message: string };

interface PiActions {
  /** A pi release newer than the one found; null when none is known. */
  newer: string | null;
  update: PiUpdate;
  check(): Promise<void>;
  /** Looks for a newer pi release; a failed lookup keeps what was known, as pi's own check does. */
  checkNewer(): Promise<void>;
  runUpdate(): Promise<void>;
}

/** Bumped by each update, so a version check that started before it cannot undo what it found. */
let updates = 0;

export const usePi = create<PiState & PiActions>((set, get) => ({
  phase: "checking",
  newer: null,
  update: { phase: "idle" },
  async check() {
    set({ phase: "checking" });
    try {
      const result = await window.radian.pi.status();
      set(
        result.ok
          ? { phase: "done", status: result.data }
          : { phase: "failed", message: result.error.message },
      );
      if (result.ok && result.data.state === "ready") void get().checkNewer();
    } catch (error) {
      set({ phase: "failed", message: String(error) });
    }
  },
  async checkNewer() {
    if (get().update.phase === "updating") return;
    const started = updates;
    const result = await window.radian.pi.newerVersion().catch(() => undefined);
    if (!result?.ok || started !== updates) return;
    const { status, newer } = result.data;
    const state = get();
    // pi may have been updated or replaced outside Radian, as from the terminal after a failed update.
    const changed = state.phase !== "done" || state.status.state !== status.state ||
      ("version" in state.status && "version" in status && state.status.version !== status.version);
    set({
      phase: "done",
      status,
      newer,
      ...(changed && state.update.phase === "failed" ? { update: { phase: "idle" } as const } : {}),
    });
  },
  async runUpdate() {
    const state = get();
    if (state.update.phase === "updating") return;
    const before = state.phase === "done" && state.status.state === "ready" ? state.status.version : undefined;
    updates++;
    set({ update: { phase: "updating" } });
    const result = await window.radian.pi.update().catch((error: unknown) => ({
      ok: false as const,
      error: { message: String(error) },
    }));
    if (!result.ok) {
      set({ update: { phase: "failed", message: result.error.message } });
      return;
    }
    const status = result.data;
    if (status.state !== "ready") {
      set({
        phase: "done",
        status,
        newer: null,
        update: { phase: "failed", message: "pi update finished, but Radian could not find a usable pi afterwards." },
      });
      return;
    }
    // Wrappers such as mise or Nix can install the new release elsewhere and leave this pi as it was.
    const unchanged = status.version === before;
    set({
      phase: "done",
      status,
      newer: unchanged ? state.newer : null,
      update: unchanged
        ? { phase: "failed", message: `pi update finished, but ${status.path} still reports pi ${status.version}.` }
        : { phase: "updated", version: status.version },
    });
  },
}));
