import { create } from "zustand";

interface LayoutState {
  sidebar: boolean;
  inspector: boolean;
  toggleSidebar(): void;
  toggleInspector(): void;
}

export const useLayout = create<LayoutState>((set) => ({
  sidebar: true,
  inspector: true,
  toggleSidebar: () => set((s) => ({ sidebar: !s.sidebar })),
  toggleInspector: () => set((s) => ({ inspector: !s.inspector })),
}));
