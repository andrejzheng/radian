import { describe, expect, it, vi } from "vitest";
import registerBridge from "./radian-bridge.js";

function setup() {
  const registerCommand = vi.fn<(name: string, command: {
    description: string;
    handler(args: string, ctx: { navigateTree: typeof navigateTree; ui: { setStatus: typeof setStatus } }): Promise<void>;
  }) => void>();
  const navigateTree = vi.fn<(id: string, options: {
    summarize?: boolean; customInstructions?: string;
  }) => Promise<{ cancelled: boolean }>>().mockResolvedValue({ cancelled: false });
  const setStatus = vi.fn<(key: string, text?: string) => void>();
  registerBridge({ registerCommand });
  const [name, command] = registerCommand.mock.calls[0];
  return { registerCommand, name, command, navigateTree, setStatus,
    run: (args: string) => command.handler(args, { navigateTree, ui: { setStatus } }) };
}

describe("Radian pi bridge", () => {
  it("registers the internal command and passes the decoded arguments to pi", async () => {
    const { registerCommand, name, command, navigateTree, setStatus, run } = setup();
    expect(registerCommand).toHaveBeenCalledOnce();
    expect(name).toBe("radian-navigate");
    expect(command.description).toMatch(/Radian internal use/);
    const instructions = 'Keep "step 1"\nKeep step 2';
    await run(JSON.stringify({ targetId: "entry", summarize: true, instructions }));
    expect(navigateTree).toHaveBeenCalledExactlyOnceWith("entry", { summarize: true, customInstructions: instructions });
    expect(setStatus.mock.calls).toEqual([
      ["radian-bridge", JSON.stringify({ status: "ok" })],
      ["radian-bridge", undefined],
    ]);
  });

  it("reports cancellation and clears the status after it", async () => {
    const { navigateTree, setStatus, run } = setup();
    navigateTree.mockResolvedValueOnce({ cancelled: true });
    await run(JSON.stringify({ targetId: "entry", instructions: " \n" }));
    expect(navigateTree).toHaveBeenCalledExactlyOnceWith("entry", { summarize: undefined, customInstructions: undefined });
    expect(setStatus.mock.calls).toEqual([
      ["radian-bridge", JSON.stringify({ status: "cancelled" })],
      ["radian-bridge", undefined],
    ]);
  });

  it.each(["not JSON", "null", '{"targetId":""}', '{"targetId":"entry","summarize":"true"}'])(
    "reports invalid arguments without asking pi to switch (%s)", async (args) => {
      const { navigateTree, setStatus, run } = setup();
      await run(args);
      expect(navigateTree).not.toHaveBeenCalled();
      expect(setStatus.mock.calls).toEqual([
        ["radian-bridge", expect.stringContaining('"status":"error"')],
        ["radian-bridge", undefined],
      ]);
    },
  );
});
