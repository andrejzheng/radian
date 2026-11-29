import type { RadianApi } from "../../shared/contracts";

type LoginInput<Command extends "start" | "write" | "resize" | "stop"> = Parameters<RadianApi["login"][Command]>[0];

const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_INPUT_BYTES = 64 * 1024;

function readObject(input: unknown, ...fields: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Login command input must be an object");
  const keys = Reflect.ownKeys(input);
  if (keys.length !== fields.length || fields.some((field) => !Object.hasOwn(input, field)))
    throw new Error("Login command input contains missing or unexpected fields");
  return input as Record<string, unknown>;
}

function readTerminalId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("A terminal ID is required");
  return value;
}

function readSize(value: unknown, field: "cols" | "rows"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 500)
    throw new Error(`"${field}" must be an integer between 1 and 500`);
  return value;
}

export const loginInput = {
  providers(input: unknown): void {
    if (input !== undefined) throw new Error("Listing login providers does not take any input");
  },
  start(input: unknown): LoginInput<"start"> {
    const { provider, method, cols, rows } = readObject(input, "provider", "method", "cols", "rows");
    if (typeof provider !== "string" || !PROVIDER_ID.test(provider)) throw new Error("Invalid login provider ID");
    if (method !== "account" && method !== "noBrowser" && method !== "apiKey")
      throw new Error('Login method must be "account", "noBrowser" or "apiKey"');
    return { provider, method, cols: readSize(cols, "cols"), rows: readSize(rows, "rows") };
  },
  write(input: unknown): LoginInput<"write"> {
    const { terminalId, data } = readObject(input, "terminalId", "data");
    if (typeof data !== "string" || Buffer.byteLength(data, "utf8") > MAX_INPUT_BYTES)
      throw new Error("Terminal input must be a string of at most 64 KiB");
    return { terminalId: readTerminalId(terminalId), data };
  },
  resize(input: unknown): LoginInput<"resize"> {
    const { terminalId, cols, rows } = readObject(input, "terminalId", "cols", "rows");
    return { terminalId: readTerminalId(terminalId), cols: readSize(cols, "cols"), rows: readSize(rows, "rows") };
  },
  stop(input: unknown): LoginInput<"stop"> {
    const { terminalId } = readObject(input, "terminalId");
    return { terminalId: readTerminalId(terminalId) };
  },
};
