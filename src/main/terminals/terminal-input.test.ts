import { describe, expect, it } from "vitest";
import { terminalInput } from "./terminal-input";

const input = { cwd: "/project", cols: 1, rows: 500 };

describe("shell terminal IPC input", () => {
  it("accepts only the expected command shapes", () => {
    expect(terminalInput.create(input)).toStrictEqual(input);
    expect(terminalInput.resize({ terminalId: "id", cols: 500, rows: 1 }))
      .toStrictEqual({ terminalId: "id", cols: 500, rows: 1 });
    expect(terminalInput.close({ terminalId: "id" })).toStrictEqual({ terminalId: "id" });
    expect(() => terminalInput.create({ ...input, shell: "sh" })).toThrow("unexpected fields");
    expect(() => terminalInput.create(Object.create(input))).toThrow("missing");
    expect(() => terminalInput.create({ ...input, [Symbol()]: true })).toThrow("unexpected fields");
    expect(() => terminalInput.write({ terminalId: "id" })).toThrow("missing");
    expect(() => terminalInput.resize([])).toThrow("an object");
    expect(() => terminalInput.close({ terminalId: "id", force: true })).toThrow("unexpected fields");
    expect(() => terminalInput.close({ terminalId: " " })).toThrow("terminal ID");
  });

  it.each(["", "  ", null, 42])("rejects invalid cwd %j", (cwd) => {
    expect(() => terminalInput.create({ ...input, cwd })).toThrow('"cwd"');
  });

  it.each([0, 501, 1.5, NaN, Infinity, "80", null])("rejects invalid dimensions %j", (size) => {
    expect(() => terminalInput.create({ ...input, cols: size })).toThrow('"cols"');
    expect(() => terminalInput.resize({ terminalId: "id", cols: 80, rows: size })).toThrow('"rows"');
  });

  it("limits writes to 64 KiB of UTF-8 while accepting control characters", () => {
    const data = "é".repeat(32 * 1024);
    expect(terminalInput.write({ terminalId: "id", data })).toStrictEqual({ terminalId: "id", data });
    expect(terminalInput.write({ terminalId: "id", data: "\x03\r" }).data).toBe("\x03\r");
    expect(() => terminalInput.write({ terminalId: "id", data: `${data}a` })).toThrow("64 KiB");
    expect(() => terminalInput.write({ terminalId: "id", data: 1 })).toThrow("64 KiB");
  });
});
