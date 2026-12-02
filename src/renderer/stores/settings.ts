import { create } from "zustand";
import type { AutoCompactSetting } from "../../shared/contracts";

interface SettingsState {
  autoCompact?: AutoCompactSetting;
  load(): Promise<void>;
  /** Resolves to the failure message, if any. */
  setAutoCompact(setting: AutoCompactSetting): Promise<string | undefined>;
}

export const useSettings = create<SettingsState>((set) => ({
  async load() {
    const result = await window.radian.settings.autoCompact();
    if (result.ok) set({ autoCompact: result.data });
  },
  async setAutoCompact(setting) {
    try {
      const result = await window.radian.settings.setAutoCompact(setting);
      if (!result.ok) return result.error.message;
      set({ autoCompact: setting });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  },
}));
