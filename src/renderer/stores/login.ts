import { create } from "zustand";
import type { LoginProvider } from "../../shared/contracts";

interface LoginState {
  /** The sign-in dialog is shared by every place that offers it. */
  open: boolean;
  providers?: LoginProvider[];
  loading: boolean;
  error?: string;
  setOpen(open: boolean): void;
  load(): Promise<void>;
}

export const useLogin = create<LoginState>((set) => ({
  open: false,
  loading: false,

  setOpen(open) {
    set({ open });
  },

  async load() {
    set({ loading: true, error: undefined });
    const result = await window.radian.login.providers().catch((error: unknown) => ({
      ok: false as const,
      error: { code: "INTERNAL", message: error instanceof Error ? error.message : String(error) },
    }));
    set(result.ok ? { providers: result.data, loading: false } : { error: result.error.message, loading: false });
  },
}));
