import type { RadianApi } from "../../shared/contracts";
import { readSize, readTerminalObject, terminalInput } from "../terminals/terminal-input";

type StartInput = Parameters<RadianApi["login"]["start"]>[0];

const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const loginInput = {
  providers(input: unknown): void {
    if (input !== undefined) throw new Error("Listing login providers does not take any input");
  },
  start(input: unknown): StartInput {
    const { provider, method, cols, rows } = readTerminalObject(input, "Login", "provider", "method", "cols", "rows");
    if (typeof provider !== "string" || !PROVIDER_ID.test(provider)) throw new Error("Invalid login provider ID");
    if (method !== "account" && method !== "noBrowser" && method !== "apiKey")
      throw new Error('Login method must be "account", "noBrowser" or "apiKey"');
    return { provider, method, cols: readSize(cols, "cols"), rows: readSize(rows, "rows") };
  },
  write: (input: unknown) => terminalInput.write(input, "Login"),
  resize: (input: unknown) => terminalInput.resize(input, "Login"),
  stop: (input: unknown) => terminalInput.close(input, "Login"),
};
