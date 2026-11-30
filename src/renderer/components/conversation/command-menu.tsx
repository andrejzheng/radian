import { useEffect, useState } from "react";
import { BUILTIN_COMMANDS, builtin, matchCommands, slashQuery, type BuiltinName, type MenuCommand } from "@/agents/commands";
import type { AgentView } from "@/agents/reduce";
import { newSessionModel, useAgents } from "@/stores/agents";
import { useLogin } from "@/stores/login";
import type { PiCommand } from "../../../shared/contracts";
import { useSuggestions } from "./suggestion-list";

const NO_COMMANDS: PiCommand[] = [];

const SOURCE_LABEL: Record<MenuCommand["source"], string> = {
  radian: "",
  extension: "extension",
  prompt: "prompt",
  skill: "skill",
};

/** pi's commands for the open session, or the ones a new session would get. */
export function usePiCommands(view: AgentView | undefined): PiCommand[] {
  return useAgents((s) => (view ? s.commands[view.agentId] : s.startupCommands) ?? NO_COMMANDS);
}

const fail = (error: string) => {
  useAgents.setState({ error });
  return false;
};

function findModel<M extends { provider: string; id: string; name: string }>(models: M[], wanted: string): M | undefined {
  const w = wanted.toLowerCase();
  return (
    models.find((m) => `${m.provider}/${m.id}`.toLowerCase() === w) ??
    models.find((m) => m.id.toLowerCase() === w) ??
    models.find((m) => m.name.toLowerCase() === w)
  );
}

/**
 * Runs one of Radian's built-in commands (all but `/compact`, which the composer runs like a send).
 * Resolves to whether it ran, so the composer can clear the draft.
 */
export async function runBuiltin(name: Exclude<BuiltinName, "compact">, args: string, view: AgentView | undefined): Promise<boolean> {
  const store = useAgents.getState();
  switch (name) {
    case "new":
      store.startNew();
      return true;
    case "login":
      useLogin.getState().setOpen(true);
      return true;
    case "name":
      if (!view) return fail("There is no session to name yet.");
      if (!args) return fail("Type the name after /name.");
      return store.setSessionName(view.agentId, args);
    case "model": {
      if (!args) {
        store.openPicker("model");
        return true;
      }
      if (view) {
        if (!store.choices[view.agentId]) await store.loadChoices(view.agentId);
        const model = findModel(useAgents.getState().choices[view.agentId]?.models ?? [], args);
        if (!model) return fail(`No model matches "${args}".`);
        await store.setModel(view.agentId, model.provider, model.id);
        return true;
      }
      if (!store.startupModels) await store.loadStartupCatalog();
      const model = findModel(useAgents.getState().startupModels ?? [], args);
      if (!model) return fail(`No model matches "${args}".`);
      store.chooseModel(model.provider, model.id);
      return true;
    }
    case "thinking": {
      let levels: string[];
      if (view) {
        if (!view.model?.reasoning) return fail(`${view.model?.name ?? "This model"} has no thinking levels.`);
        if (!store.choices[view.agentId]) await store.loadChoices(view.agentId);
        levels = useAgents.getState().choices[view.agentId]?.thinkingLevels ?? [];
      } else {
        const { model } = newSessionModel(store);
        if (!model?.reasoning) return fail(`${model?.name ?? "This model"} has no thinking levels.`);
        levels = model.thinkingLevels;
      }
      if (!args) {
        store.openPicker("thinking");
        return true;
      }
      const level = args.toLowerCase();
      if (!levels.includes(level)) return fail(`Thinking level must be one of: ${levels.join(", ")}.`);
      if (view) await store.setThinkingLevel(view.agentId, level);
      else store.chooseThinking(level);
      return true;
    }
  }
}

/**
 * The `/` menu: open while the draft is a lone `/word`, it lists Radian's built-ins and pi's
 * commands. ↑↓ move, Enter or Tab take one, Esc closes it until the draft stops being a `/word`.
 */
export function useCommandMenu({
  text,
  view,
  onFill,
  onRun,
}: {
  text: string;
  view: AgentView | undefined;
  /** Replace the draft with `/name ` so arguments can follow. */
  onFill: (text: string) => void;
  /** Run a built-in that needs no arguments. */
  onRun: (name: Exclude<BuiltinName, "compact">) => void;
}) {
  const query = slashQuery(text);
  const [dismissed, setDismissed] = useState(false);
  const piCommands = usePiCommands(view);
  const builtins = BUILTIN_COMMANDS.filter((c) => !!builtin(c.name, !!view));
  const commands = query === undefined || dismissed ? [] : matchCommands(builtins, piCommands, query);
  const items = commands.map((c) => ({ ...c, key: `${c.source}:${c.name}`, label: `/${c.name}`, detail: c.description, tag: SOURCE_LABEL[c.source] }));
  const typing = query !== undefined;

  useEffect(() => {
    if (!typing) setDismissed(false);
  }, [typing]);
  // Refreshed whenever the menu starts, so commands added with /reload or a new extension show up.
  const agentId = view?.agentId;
  useEffect(() => {
    if (!typing) return;
    const store = useAgents.getState();
    if (agentId) void store.loadCommands(agentId);
    else if (!store.startupCommands) void store.loadStartupCatalog();
  }, [typing, agentId]);

  function pick(item: MenuCommand) {
    const local = item.source === "radian" ? BUILTIN_COMMANDS.find((c) => c.name === item.name) : undefined;
    if (local?.immediate && local.name !== "compact") onRun(local.name);
    else onFill(`/${item.name} `);
  }

  return useSuggestions(items, pick, () => setDismissed(true), query);
}
