import type { RadianApi } from "../../shared/contracts";

type TerminalCommand = "create" | "write" | "resize" | "close";
type TerminalInput<Command extends TerminalCommand> = Parameters<RadianApi["terminals"][Command]>[0];

const MAX_INPUT_BYTES = 64 * 1024;

export function readTerminalObject(input: unknown, command: string, ...fields: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error(`${command} command input must be an object`);
  const keys = Reflect.ownKeys(input);
  if (keys.length !== fields.length || fields.some((field) => !Object.hasOwn(input, field)))
    throw new Error(`${command} command input contains missing or unexpected fields`);
  return input as Record<string, unknown>;
}

function readTerminalId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("A terminal ID is required");
  return value;
}

export function readSize(value: unknown, field: "cols" | "rows"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 500)
    throw new Error(`"${field}" must be an integer between 1 and 500`);
  return value;
}

export const terminalInput = {
  create(input: unknown): TerminalInput<"create"> {
    const { cwd, cols, rows } = readTerminalObject(input, "Terminal", "cwd", "cols", "rows");
    if (typeof cwd !== "string" || !cwd.trim()) throw new Error('"cwd" must be a non-empty string');
    return { cwd, cols: readSize(cols, "cols"), rows: readSize(rows, "rows") };
  },
  write(input: unknown, command = "Terminal"): TerminalInput<"write"> {
    const { terminalId, data } = readTerminalObject(input, command, "terminalId", "data");
    if (typeof data !== "string" || Buffer.byteLength(data, "utf8") > MAX_INPUT_BYTES)
      throw new Error("Terminal input must be a string of at most 64 KiB");
    return { terminalId: readTerminalId(terminalId), data };
  },
  resize(input: unknown, command = "Terminal"): TerminalInput<"resize"> {
    const { terminalId, cols, rows } = readTerminalObject(input, command, "terminalId", "cols", "rows");
    return { terminalId: readTerminalId(terminalId), cols: readSize(cols, "cols"), rows: readSize(rows, "rows") };
  },
  close(input: unknown, command = "Terminal"): TerminalInput<"close"> {
    const { terminalId } = readTerminalObject(input, command, "terminalId");
    return { terminalId: readTerminalId(terminalId) };
  },
};
