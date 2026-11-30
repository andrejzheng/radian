import type { PiCommand } from "../../shared/contracts";

export type BuiltinName = "compact" | "name" | "model" | "thinking" | "new" | "login";

export interface MenuCommand {
  name: string;
  description?: string;
  /** `radian` for the built-ins Radian runs itself; the rest come from pi's `get_commands`. */
  source: "radian" | PiCommand["source"];
}

interface Builtin extends MenuCommand {
  name: BuiltinName;
  source: "radian";
  /** Needs an open session (not offered on the New screen). */
  session: boolean;
  /** Picking it from the menu runs it at once; otherwise the menu fills in `/name ` for arguments. */
  immediate: boolean;
}

/**
 * pi's terminal built-ins (`/settings`, `/tree`, …) have no RPC form and would reach the model as
 * text (docs/rpc-commands.md#get_commands). Radian offers only those it can run itself.
 */
export const BUILTIN_COMMANDS: Builtin[] = [
  { name: "compact", description: "Compact the context, optionally with instructions", source: "radian", session: true, immediate: false },
  { name: "name", description: "Set the session name", source: "radian", session: true, immediate: false },
  { name: "model", description: "Select a model", source: "radian", session: false, immediate: true },
  { name: "thinking", description: "Set the thinking level", source: "radian", session: false, immediate: true },
  { name: "new", description: "Start a new session", source: "radian", session: true, immediate: true },
  { name: "login", description: "Sign in to a provider", source: "radian", session: false, immediate: true },
];

export function builtin(name: string, inSession: boolean): Builtin | undefined {
  return BUILTIN_COMMANDS.find((c) => c.name === name && (inSession || !c.session));
}

/** The command name being typed while the draft is a lone `/word`; undefined otherwise. */
export function slashQuery(text: string): string | undefined {
  return /^\/(\S*)$/.exec(text)?.[1];
}

/** A message that starts with `/name`, split into the name and what follows. */
export function parseSlash(message: string): { name: string; args: string } | undefined {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(message);
  return match ? { name: match[1], args: match[2]?.trim() ?? "" } : undefined;
}

/**
 * Built-ins first, then pi's commands; within that, names starting with the query before names
 * containing it. A pi command shadowing a built-in's name is pi's to run, so the built-in is dropped.
 */
export function matchCommands(builtins: MenuCommand[], piCommands: PiCommand[], query: string): MenuCommand[] {
  const q = query.toLowerCase();
  const taken = new Set(piCommands.map((c) => c.name));
  const all = [...builtins.filter((c) => !taken.has(c.name)), ...piCommands];
  const starts = all.filter((c) => c.name.toLowerCase().startsWith(q));
  const contains = all.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q));
  return [...starts, ...contains];
}
