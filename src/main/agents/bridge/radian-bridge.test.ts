import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    runCommand: (name: string, modelRegistry?: object) =>
      commands.get(name)!.handler("test-request", { modelRegistry, ui: { setStatus } }),
  };
}

describe("Radian pi bridge", () => {
  it("registers the internal command and passes the decoded arguments to pi", async () => {
    const { registerCommand, name, command, navigateTree, setStatus, run } = setup();
    expect(registerCommand.mock.calls.map(([name]) => name)).toEqual([
      "radian-navigate", "radian-providers", "radian-packages", "radian-refresh-models",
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
    const { runCommand, setStatus } = setup();
    const providers = new Map([
      ["a", { name: "Zulu", auth: { oauth: {}, apiKey: { login() {} } }, configured: true, source: "stored" }],
      ["b", { name: "Alpha", auth: { apiKey: { login() {} } }, configured: false }],
      ["c", { name: "Bravo", auth: { oauth: {} }, configured: true, source: "environment" }],
      ["d", { name: "Charlie", auth: { apiKey: { name: "Environment" } }, configured: true }],
    ]);
    await runCommand("radian-providers", {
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
    const { runCommand, setStatus } = setup();
    const auth = { oauth: {} };
    await runCommand("radian-providers", {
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
    const { runCommand, setStatus } = setup();
    await runCommand(name, {});
    expect(setStatus.mock.calls).toEqual([
      ["radian-bridge", expect.stringContaining(message)],
      ["radian-bridge", undefined],
    ]);
  });

  it("awaits the model refresh and reports it through the bridge", async () => {
    const { runCommand, setStatus } = setup();
    const { promise, resolve } = Promise.withResolvers();
    const refresh = vi.fn(() => promise);
    const run = runCommand("radian-refresh-models", { refresh });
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

describe("Radian package bridge", () => {
  const moduleName = "@earendil-works/pi-coding-agent";
  const unavailable = "This version of pi does not expose its package manager. Update pi to manage packages.";

  afterEach(() => { vi.doUnmock(moduleName); });

  it("resolves user resources without installs and includes every configured user package", async ({ onTestFinished }) => {
    const agentDir = await mkdtemp(join(tmpdir(), "radian-bridge-packages-"));
    onTestFinished(() => rm(agentDir, { recursive: true, force: true }));
    await writeFile(join(agentDir, "package.json"), JSON.stringify({
      name: "tools", version: "1.2.3", description: "Tools", extra: true,
    }));
    const source = "npm:tools";
    const disabled = "npm:disabled";
    const missing = "npm:missing";
    const failed = "npm:failed";
    const project = "npm:project";
    const extension = { path: join(agentDir, "extension.js"), enabled: true };
    const skill = { path: join(agentDir, "SKILL.md"), enabled: false };
    const prompt = { path: join(agentDir, "prompt.md"), enabled: true };
    const theme = { path: join(agentDir, "theme.json"), enabled: false };
    const resource = (fields: { path: string; enabled: boolean }, id: string, scope = "user", origin = "package") =>
      ({ ...fields, metadata: { source: id, scope, origin } });
    const resolve = vi.fn(async (onMissing: (source: string) => Promise<string>) => {
      expect(await onMissing(missing)).toBe("skip");
      return {
        extensions: [resource(extension, source), resource(extension, project, "project")],
        skills: [resource(skill, source), resource(skill, missing)],
        prompts: [resource(prompt, "local", "user", "top-level"), resource(prompt, project, "temporary", "top-level")],
        themes: [resource(theme, "local", "user", "top-level")],
        installFailures: [
          { source: failed, scope: "user", message: "pi diagnostic" },
          { source: project, scope: "project", message: "omit this" },
        ],
      };
    });
    const settingsManager = { getGlobalSettings: () => ({ packages: [
      { source, skills: [] }, { source: disabled, extensions: [], skills: [], prompts: [], themes: [] }, missing, failed,
    ] }) };
    const create = vi.fn(() => settingsManager);
    const installedWithoutManifest = join(agentDir, "no-manifest");
    const configured = [
      { source, scope: "user", installedPath: agentDir },
      { source: disabled, scope: "user", installedPath: installedWithoutManifest },
      { source: missing, scope: "user" }, { source: failed, scope: "user" }, { source: project, scope: "project" },
      { source: "./single.js", scope: "user", installedPath: join(agentDir, "package.json") },
    ];
    const DefaultPackageManager = vi.fn(function () {
      return { resolve, listConfiguredPackages: () => configured };
    });
    vi.doMock(moduleName, () => ({ DefaultPackageManager, SettingsManager: { create }, getAgentDir: () => agentDir }));

    const { runCommand, setStatus } = setup();
    await runCommand("radian-packages");
    expect(create).toHaveBeenCalledExactlyOnceWith(process.cwd(), agentDir, { projectTrusted: false });
    expect(DefaultPackageManager).toHaveBeenCalledExactlyOnceWith({ cwd: process.cwd(), agentDir, settingsManager });
    expect(resolve).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    expect(JSON.parse(setStatus.mock.calls[0][1]!)).toStrictEqual({
      status: "ok", requestId: "test-request",
      listing: {
        packages: [
          {
            source, installedPath: agentDir, name: "tools", version: "1.2.3", description: "Tools",
            enabled: true, partial: true, toggleable: true, resources: [{ type: "extension", ...extension }, { type: "skill", ...skill }],
          },
          { source: disabled, installedPath: installedWithoutManifest, enabled: false, partial: false, toggleable: true, resources: [] },
          { source: missing, enabled: false, partial: false, toggleable: true, resources: [] },
          { source: failed, enabled: false, partial: false, toggleable: true, resources: [] },
          // A single-file package: pi ignores its filters, and its package.json is not a manifest.
          {
            source: "./single.js", installedPath: join(agentDir, "package.json"),
            enabled: false, partial: false, toggleable: false, resources: [],
          },
        ],
        local: [{ type: "prompt", ...prompt }, { type: "theme", ...theme }],
        installFailures: [
          { source: failed, message: "pi diagnostic" },
          { source: missing, message: "Not installed. pi installs it the next time a session starts." },
        ],
      },
    });
    expect(setStatus.mock.calls[1]).toEqual(["radian-bridge", undefined]);
  });

  it.each(["import failed", "missing methods"])("reports an unavailable package manager (%s)", async (failure) => {
    vi.doMock(moduleName, () => {
      if (failure === "import failed") throw new Error("Cannot load pi");
      return {
        getAgentDir: () => "/agent",
        SettingsManager: { create: () => ({ getGlobalSettings: () => ({}) }) },
        DefaultPackageManager: class {},
      };
    });
    const { runCommand, setStatus } = setup();
    await runCommand("radian-packages");
    expect(setStatus.mock.calls).toEqual([
      ["radian-bridge", JSON.stringify({ requestId: "test-request", status: "error", message: unavailable })],
      ["radian-bridge", undefined],
    ]);
  });
});
