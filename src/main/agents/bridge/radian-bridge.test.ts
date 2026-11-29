import { describe, expect, it, vi } from "vitest";
import registerBridge from "./radian-bridge.js";

function setup() {
  interface Context {
    navigateTree?: typeof navigateTree;
    modelRegistry?: object;
    ui: { setStatus: typeof setStatus };
  }
  const registerCommand = vi.fn<(name: string, command: {
    description: string;
    handler(args: string, ctx: Context): Promise<void>;
  }) => void>();
  const navigateTree = vi.fn<(id: string, options: {
    summarize?: boolean; customInstructions?: string;
  }) => Promise<{ cancelled: boolean }>>().mockResolvedValue({ cancelled: false });
  const setStatus = vi.fn<(key: string, text?: string) => void>();
  registerBridge({ registerCommand });
  const [name, command] = registerCommand.mock.calls[0];
  const commands = new Map(registerCommand.mock.calls);
  return { registerCommand, name, command, navigateTree, setStatus,
    run: (args: string) => command.handler(args, { navigateTree, ui: { setStatus } }),
    runRegistryCommand: (name: string, modelRegistry: object) =>
      commands.get(name)!.handler("test-request", { modelRegistry, ui: { setStatus } }),
  };
}

describe("Radian pi bridge", () => {
  it("registers the internal command and passes the decoded arguments to pi", async () => {
    const { registerCommand, name, command, navigateTree, setStatus, run } = setup();
    expect(registerCommand.mock.calls.map(([name]) => name)).toEqual([
      "radian-navigate", "radian-providers", "radian-refresh-models",
    ]);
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

  it("lists all discoverable login methods, deduplicates providers and forwards only auth status", async () => {
    const { runRegistryCommand, setStatus } = setup();
    const providers = new Map([
      ["a", { name: "Zulu", auth: { oauth: {}, apiKey: { login() {} } }, configured: true, source: "stored" }],
      ["b", { name: "Alpha", auth: { apiKey: { login() {} } }, configured: false }],
      ["c", { name: "Bravo", auth: { oauth: {} }, configured: true, source: "environment" }],
      ["d", { name: "Charlie", auth: { apiKey: { name: "Environment" } }, configured: true }],
    ]);
    await runRegistryCommand("radian-providers", {
      getAll: () => ["a", "a", "c", "d", "missing"].map((provider) => ({ provider })),
      getRegisteredProviderIds: () => ["a", "b"],
      getProvider: (id: string) => providers.get(id),
      getProviderDisplayName: (id: string) => providers.get(id)!.name,
      getProviderAuthStatus: (id: string) => ({ ...providers.get(id), label: "omit auth labels" }),
    });
    expect(setStatus.mock.calls).toEqual([
      ["radian-bridge", JSON.stringify({ requestId: "test-request", status: "ok", providers: [
        { id: "b", name: "Alpha", methods: ["apiKey"], configured: false },
        { id: "c", name: "Bravo", methods: ["account"], configured: true, source: "environment" },
        { id: "a", name: "Zulu", methods: ["account", "apiKey"], configured: true, source: "stored" },
      ] })],
      ["radian-bridge", undefined],
    ]);
  });

  it("leaves out providers whose login an extension supplies, since pi auth login loads no extensions", async () => {
    const { runRegistryCommand, setStatus } = setup();
    const auth = { oauth: {} };
    await runRegistryCommand("radian-providers", {
      getAll: () => [{ provider: "builtin" }],
      getRegisteredProviderIds: () => ["builtin", "native", "config"],
      getProvider: () => ({ auth }),
      getProviderDisplayName: (id: string) => id,
      getProviderAuthStatus: () => ({ configured: false }),
      getRegisteredNativeProvider: (id: string) => (id === "native" ? {} : undefined),
      getRegisteredProviderConfig: (id: string) => (id === "config" ? { oauth: {} } : id === "builtin" ? { baseUrl: "x" } : undefined),
    });
    expect(setStatus.mock.calls[0]).toEqual(["radian-bridge", JSON.stringify({ requestId: "test-request", status: "ok", providers: [
      { id: "builtin", name: "builtin", methods: ["account"], configured: false },
    ] })]);
  });

  it.each([
    ["radian-providers", "does not expose the login provider registry"],
    ["radian-refresh-models", "does not support refreshing the model registry"],
  ])("reports when older pi lacks the API for %s", async (name, message) => {
    const { runRegistryCommand, setStatus } = setup();
    await runRegistryCommand(name, {});
    expect(setStatus.mock.calls).toEqual([
      ["radian-bridge", expect.stringContaining(message)],
      ["radian-bridge", undefined],
    ]);
  });

  it("awaits the model refresh and reports it through the bridge", async () => {
    const { runRegistryCommand, setStatus } = setup();
    const { promise, resolve } = Promise.withResolvers();
    const refresh = vi.fn(() => promise);
    const run = runRegistryCommand("radian-refresh-models", { refresh });
    expect(refresh).toHaveBeenCalledExactlyOnceWith({ allowNetwork: false, signal: expect.any(AbortSignal) });
    expect(setStatus).not.toHaveBeenCalled();
    resolve({ aborted: false, errors: new Map() });
    await run;
    expect(setStatus.mock.calls).toEqual([
      ["radian-bridge", JSON.stringify({ requestId: "test-request", status: "ok" })],
      ["radian-bridge", undefined],
    ]);
  });
});
