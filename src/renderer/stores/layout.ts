import { create } from "zustand";

/** What the middle column shows. */
export type MainView = "chat" | "extensions";

const WIDTH_KEY = "radian.sideWidth";
export const MIN_SIDE_WIDTH = 260;
const DEFAULT_WIDTH = 520;

function rememberedWidth(): number {
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(saved) && saved >= MIN_SIDE_WIDTH ? saved : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

interface LayoutState {
  sidebar: boolean;
  /** Whether the side pane (the terminal's tabs, as Claude Code's side pane) is open. */
  side: boolean;
  /** The side pane fills the space beside the sidebar, covering the conversation. */
  sideExpanded: boolean;
  sideWidth: number;
  view: MainView;
  toggleSidebar(): void;
  toggleSide(): void;
  showSide(): void;
  toggleSideExpanded(): void;
  setSideWidth(width: number): void;
  showView(view: MainView): void;
}

export const useLayout = create<LayoutState>((set, get) => ({
  sidebar: true,
  side: false,
  sideExpanded: false,
  sideWidth: rememberedWidth(),
  view: "chat",
  toggleSidebar: () => set((s) => ({ sidebar: !s.sidebar })),
  // Closing leaves the expanded state behind, so the pane reopens beside the conversation.
  toggleSide: () => set((s) => ({ side: !s.side, sideExpanded: false })),
  showSide: () => set({ side: true }),
  toggleSideExpanded: () => set((s) => ({ sideExpanded: !s.sideExpanded })),
  setSideWidth: (width) => {
    set({ sideWidth: width });
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // Not remembered; the default applies next time.
    }
  },
  showView: (view) => set({ view }),
}));
