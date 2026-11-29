import { IconArrowBackUp } from "@tabler/icons-react";
import type { AgentView } from "@/agents/reduce";

/**
 * Messages pi will deliver later: steering after the current tool calls, follow-ups when the run ends.
 * "Edit" takes them all back into the draft, like ⌥↑ in the pi terminal app.
 */
export function QueuedMessages({ queue, onEdit }: { queue: AgentView["queue"]; onEdit: () => void }) {
  const items = [
    ...queue.steering.map((text) => ({ text, label: "Steer" })),
    ...queue.followUp.map((text) => ({ text, label: "After this run" })),
  ];
  if (!items.length) return null;
  return (
    <div className="mb-2 flex flex-col gap-1 rounded-xl border border-border px-3 py-2">
      <div className="flex items-center text-[12px] text-muted-foreground">
        <span className="flex-1">Queued</span>
        <button
          type="button"
          onClick={onEdit}
          className="flex items-center gap-1 rounded px-1 hover:text-foreground"
          title="Take the queued messages back into the editor"
        >
          <IconArrowBackUp className="size-3.5" />
          Edit
        </button>
      </div>
      {/* Bounded so a long queue never pushes the composer and Stop out of the window. */}
      <div className="flex max-h-32 flex-col gap-1 overflow-y-auto">
        {items.map((item, i) => (
          <div key={i} className="flex items-baseline gap-2 text-[13px]">
            <span className="w-24 shrink-0 text-[12px] text-muted-foreground">{item.label}</span>
            <span className="min-w-0 flex-1 truncate" title={item.text}>{item.text || "(image)"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
