import { create } from "zustand";
import type { PiStatus } from "../../shared/contracts";

type PiState =
  | { phase: "checking" }
  | { phase: "done"; status: PiStatus }
  | { phase: "failed"; message: string };

export const usePi = create<PiState & { check(): Promise<void> }>((set) => ({
  phase: "checking",
  async check() {
    set({ phase: "checking" });
    try {
      const result = await window.radian.pi.status();
      set(
        result.ok
          ? { phase: "done", status: result.data }
          : { phase: "failed", message: result.error.message },
      );
    } catch (error) {
      set({ phase: "failed", message: String(error) });
    }
  },
}));
