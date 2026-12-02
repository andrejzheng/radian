import { dialog, ipcMain, type BrowserWindow } from "electron";
import { IPC, type Result, type SessionList, type StartupDefaults } from "../shared/contracts";
import { agentInput } from "./agent-input";
import type { AgentHost } from "./agents/host";
import { loginInput } from "./login/login-input";
import type { LoginTerminals } from "./login/login-terminals";
import { homedir } from "node:os";
import { parseAutoCompactSetting } from "./pi/compaction";
import { findFd, suggestFiles } from "./pi/files";
import { locatePi } from "./pi/locator";
import { userEnvironment } from "./platform/user-env";
import { createScratchDirectory } from "./scratch";
import type { AutoCompactSettings } from "./settings";

export function isTrustedSender(
  event: { sender: unknown; senderFrame: unknown },
  window: BrowserWindow | undefined,
): boolean {
  return (
    !!window &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame
  );
}

export function registerIpcHandlers(
  getWindow: () => BrowserWindow | undefined,
  listSessions: () => Promise<SessionList>,
  agents: AgentHost,
  login: LoginTerminals,
  settings: AutoCompactSettings,
  scratchRoot: string,
  readStartupDefaults: () => Promise<StartupDefaults>,
): void {
  function handle(channel: string, fn: (input: unknown, window: BrowserWindow) => Promise<unknown>): void {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
      const window = getWindow();
      if (!window || !isTrustedSender(event, window))
        throw new Error("Untrusted IPC sender");
      try {
        if (args.length > 1) throw new Error("IPC command takes at most one input");
        return { ok: true, data: await fn(args[0], window) };
      } catch (error) {
        console.error(`[ipc] ${channel}`, error);
        return {
          ok: false,
          error: {
            code: "INTERNAL",
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    });
  }

  handle(IPC.piStatus, locatePi);
  handle(IPC.settingsAutoCompact, async (input) => {
    agentInput.none(input);
    return settings.get();
  });
  handle(IPC.settingsSetAutoCompact, (input) => settings.apply(parseAutoCompactSetting(input)));
  handle(IPC.loginProviders, async (input) => {
    loginInput.providers(input);
    await login.requireSupported();
    return agents.providers();
  });
  handle(IPC.loginStart, (input, window) => login.start(window.webContents, loginInput.start(input)));
  handle(IPC.loginWrite, async (input, window) => {
    const { terminalId, data } = loginInput.write(input);
    login.write(window.webContents, terminalId, data);
    return null;
  });
  handle(IPC.loginResize, async (input, window) => {
    const { terminalId, cols, rows } = loginInput.resize(input);
    login.resize(window.webContents, terminalId, cols, rows);
    return null;
  });
  handle(IPC.loginStop, async (input, window) => {
    await login.stop(window.webContents, loginInput.stop(input).terminalId);
    return null;
  });
  handle(IPC.sessionsList, listSessions);
  handle(IPC.sessionsRename, (input) => {
    const { file, name } = agentInput.renameSession(input);
    return agents.renameSession(file, name);
  });
  handle(IPC.sessionsDelete, (input) => agents.deleteSession(agentInput.open(input).file));
  // Located once, starting now: reading the login shell's environment takes far longer than a
  // search, so the first `@` should not wait for it. A miss is looked up again next time, in case
  // pi has installed fd since.
  const locateFd = () => userEnvironment().then((env) => findFd(env, env.HOME || homedir()));
  let fd: Promise<string | undefined> | undefined = locateFd();
  handle(IPC.filesSearch, async (input) => {
    const { cwd, query } = agentInput.searchFiles(input);
    fd ??= locateFd();
    const path = await fd;
    if (!path) {
      fd = undefined;
      throw new Error("File search needs fd. Run pi in a terminal once and it installs it.");
    }
    return suggestFiles(path, cwd, homedir(), query);
  });
  handle(IPC.agentsOpen, (input) => agents.open(agentInput.open(input).file));
  handle(IPC.agentsCreate, async (input) => {
    const { cwd } = agentInput.create(input);
    return agents.create(cwd ?? (await createScratchDirectory(scratchRoot)));
  });
  handle(IPC.agentsPickDirectory, async (input, window) => {
    agentInput.none(input);
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
    });
    return canceled ? undefined : filePaths[0];
  });
  handle(IPC.agentsPrompt, (input) => {
    const { agentId, message, streamingBehavior, images } = agentInput.prompt(input);
    return agents.prompt(agentId, message, streamingBehavior, images);
  });
  handle(IPC.agentsAbort, (input) => agents.abort(agentInput.agent(input).agentId));
  handle(IPC.agentsStats, (input) => agents.stats(agentInput.agent(input).agentId));
  handle(IPC.agentsCompact, (input) => {
    const { agentId, instructions } = agentInput.compact(input);
    return agents.compact(agentId, instructions);
  });
  handle(IPC.agentsTree, (input) => agents.tree(agentInput.agent(input).agentId));
  handle(IPC.agentsNavigate, (input) => {
    const { agentId, targetId, summarize, instructions } = agentInput.navigate(input);
    return agents.navigate(agentId, targetId, summarize, instructions);
  });
  handle(IPC.agentsDequeue, (input) => agents.dequeue(agentInput.agent(input).agentId));
  handle(IPC.agentsModels, (input) => agents.models(agentInput.agent(input).agentId));
  handle(IPC.agentsStartupDefaults, async (input) => {
    agentInput.none(input);
    return readStartupDefaults();
  });
  handle(IPC.agentsStartupCatalog, async (input) => {
    agentInput.none(input);
    return agents.startupCatalog();
  });
  handle(IPC.agentsCommands, (input) => agents.commands(agentInput.agent(input).agentId));
  handle(IPC.agentsSetSessionName, (input) => {
    const { agentId, name } = agentInput.setSessionName(input);
    return agents.setSessionName(agentId, name);
  });
  handle(IPC.agentsSetModel, (input) => {
    const { agentId, provider, modelId } = agentInput.setModel(input);
    return agents.setModel(agentId, provider, modelId);
  });
  handle(IPC.agentsSetThinkingLevel, (input) => {
    const { agentId, level } = agentInput.setThinkingLevel(input);
    return agents.setThinkingLevel(agentId, level);
  });
  handle(IPC.agentsAnswerDialog, (input) => {
    const { agentId, dialogId, answer } = agentInput.answerDialog(input);
    return agents.answerDialog(agentId, dialogId, answer);
  });
  handle(IPC.agentsClose, (input) => agents.close(agentInput.agent(input).agentId));
}
