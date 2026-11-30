import { IconChevronDown } from "@tabler/icons-react";
import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import type { AgentView } from "@/agents/reduce";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { newSessionModel, useAgents } from "@/stores/agents";
import { useLogin } from "@/stores/login";

// Model and thinking pickers under the composer. They open from a click or from `/model` and
// `/thinking`, so whether one is open lives in the store.

const pickerClass =
  "flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground data-popup-open:bg-muted";

export function ModelPicker({ view }: { view: AgentView }) {
  const { choices, loadChoices, setModel, pickerOpen, openPicker } = useAgents();
  const agentId = view.agentId;
  const current = choices[view.agentId];
  const key = view.model ? `${view.model.provider}/${view.model.id}` : "";
  const providers = [...new Set(current?.models.map((m) => m.provider) ?? [])];
  const open = pickerOpen === "model";
  // Loaded on every opening, whether by a click or by `/model`.
  useEffect(() => {
    if (open) void loadChoices(agentId);
  }, [open, agentId, loadChoices]);
  return (
    <DropdownMenu open={open} onOpenChange={(next) => openPicker(next ? "model" : undefined)}>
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

export function ThinkingPicker({ view }: { view: AgentView }) {
  const { choices, loadChoices, setThinkingLevel, pickerOpen, openPicker } = useAgents();
  const levels = choices[view.agentId]?.thinkingLevels ?? [];
  const open = pickerOpen === "thinking";
  useEffect(() => {
    if (open) void loadChoices(view.agentId);
  }, [open, view.agentId, loadChoices]);
  if (!view.model?.reasoning) return null;
  return (
    <DropdownMenu open={open} onOpenChange={(next) => openPicker(next ? "thinking" : undefined)}>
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

/** The New screen's model: pi's default from its settings until the user picks another. */
export function StartupModelPicker() {
  const { startupModels, loadStartupCatalog, chooseModel, pickerOpen, openPicker } = useAgents();
  const { wanted, model } = useAgents(useShallow(newSessionModel));
  const key = model ? `${model.provider}/${model.id}` : "";
  const providers = [...new Set(startupModels?.map((m) => m.provider) ?? [])];
  const open = pickerOpen === "model";
  useEffect(() => {
    if (open) void loadStartupCatalog();
  }, [open, loadStartupCatalog]);
  return (
    <DropdownMenu open={open} onOpenChange={(next) => openPicker(next ? "model" : undefined)}>
      <DropdownMenuTrigger className={pickerClass}>
        {model?.name ?? wanted?.id ?? "Default model"}
        <IconChevronDown className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-64 overflow-y-auto">
        {!startupModels && <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading models…</p>}
        <DropdownMenuRadioGroup
          value={key}
          onValueChange={(value: string) => {
            const picked = startupModels?.find((m) => `${m.provider}/${m.id}` === value);
            if (picked) chooseModel(picked.provider, picked.id);
          }}
        >
          {providers.map((provider) => (
            <DropdownMenuGroup key={provider}>
              <DropdownMenuLabel>{provider}</DropdownMenuLabel>
              {startupModels
                ?.filter((m) => m.provider === provider)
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

export function StartupThinkingPicker() {
  const { chooseThinking, pickerOpen, openPicker } = useAgents();
  const { model, thinkingLevel } = useAgents(useShallow(newSessionModel));
  if (!model?.reasoning) return null;
  return (
    <DropdownMenu open={pickerOpen === "thinking"} onOpenChange={(open) => openPicker(open ? "thinking" : undefined)}>
      <DropdownMenuTrigger className={pickerClass}>
        Thinking: {thinkingLevel ?? "default"}
        <IconChevronDown className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={thinkingLevel ?? ""} onValueChange={(level: string) => chooseThinking(level)}>
          {model.thinkingLevels.map((level) => (
            <DropdownMenuRadioItem key={level} value={level}>
              {level}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
