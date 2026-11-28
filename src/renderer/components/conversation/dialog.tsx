import { IconPuzzle } from "@tabler/icons-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { UiAnswer, UiDialog } from "../../../shared/contracts";
import { Button } from "@/components/ui/button";
import { useAgents } from "@/stores/agents";

/** Seconds left until pi stops waiting, ticking once a second. */
function useSecondsLeft(deadline?: number): number | undefined {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (deadline === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  return deadline === undefined ? undefined : Math.max(0, Math.ceil((deadline - now) / 1000));
}

const optionClass =
  "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13.5px] outline-none data-active:bg-muted";

function SelectBody({ dialog, answer }: { dialog: Extract<UiDialog, { method: "select" }>; answer: (a: UiAnswer) => void }) {
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => list.current?.focus(), []);
  function onKeyDown(event: KeyboardEvent) {
    const n = dialog.options.length;
    const digit = Number(event.key);
    if (event.key === "ArrowDown") setActive((i) => (i + 1) % n);
    else if (event.key === "ArrowUp") setActive((i) => (i - 1 + n) % n);
    else if (event.key === "Enter") answer({ value: dialog.options[active] });
    else if (Number.isInteger(digit) && digit >= 1 && digit <= Math.min(n, 9)) answer({ value: dialog.options[digit - 1] });
    else return;
    event.preventDefault();
  }
  return (
    <div ref={list} tabIndex={0} role="listbox" onKeyDown={onKeyDown} className="-mx-1 max-h-[40vh] overflow-y-auto outline-none">
      {dialog.options.map((option, i) => (
        <button
          key={`${i}:${option}`}
          type="button"
          role="option"
          aria-selected={i === active}
          data-active={i === active ? "" : undefined}
          className={optionClass}
          onMouseEnter={() => setActive(i)}
          onFocus={() => setActive(i)}
          onClick={() => answer({ value: option })}
        >
          <span className="w-4 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums">{i < 9 ? i + 1 : ""}</span>
          <span className="min-w-0 flex-1 break-words">{option}</span>
        </button>
      ))}
    </div>
  );
}

function TextBody({
  dialog,
  answer,
}: {
  dialog: Extract<UiDialog, { method: "input" | "editor" }>;
  answer: (a: UiAnswer) => void;
}) {
  const multiline = dialog.method === "editor";
  const [text, setText] = useState(dialog.method === "editor" ? (dialog.prefill ?? "") : "");
  function onKeyDown(event: KeyboardEvent) {
    // Single-line input submits on Enter; the editor keeps Enter for new lines and submits on ⌘/Ctrl+Enter.
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (multiline && !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    answer({ value: text });
  }
  const field = "w-full rounded-lg border border-border bg-background px-3 text-[13.5px] outline-none focus:border-input";
  return (
    <div className="flex flex-col gap-2">
      {multiline ? (
        <textarea
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={6}
          className={`${field} max-h-80 resize-none py-2 font-mono text-[12.5px] leading-relaxed field-sizing-content`}
        />
      ) : (
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={dialog.method === "input" ? dialog.placeholder : undefined}
          className={`${field} h-9 placeholder:text-muted-foreground`}
        />
      )}
      <div className="flex justify-end">
        <Button size="sm" onClick={() => answer({ value: text })}>
          Submit
          <kbd className="ml-1 text-[11px] opacity-70">{multiline ? "⌘↵" : "↵"}</kbd>
        </Button>
      </div>
    </div>
  );
}

function ConfirmBody({ answer }: { answer: (a: UiAnswer) => void }) {
  return (
    <div className="flex justify-end gap-2">
      <Button size="sm" variant="outline" onClick={() => answer({ confirmed: false })}>
        No
      </Button>
      <Button size="sm" autoFocus onClick={() => answer({ confirmed: true })}>
        Yes
      </Button>
    </div>
  );
}

/**
 * The oldest dialog an extension is waiting on, docked above the composer like a permission prompt
 * in Claude Code. The composer stays usable: pi cannot always tell Radian that a dialog stopped
 * waiting, so a stale card must never lock the user out. Esc dismisses it, which pi treats as cancelled.
 */
export function DialogCard({ agentId, dialogs }: { agentId: string; dialogs: UiDialog[] }) {
  const answerDialog = useAgents((s) => s.answerDialog);
  const dialog = dialogs[0];
  const [sending, setSending] = useState<string>();
  const secondsLeft = useSecondsLeft(dialog.deadline);

  function answer(value: UiAnswer) {
    if (sending === dialog.id) return;
    setSending(dialog.id);
    void answerDialog(agentId, dialog.id, value).finally(() =>
      setSending((current) => (current === dialog.id ? undefined : current)),
    );
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      answer({ cancelled: true });
    }
  }

  return (
    <div
      onKeyDown={onKeyDown}
      aria-busy={sending === dialog.id}
      className="flex flex-col gap-3 rounded-2xl border border-input bg-panel p-4 shadow-sm aria-busy:pointer-events-none aria-busy:opacity-60"
    >
      <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
        <IconPuzzle className="size-3.5" />
        <span>Extension</span>
        {dialogs.length > 1 && <span>· 1 of {dialogs.length}</span>}
        <span className="flex-1" />
        {secondsLeft !== undefined && <span className="tabular-nums">{secondsLeft}s left</span>}
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-[14px] font-medium break-words">{dialog.title}</p>
        {dialog.method === "confirm" && dialog.message && (
          <p className="text-[13.5px] whitespace-pre-wrap text-muted-foreground">{dialog.message}</p>
        )}
      </div>
      {/* Keyed by id so the next dialog starts with fresh input and focus. */}
      {dialog.method === "select" && <SelectBody key={dialog.id} dialog={dialog} answer={answer} />}
      {(dialog.method === "input" || dialog.method === "editor") && <TextBody key={dialog.id} dialog={dialog} answer={answer} />}
      {dialog.method === "confirm" && <ConfirmBody key={dialog.id} answer={answer} />}
      <div className="-mt-1 flex items-center justify-between text-[12px] text-muted-foreground">
        <span>Esc to dismiss</span>
        <button type="button" className="rounded px-1 hover:text-foreground" onClick={() => answer({ cancelled: true })}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
