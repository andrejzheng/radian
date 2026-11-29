import { describe, expect, it } from "vitest";
import { loginInput } from "./login-input";

const start = { provider: "OpenAI_codex.example-1", method: "account", cols: 80, rows: 24 };

describe("login IPC input", () => {
  it("accepts provider IDs and terminal sizes at the limits", () => {
    const input = { ...start, provider: "a".repeat(64), method: "apiKey", cols: 1, rows: 500 };
    expect(loginInput.start(input)).toEqual(input);
    expect(loginInput.start(start)).toEqual(start);
    expect(loginInput.start({ ...start, method: "noBrowser" })).toEqual({ ...start, method: "noBrowser" });
    expect(loginInput.providers(undefined)).toBeUndefined();
  });

  it.each(["", "-flag", "_provider", ".provider", "a b", "a\nb", "a\n", "a/b", "a;echo", "中", "a".repeat(65), 42])(
    "rejects a provider ID outside the allowed format (%j)", (provider) => {
      expect(() => loginInput.start({ ...start, provider })).toThrow("Invalid login provider ID");
    },
  );

  it.each([null, "80", 0, 501, -1, 1.5, NaN, Infinity, undefined])("rejects invalid sizes (%j)", (size) => {
    expect(() => loginInput.start({ ...start, cols: size })).toThrow('"cols"');
    expect(() => loginInput.resize({ terminalId: "id", cols: 80, rows: size })).toThrow('"rows"');
  });

  it.each(["key", "--api-key", "--no-browser", "ACCOUNT", true, null, undefined])("rejects an unknown method (%j)", (method) => {
    expect(() => loginInput.start({ ...start, method })).toThrow("Login method");
  });

  it("accepts control input and enforces a 64 KiB UTF-8 limit", () => {
    const data = "é".repeat(32 * 1024);
    expect(loginInput.write({ terminalId: "id", data })).toEqual({ terminalId: "id", data });
    expect(loginInput.write({ terminalId: "id", data: "\x03\r" }).data).toBe("\x03\r");
    expect(() => loginInput.write({ terminalId: "id", data: `${data}a` })).toThrow("64 KiB");
    expect(() => loginInput.write({ terminalId: "id", data: 42 })).toThrow("64 KiB");
  });

  it("rejects missing and extra fields for every command", () => {
    expect(() => loginInput.providers({})).toThrow("does not take any input");
    expect(() => loginInput.start({ ...start, args: ["--other"] })).toThrow("unexpected fields");
    expect(() => loginInput.start({ ...start, [Symbol()]: true })).toThrow("unexpected fields");
    expect(() => loginInput.start(Object.create(start))).toThrow("missing");
    expect(() => loginInput.start([])).toThrow("an object");
    expect(() => loginInput.write({ terminalId: "id", data: "", command: "shell" })).toThrow("unexpected fields");
    expect(() => loginInput.resize({ terminalId: "id", cols: 80 })).toThrow("missing");
    expect(() => loginInput.stop({ terminalId: "id", force: true })).toThrow("unexpected fields");
    expect(() => loginInput.stop({ terminalId: " " })).toThrow("terminal ID");
    expect(() => loginInput.resize({ terminalId: 1, cols: 80, rows: 24 })).toThrow("terminal ID");
  });
});
