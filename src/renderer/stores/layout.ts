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
  /** Session info: docked beside the conversation, or a card over it while the side pane is open. */
  info: boolean;
  /** Which session-info sections are expanded, per presentation ("dock:context", "card:usage"). */
  folds: Record<string, boolean>;
  toggleSidebar(): void;
  toggleSide(): void;
  showSide(): void;
  toggleSideExpanded(): void;
  setSideWidth(width: number): void;
  showView(view: MainView): void;
  toggleInfo(): void;
  setInfo(open: boolean): void;
  setFold(key: string, open: boolean): void;
}

export const useLayout = create<LayoutState>((set) => ({
  sidebar: true,
  side: false,
  sideExpanded: false,
  sideWidth: rememberedWidth(),
  view: "chat",
  info: false,
  // As in Claude Code: the card shows the context breakdown, the dock keeps it to one line.
  folds: { "card:context": true },
  toggleSidebar: () => set((s) => ({ sidebar: !s.sidebar })),
  // Closing leaves the expanded state behind, so the pane reopens beside the conversation.
  // Opening closes docked session info rather than turning it into a card that takes focus.
  toggleSide: () => set((s) => ({ side: !s.side, sideExpanded: false, info: false })),
  showSide: () => set((s) => (s.side ? {} : { side: true, info: false })),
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
  toggleInfo: () => set((s) => ({ info: !s.info })),
  setInfo: (info) => set({ info }),
  setFold: (key, open) => set((s) => ({ folds: { ...s.folds, [key]: open } })),
}));
