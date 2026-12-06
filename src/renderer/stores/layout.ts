import { create } from "zustand";

/** What the middle column shows. */
export type MainView = "chat" | "extensions";

interface LayoutState {
  sidebar: boolean;
  inspector: boolean;
  view: MainView;
  toggleSidebar(): void;
  toggleInspector(): void;
  showView(view: MainView): void;
}

export const useLayout = create<LayoutState>((set) => ({
  sidebar: true,
  inspector: true,
  view: "chat",
  toggleSidebar: () => set((s) => ({ sidebar: !s.sidebar })),
  toggleInspector: () => set((s) => ({ inspector: !s.inspector })),
  showView: (view) => set({ view }),
}));
