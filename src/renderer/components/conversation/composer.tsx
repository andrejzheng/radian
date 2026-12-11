import { IconArrowUp, IconLoader2, IconPencil, IconPhoto, IconPlayerStopFilled } from "@tabler/icons-react";
import { useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { BUILTIN_COMMANDS, parseSlash, type BuiltinName } from "@/agents/commands";
import type { AgentView } from "@/agents/reduce";
import { Button } from "@/components/ui/button";
import { usePi } from "@/stores/pi";
import { NEW_DRAFT, newSessionFolder, useAgents, type Attachment } from "@/stores/agents";
import { PROMPT_IMAGE_TYPES, type UiWidget } from "../../../shared/contracts";
import { Attachments } from "./attachments";
import { runBuiltin, useCommandMenu, usePiCommands } from "./command-menu";
import { useMentionMenu } from "./mention-menu";
import { QueuedMessages } from "./queue";
import { DialogCard } from "./dialog";
import { FolderPicker, WorktreeToggle } from "./folder-picker";
import { ModelPicker, StartupModelPicker, StartupThinkingPicker, ThinkingPicker } from "./pickers";

/** Stable empty list, so the selector does not return a new array every render. */
const NO_ATTACHMENTS: Attachment[] = [];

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
  const { prompt, abort, dequeue, setDraft, attach, detach, compact, cancelEdit, startSession, recoverFirstMessage } =
    useAgents();
  // With nothing open, the composer writes the New screen's first message.
  const piReady = usePi((s) => s.phase === "done" && s.status.state === "ready");
  const isNew = useAgents((s) => piReady && !view && !s.active && !s.opening);
  const draftKey = view?.agentId ?? (isNew ? NEW_DRAFT : undefined);
  const editing = useAgents((s) => (view ? s.editing[view.agentId] : undefined));
  const text = useAgents((s) => (draftKey ? (s.drafts[draftKey] ?? "") : ""));
  const attachments = useAgents((s) => (draftKey ? (s.attachments[draftKey] ?? NO_ATTACHMENTS) : NO_ATTACHMENTS));
  const setText = (value: string) => draftKey && setDraft(draftKey, value);
  const [sendingFor, setSendingFor] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState<number>();
  const sending = !!draftKey && sendingFor === draftKey;
  const running = view?.status === "running";
  // A session started from New takes nothing until its first message is through.
  const preparing = useAgents((s) => (view ? s.firstMessage[view.agentId] === "sending" : false));
  const usable =
    isNew ||
    (!!view && view.status !== "exited" && view.status !== "starting" && view.compacting !== "manual" && !preparing);
  const statuses = Object.values(view?.ui.statuses ?? {}).filter(Boolean);
  const imagesBlocked = attachments.length > 0 && !!view?.model && !view.model.input.includes("image");
  const reading = useAgents((s) => (draftKey ? (s.reading[draftKey] ?? 0) : 0));
  const ready = (text.trim() !== "" || attachments.length > 0) && !imagesBlocked && reading === 0;
  const piCommands = usePiCommands(view);
  const commandMenu = useCommandMenu({ text, view, onFill: setText, onRun: (name) => void runAndClear(name, "") });
  // `@` searches the folder pi works in; a No folder session has none until it starts.
  const newFolder = useAgents((s) => s.newFolder);
  const cwd = view?.cwd ?? (isNew ? (newSessionFolder(newFolder) ?? undefined) : undefined);
  const mentionMenu = useMentionMenu({
    text,
    caret,
    cwd,
    onReplace(start, end, value) {
      setText(text.slice(0, start) + value + text.slice(end));
      const at = start + value.length;
      // After React writes the new value, put the caret right after the mention.
      requestAnimationFrame(() => {
        textarea.current?.setSelectionRange(at, at);
        setCaret(at);
      });
    },
  });
  const menu = commandMenu.open ? commandMenu : mentionMenu;

  /** Runs a Radian built-in and clears the draft it came from, unless the user kept typing. */
  async function runAndClear(name: Exclude<BuiltinName, "compact">, args: string) {
    const key = draftKey;
    const before = text;
    if ((await runBuiltin(name, args, view)) && key && useAgents.getState().drafts[key] === before) setDraft(key, "");
  }

  async function send(behavior?: "steer" | "followUp") {
    const key = draftKey;
    if (!key || !ready || !usable || sending) return;
    // Taken before anything is awaited, so a second Enter cannot send the same message again.
    setSendingFor(key);
    try {
      await dispatch(text.trim(), behavior);
    } finally {
      setSendingFor((current) => (current === key ? undefined : current));
    }
  }

  async function dispatch(message: string, behavior?: "steer" | "followUp") {
    // Radian's built-ins run here; pi's own command of the same name, and anything else, goes to pi.
    const slash = attachments.length ? undefined : parseSlash(message);
    let known = piCommands;
    // A pasted `/name args` never opened the menu, so pi's list may not be loaded yet.
    if (slash && view && !useAgents.getState().commands[view.agentId]) {
      await useAgents.getState().loadCommands(view.agentId);
      known = useAgents.getState().commands[view.agentId] ?? [];
    }
    const local = slash && !known.some((c) => c.name === slash.name) ? BUILTIN_COMMANDS.find((c) => c.name === slash.name) : undefined;
    if (local && local.session && !view)
      return void useAgents.setState({ error: `/${local.name} needs a session. Send a message first.` });
    if (local && local.name !== "compact") return runAndClear(local.name, slash!.args);
    if (isNew) return sendFirst(message, behavior);
    if (!view) return;
    const agentId = view.agentId;
    // `/compact` is built into the pi terminal app, not RPC prompts; Radian runs it the same way.
    if (local?.name === "compact") {
      if (running) useAgents.setState({ error: "Wait for pi to finish before compacting." });
      else if (await compact(agentId, slash!.args || undefined)) {
        // The composer reopens before compact() resolves; keep anything typed since.
        if (useAgents.getState().drafts[agentId]?.trim() === message) setDraft(agentId, "");
      }
    } else {
      await prompt(agentId, message, behavior);
    }
  }

  /** The New screen's send: starts pi, then sends like any other message once it knows the model. */
  async function sendFirst(message: string, behavior?: "steer" | "followUp") {
    const agentId = await startSession();
    if (!agentId) return;
    // The model is only known now: what pi reported after applying a chosen one, else what it
    // started with. If it cannot read the images, the draft stays editable with the warning.
    const state = useAgents.getState();
    const model = state.choices[agentId]?.current ?? state.agents[agentId]?.model;
    if (attachments.length && model && !model.input.includes("image")) return recoverFirstMessage(agentId);
    if (!(await prompt(agentId, message, behavior))) recoverFirstMessage(agentId);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (menu.onKeyDown(event)) return;
    // Enter while an IME is composing (Chinese, Japanese, Korean input) confirms the candidate, not the message.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    // ⌥↵ queues for after the run, as in the pi terminal app.
    void send(event.altKey ? "followUp" : undefined);
  }

  function addFiles(files: File[]) {
    if (draftKey && usable && files.length) void attach(draftKey, files);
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
        className={`relative rounded-2xl border bg-panel shadow-sm focus-within:border-input ${dragging ? "border-ring" : "border-border"}`}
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
        {menu.list}
        {draftKey && (
          <Attachments
            attachments={attachments}
            onRemove={(id) => detach(draftKey, id)}
            warning={imagesBlocked ? `${view?.model?.name ?? "This model"} can't read images. Pick another model or remove them.` : undefined}
          />
        )}
        <textarea
          value={text}
          ref={textarea}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          disabled={!usable}
          {...menu.inputProps}
          rows={2}
          placeholder={running ? "Steer pi while it works" : isNew ? "Describe a task" : "Message pi"}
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
          {isNew && (
            <>
              <StartupModelPicker />
              <StartupThinkingPicker />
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
      {isNew && (
        <div className="flex items-center gap-1 px-1 pt-2">
          <FolderPicker />
          <WorktreeToggle />
        </div>
      )}
      {view && <Widgets widgets={view.ui.widgets} placement="belowEditor" />}
      {statuses.length > 0 && (
        <p className="truncate px-1 pt-2 text-[12px] text-muted-foreground" title={statuses.join("\n")}>
          {statuses.join(" · ")}
        </p>
      )}
    </div>
  );
}
