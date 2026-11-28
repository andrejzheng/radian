import { IconArrowUp, IconChevronDown, IconLoader2, IconPlayerStopFilled } from "@tabler/icons-react";
import { useState, type KeyboardEvent } from "react";
import type { AgentView } from "@/agents/reduce";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAgents } from "@/stores/agents";
import type { UiWidget } from "../../../shared/contracts";
import { DialogCard } from "./dialog";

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

export function Composer({ view }: { view?: AgentView }) {
  const { prompt, abort, setDraft } = useAgents();
  const text = useAgents((s) => (view ? (s.drafts[view.agentId] ?? "") : ""));
  const setText = (value: string) => view && setDraft(view.agentId, value);
  const [sendingFor, setSendingFor] = useState<string>();
  const sending = !!view && sendingFor === view.agentId;
  const running = view?.status === "running";
  const usable = !!view && view.status !== "exited" && view.status !== "starting";
  const queued = (view?.queue.steering.length ?? 0) + (view?.queue.followUp.length ?? 0);
  const statuses = Object.values(view?.ui.statuses ?? {}).filter(Boolean);

  async function send() {
    const message = text.trim();
    if (!view || !message || !usable || sending) return;
    const agentId = view.agentId;
    setSendingFor(agentId);
    await prompt(agentId, message);
    setSendingFor((current) => (current === agentId ? undefined : current));
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while an IME is composing (Chinese, Japanese, Korean input) confirms the candidate, not the message.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-6 pb-5">
      {(running || queued > 0) && (
        <div className="flex items-center gap-2 px-1 pb-2 text-[12.5px] text-muted-foreground">
          {running && <IconLoader2 className="size-3.5 animate-spin" />}
          {running ? "Working…" : null}
          {queued > 0 && <span>{queued} queued</span>}
        </div>
      )}
      {view && view.ui.dialogs.length > 0 && (
        <div className="pb-2">
          <DialogCard agentId={view.agentId} dialogs={view.ui.dialogs} />
        </div>
      )}
      {view && <Widgets widgets={view.ui.widgets} placement="aboveEditor" />}
      <div className="rounded-2xl border border-border bg-panel shadow-sm focus-within:border-input">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={!usable}
          rows={2}
          placeholder={running ? "Steer pi while it works" : "Message pi"}
          className="block max-h-64 min-h-14 w-full resize-none bg-transparent px-4 pt-3 text-[14px] leading-relaxed outline-none field-sizing-content placeholder:text-muted-foreground disabled:cursor-not-allowed"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          {view && view.status !== "exited" && (
            <>
              <ModelPicker view={view} />
              <ThinkingPicker view={view} />
            </>
          )}
          <span className="flex-1" />
          {/* Stop stays available while a steering message is being written, and while a send waits
              on pi (an extension command answers only when it finishes). */}
          {(running || sending) && view && (
            <Button
              size="icon-sm"
              variant={text.trim() ? "secondary" : "default"}
              aria-label="Stop"
              className="rounded-full"
              onClick={() => void abort(view.agentId)}
            >
              <IconPlayerStopFilled />
            </Button>
          )}
          {((!running && !sending) || text.trim()) && (
            <Button
              size="icon-sm"
              aria-label={running ? "Steer" : "Send"}
              className="rounded-full"
              disabled={!usable || !text.trim() || sending}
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
