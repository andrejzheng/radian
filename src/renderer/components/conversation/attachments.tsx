import { IconX } from "@tabler/icons-react";
import type { Attachment } from "@/stores/agents";

/** Thumbnails of images attached to the draft, inside the composer box. */
export function Attachments({
  attachments,
  onRemove,
  warning,
}: {
  attachments: Attachment[];
  onRemove: (id: string) => void;
  /** Shown when the current model cannot read images. */
  warning?: string;
}) {
  if (!attachments.length) return null;
  return (
    <div className="flex flex-col gap-2 px-3 pt-3">
      <div className="flex flex-wrap gap-2">
        {attachments.map((a) => (
          <div key={a.id} className="group relative size-16 overflow-hidden rounded-lg border border-border bg-muted">
            <img src={`data:${a.mimeType};base64,${a.data}`} alt={a.name} title={a.name} className="size-full object-cover" />
            <button
              type="button"
              aria-label={`Remove ${a.name || "image"}`}
              onClick={() => onRemove(a.id)}
              className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-background/90 text-foreground opacity-0 shadow-sm group-hover:opacity-100 focus-visible:opacity-100"
            >
              <IconX className="size-3" />
            </button>
          </div>
        ))}
      </div>
      {warning && <p className="text-[12px] text-warning">{warning}</p>}
    </div>
  );
}
