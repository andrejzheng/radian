import { dialog, ipcMain, net, type BrowserWindow } from "electron";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { IPC, type InstalledPackage, type PiStatus, type Result, type SessionList, type StartupDefaults } from "../shared/contracts";
import { agentInput, gitInput, packageInput } from "./agent-input";
import type { AgentHost } from "./agents/host";
import { isManagedWorktree, type Worktrees } from "./git/worktrees";
import { loginInput } from "./login/login-input";
import type { LoginTerminals } from "./login/login-terminals";
import { parseAutoCompactSetting } from "./pi/compaction";
import { findFd, suggestFiles } from "./pi/files";
import { locatePi } from "./pi/locator";
import { runPiPackageCommand, searchMarket, setPackageEnabled } from "./pi/packages";
import { newerPiVersion, updatePi } from "./pi/update";
import { userEnvironment } from "./platform/user-env";
import { createScratchDirectory } from "./scratch";
import type { AutoCompactSettings } from "./settings";
import type { ShellTerminals } from "./terminals/shell-terminals";
import { terminalInput } from "./terminals/terminal-input";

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
  { piSettingsFile, loadPiRuntime, terminals, worktrees }: {
    piSettingsFile: () => Promise<string>;
    loadPiRuntime: () => Promise<{ path: string; env: NodeJS.ProcessEnv }>;
    terminals: ShellTerminals;
    worktrees: Worktrees;
  },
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
  handle(IPC.piNewerVersion, async (input) => {
    agentInput.none(input);
    const [status, env] = await Promise.all([locatePi(), userEnvironment()]);
    return { status, newer: status.state === "ready" ? await newerPiVersion(status.version, env, net.fetch) : null };
  });
  let piUpdate: Promise<PiStatus> | undefined;
  handle(IPC.piUpdate, (input) => {
    agentInput.none(input);
    piUpdate ??= (async () => {
      const before = await locatePi();
      // pi's agent directory: no project of the user's for pi to look at.
      await updatePi(loadPiRuntime, dirname(await piSettingsFile()));
      const after = await locatePi();
      // A restart closes the old pi first, so only move sessions to a pi that is usable and new.
      if (after.state === "ready" && !(before.state === "ready" && before.version === after.version))
        agents.reloadForUpdate();
      return after;
    })().finally(() => {
      piUpdate = undefined;
    });
    return piUpdate;
  });
  handle(IPC.settingsAutoCompact, async (input) => {
    agentInput.none(input);
    return settings.get();
  });
  handle(IPC.settingsSetAutoCompact, (input) => settings.apply(parseAutoCompactSetting(input)));
  let packageChanges = Promise.resolve<null>(null);
  /** `partial`: a failed change may still have changed packages, as `pi update` does one by one. */
  function changePackages(change: () => Promise<void>, { partial = false } = {}): Promise<null> {
    const operation = packageChanges.then(async () => {
      try {
        await change();
      } catch (error) {
        if (partial) agents.reloadForSettings();
        throw error;
      }
      agents.reloadForSettings();
      return null;
    });
    packageChanges = operation.catch(() => null);
    return operation;
  }
  async function requireUserPackage(source: string): Promise<InstalledPackage> {
    const { packages } = await agents.packages();
    const pkg = packages.find((p) => p.source === source);
    if (!pkg) throw new Error(`Package "${source}" is not in pi's user settings.`);
    return pkg;
  }
  handle(IPC.packagesList, async (input) => {
    agentInput.none(input);
    return agents.packages();
  });
  handle(IPC.packagesSetEnabled, (input) => {
    const { source, enabled } = packageInput.setEnabled(input);
    return changePackages(async () => {
      if (!(await requireUserPackage(source)).toggleable)
        throw new Error(`pi loads "${source}" as a single file and cannot switch it off; remove it instead.`);
      setPackageEnabled(await piSettingsFile(), source, enabled);
    });
  });
  handle(IPC.packagesInstall, (input) => {
    const { name } = packageInput.install(input);
    return changePackages(async () => runPiPackageCommand(loadPiRuntime, await piSettingsFile(), "install", name));
  });
  handle(IPC.packagesRemove, (input) => {
    const { source } = packageInput.remove(input);
    return changePackages(async () => {
      await requireUserPackage(source);
      await runPiPackageCommand(loadPiRuntime, await piSettingsFile(), "remove", source);
    });
  });
  handle(IPC.packagesUpdates, async (input) => {
    agentInput.none(input);
    return agents.packageUpdates();
  });
  handle(IPC.packagesUpdate, (input) => {
    const { source } = packageInput.update(input);
    return changePackages(async () => {
      await requireUserPackage(source);
      await runPiPackageCommand(loadPiRuntime, await piSettingsFile(), "update", source);
    }, { partial: true });
  });
  handle(IPC.packagesUpdateAll, (input) => {
    agentInput.none(input);
    return changePackages(async () => runPiPackageCommand(loadPiRuntime, await piSettingsFile(), "update"), { partial: true });
  });
  handle(IPC.marketSearch, (input) => searchMarket(packageInput.search(input), net.fetch));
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
  handle(IPC.terminalsCreate, (input, window) => terminals.create(window.webContents, terminalInput.create(input)));
  handle(IPC.terminalsWrite, async (input, window) => {
    const { terminalId, data } = terminalInput.write(input);
    terminals.write(window.webContents, terminalId, data);
    return null;
  });
  handle(IPC.terminalsResize, async (input, window) => {
    const { terminalId, cols, rows } = terminalInput.resize(input);
    terminals.resize(window.webContents, terminalId, cols, rows);
    return null;
  });
  handle(IPC.terminalsClose, async (input, window) => {
    await terminals.close(window.webContents, terminalInput.close(input).terminalId);
    return null;
  });
  handle(IPC.gitInspect, (input) => worktrees.inspectRepo(gitInput.inspect(input).cwd));
  handle(IPC.sessionsList, listSessions);
  handle(IPC.sessionsRename, (input) => {
    const { file, name } = agentInput.renameSession(input);
    return agents.renameSession(file, name);
  });
  const sessionDeletions = new Map<string, Promise<{ worktreeError?: string }>>();
  handle(IPC.sessionsDelete, async (input) => {
    const { file, removeWorktree } = agentInput.deleteSession(input);
    const summary = removeWorktree ? (await listSessions()).sessions.find((session) => session.file === file) : undefined;
    if (!summary?.worktree || !isManagedWorktree(summary.worktree.repoRoot, summary.cwd)) {
      await agents.deleteSession(file);
      return {};
    }

    const { repoRoot } = summary.worktree;
    const cwd = resolve(summary.cwd);
    // Two deletions from the same checkout must not both try to remove it.
    const pending = sessionDeletions.get(cwd);
    const deletion = (pending?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      await agents.deleteSession(file);
      try {
        // Another session in the checkout, at its root or in a folder inside it, keeps it.
        const within = (root: string, path: string) => {
          const rel = relative(root, path);
          return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
        };
        const others = (await listSessions()).sessions;
        if (others.some((session) => within(cwd, resolve(session.cwd)))) return {};
        const actual = await realpath(cwd).catch(() => undefined);
        if (actual) {
          for (const other of new Set(others.map((session) => session.cwd))) {
            const path = await realpath(other).catch(() => undefined);
            if (path && within(actual, path)) return {};
          }
        }
        await worktrees.removeWorktree(repoRoot, cwd);
        return {};
      } catch (error) {
        return { worktreeError: error instanceof Error ? error.message : String(error) };
      }
    });
    sessionDeletions.set(cwd, deletion);
    try {
      return await deletion;
    } finally {
      if (sessionDeletions.get(cwd) === deletion) sessionDeletions.delete(cwd);
    }
  });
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
    const { cwd, worktree } = agentInput.create(input);
    if (!worktree) return agents.create(cwd ?? (await createScratchDirectory(scratchRoot)));

    const repo = await worktrees.inspectRepo(cwd);
    if (!repo) throw new Error("The working directory is not inside a Git repository");
    const created = await worktrees.createWorktree(repo.repoRoot, worktree.hint);
    try {
      return { ...(await agents.create(created.path)), worktree: created };
    } catch (error) {
      await worktrees.discardNewWorktree(created).catch((rollbackError) => {
        console.error("[git] could not roll back worktree after pi failed to start:", rollbackError);
      });
      throw error;
    }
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
