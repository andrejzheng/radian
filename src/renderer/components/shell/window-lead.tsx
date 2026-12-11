import { IconLayoutSidebar } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { useLayout } from "@/stores/layout";

/** Which title bar starts the window: the sidebar's while it is open, else the leftmost header. */
export type LeadOwner = "sidebar" | "extensions" | "side" | "conversation";

export function useLeadOwner(): LeadOwner {
  return useLayout((s) =>
    s.sidebar ? "sidebar" : s.view === "extensions" ? "extensions" : s.side && s.sideExpanded ? "side" : "conversation",
  );
}

/**
 * The start of the window's title bar: room for the macOS traffic lights, then the sidebar toggle.
 * Only the header that starts the window renders it, so it is ordinary content of a drag-region
 * header. In the sidebar's row the toggle sits at the row's right end, clear of the lights; with
 * the sidebar closed it follows the lights. On Windows and Linux the window controls are on the
 * right, so there is nothing to clear here.
 */
export function WindowLead({ fill = false }: { fill?: boolean }) {
  const toggleSidebar = useLayout((s) => s.toggleSidebar);
  return (
    <div className={fill ? "flex flex-1 items-center" : "flex shrink-0 items-center"}>
      {/* The lights sit at x=16 (trafficLightPosition in main.ts) and end near x=68. */}
      {window.radian.platform === "darwin" && <div className="w-[68px]" />}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Toggle sidebar"
        title="Toggle sidebar"
        // In the sidebar's row it sits at the right end; after the lights it keeps 8px of extra room.
        className={fill ? "ml-auto" : "ml-2"}
        onClick={toggleSidebar}
      >
        <IconLayoutSidebar />
      </Button>
    </div>
  );
}
