import { IconArrowUp, IconChevronDown, IconLoader2, IconPencil, IconPhoto, IconPlayerStopFilled } from "@tabler/icons-react";
import { useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import type { AgentView } from "@/agents/reduce";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuItem,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLogin } from "@/stores/login";
import { useAgents, type Attachment } from "@/stores/agents";
import { PROMPT_IMAGE_TYPES, type UiWidget } from "../../../shared/contracts";
import { Attachments } from "./attachments";
import { QueuedMessages } from "./queue";
import { DialogCard } from "./dialog";

/** Stable empty list, so the selector does not return a new array every render. */
const NO_ATTACHMENTS: Attachment[] = [];

const pickerClass =
  "flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground data-popup-open:bg-muted";

function ModelPicker({ view }: { view: AgentView }) {
  const { choices, loadChoices, setModel } = useAgents();
  const agentId = view.agentId;
  const current = choices[view.agentId];
  const key = view.model ? `${view.model.provider}/${view.model.id}` : "";
  const providers = [...new Set(current?.models.map((m) => m.provider) ?? [])];
  return (
    <DropdownMenu onOpenChange={(open) => open && void loadChoices(agentId)}>
      <DropdownMenuTrigger className={pickerClass}>
        {view.model?.name ?? "No model"}
        <IconChevronDown className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-64 overflow-y-auto">
        {!current && <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading models…</p>}
        <DropdownMenuRadioGroup
          value={key}
          onValueChange={(value: string) => {
            const model = current?.models.find((m) => `${m.provider}/${m.id}` === value);
            if (model) void setModel(agentId, model.provider, model.id);
          }}
        >
          {providers.map((provider) => (
            <DropdownMenuGroup key={provider}>
              <DropdownMenuLabel>{provider}</DropdownMenuLabel>
              {current?.models
                .filter((m) => m.provider === provider)
                .map((m) => (
                  <DropdownMenuRadioItem key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>
                    {m.name}
                  </DropdownMenuRadioItem>
                ))}
            </DropdownMenuGroup>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => useLogin.getState().setOpen(true)}>Sign in to a provider…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ThinkingPicker({ view }: { view: AgentView }) {
  const { choices, loadChoices, setThinkingLevel } = useAgents();
  const levels = choices[view.agentId]?.thinkingLevels ?? [];
  if (!view.model?.reasoning) return null;
  return (
    <DropdownMenu onOpenChange={(open) => open && void loadChoices(view.agentId)}>
      <DropdownMenuTrigger className={pickerClass}>
        Thinking: {view.thinkingLevel ?? "default"}
        <IconChevronDown className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup
          value={view.thinkingLevel ?? ""}
          onValueChange={(level: string) => void setThinkingLevel(view.agentId, level)}
        >
          {levels.map((level) => (
            <DropdownMenuRadioItem key={level} value={level}>
              {level}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** `ctx.ui.setWidget` text blocks, in the order extensions set them. */
function Widgets({ widgets, placement }: { widgets: Record<string, UiWidget>; placement: UiWidget["placement"] }) {
  const shown = Object.entries(widgets).filter(([, w]) => w.placement === placement && w.lines.length > 0);
  if (!shown.length) return null;
  return (
    <div className={`flex flex-col gap-1.5 px-1 ${placement === "aboveEditor" ? "pb-2" : "pt-2"}`}>
      {shown.map(([key, w]) => (
        <pre key={key} className="overflow-x-auto font-mono text-[12px] leading-relaxed whitespace-pre text-muted-foreground">
          {w.lines.join("\n")}
        </pre>
      ))}
    </div>
  );
}

function isFileDrag(event: DragEvent) {
  return Array.from(event.dataTransfer.types).includes("Files");
}

export function Composer({ view }: { view?: AgentView }) {
  const { prompt, abort, dequeue, setDraft, attach, detach, compact, cancelEdit } = useAgents();
  const editing = useAgents((s) => (view ? s.editing[view.agentId] : undefined));
  const text = useAgents((s) => (view ? (s.drafts[view.agentId] ?? "") : ""));
  const attachments = useAgents((s) => (view ? (s.attachments[view.agentId] ?? NO_ATTACHMENTS) : NO_ATTACHMENTS));
  const setText = (value: string) => view && setDraft(view.agentId, value);
  const [sendingFor, setSendingFor] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const sending = !!view && sendingFor === view.agentId;
  const running = view?.status === "running";
  const usable = !!view && view.status !== "exited" && view.status !== "starting" && view.compacting !== "manual";
  const statuses = Object.values(view?.ui.statuses ?? {}).filter(Boolean);
  const imagesBlocked = attachments.length > 0 && !!view?.model && !view.model.input.includes("image");
  const reading = useAgents((s) => (view ? (s.reading[view.agentId] ?? 0) : 0));
  const ready = (text.trim() !== "" || attachments.length > 0) && !imagesBlocked && reading === 0;

  async function send(behavior?: "steer" | "followUp") {
    const message = text.trim();
    if (!view || !ready || !usable || sending) return;
    const agentId = view.agentId;
    setSendingFor(agentId);
    // `/compact` is built into the pi terminal app, not RPC prompts; Radian runs it the same way.
    const compactCommand = /^\/compact(?:\s+([\s\S]*))?$/.exec(message);
    if (compactCommand && !attachments.length) {
      if (running) useAgents.setState({ error: "Wait for pi to finish before compacting." });
      else if (await compact(agentId, compactCommand[1]?.trim() || undefined)) {
        // The composer reopens before compact() resolves; keep anything typed since.
        if (useAgents.getState().drafts[agentId]?.trim() === message) setDraft(agentId, "");
      }
    } else {
      await prompt(agentId, message, behavior);
    }
    setSendingFor((current) => (current === agentId ? undefined : current));
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while an IME is composing (Chinese, Japanese, Korean input) confirms the candidate, not the message.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    // ⌥↵ queues for after the run, as in the pi terminal app.
    void send(event.altKey ? "followUp" : undefined);
  }

  function addFiles(files: File[]) {
    if (view && usable && files.length) void attach(view.agentId, files);
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    if (!files.length) return;
    event.preventDefault();
    addFiles(files);
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-6 pb-5">
      {(running || view?.compacting) && (
        <div className="flex items-center gap-2 px-1 pb-2 text-[12.5px] text-muted-foreground">
          <IconLoader2 className="size-3.5 animate-spin" />
          <span className="flex-1">{view?.compacting ? "Compacting context…" : "Working…"}</span>
          {running && <span className="text-[12px]">↵ steer · ⌥↵ after this run</span>}
        </div>
      )}
      {view && <QueuedMessages queue={view.queue} onEdit={() => void dequeue(view.agentId)} />}
      {view && editing && (
        <div className="flex items-center gap-2 px-1 pb-2 text-[12.5px] text-muted-foreground">
          <IconPencil className="size-3.5" />
          <span className="flex-1">Editing an earlier message. Sending it starts a new version; the current one stays.</span>
          <button
            type="button"
            className="rounded px-1 hover:text-foreground disabled:opacity-50"
            disabled={view.status !== "idle"}
            onClick={() => void cancelEdit(view.agentId)}
          >
            Cancel
          </button>
        </div>
      )}
      {view && view.ui.dialogs.length > 0 && (
        <div className="pb-2">
          <DialogCard agentId={view.agentId} dialogs={view.ui.dialogs} />
        </div>
      )}
      {view && <Widgets widgets={view.ui.widgets} placement="aboveEditor" />}
      <div
        className={`rounded-2xl border bg-panel shadow-sm focus-within:border-input ${dragging ? "border-ring" : "border-border"}`}
        onDragOver={(event) => {
          if (!usable || !isFileDrag(event)) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          setDragging(false);
          addFiles(Array.from(event.dataTransfer.files));
        }}
      >
        {view && (
          <Attachments
            attachments={attachments}
            onRemove={(id) => detach(view.agentId, id)}
            warning={imagesBlocked ? `${view.model?.name ?? "This model"} can't read images. Pick another model or remove them.` : undefined}
          />
        )}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          disabled={!usable}
          rows={2}
          placeholder={running ? "Steer pi while it works" : "Message pi"}
          className="block max-h-64 min-h-14 w-full resize-none bg-transparent px-4 pt-3 text-[14px] leading-relaxed outline-none field-sizing-content placeholder:text-muted-foreground disabled:cursor-not-allowed"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <input
            ref={fileInput}
            type="file"
            accept={PROMPT_IMAGE_TYPES.join(",")}
            multiple
            hidden
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Attach images"
            title="Attach images"
            disabled={!usable}
            onClick={() => fileInput.current?.click()}
          >
            <IconPhoto />
          </Button>
          {view && view.status !== "exited" && (
            <>
              <ModelPicker view={view} />
              <ThinkingPicker view={view} />
            </>
          )}
          <span className="flex-1" />
          {/* Stop stays available while a steering message is being written, while a send waits
              on pi (an extension command answers only when it finishes), and while pi compacts,
              however the compaction started. */}
          {(running || sending || !!view?.compacting) && view && (
            <Button
              size="icon-sm"
              variant={ready ? "secondary" : "default"}
              aria-label="Stop"
              className="rounded-full"
              onClick={() => void abort(view.agentId)}
            >
              <IconPlayerStopFilled />
            </Button>
          )}
          {((!running && !sending) || ready) && (
            <Button
              size="icon-sm"
              aria-label={running ? "Steer" : "Send"}
              className="rounded-full"
              disabled={!usable || !ready || sending}
              onClick={() => void send()}
            >
              <IconArrowUp />
            </Button>
          )}
        </div>
      </div>
      {view && <Widgets widgets={view.ui.widgets} placement="belowEditor" />}
      {statuses.length > 0 && (
        <p className="truncate px-1 pt-2 text-[12px] text-muted-foreground" title={statuses.join("\n")}>
          {statuses.join(" · ")}
        </p>
      )}
    </div>
  );
}
