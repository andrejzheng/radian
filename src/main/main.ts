import { app, BrowserWindow, shell } from "electron";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn as spawnPty } from "node-pty";
import semver from "semver";
import { makeUserNotifier, updateElectronApp } from "update-electron-app";
import { IPC, MIN_LOGIN_PI_VERSION, type SessionList } from "../shared/contracts";
import { AgentHost } from "./agents/host";
import { Worktrees } from "./git/worktrees";
import { registerIpcHandlers } from "./ipc";
import { LoginTerminals } from "./login/login-terminals";
import { readPiSettings } from "./pi/compaction";
import { locatePi } from "./pi/locator";
import { agentDirectory } from "./pi/paths";
import { userEnvironment } from "./platform/user-env";
import { SessionIndex, type IndexedSessions } from "./sessions";
import { readSessionRoot } from "./sessions/root";
import { readStartupDefaults } from "./pi/settings";
import { AutoCompactSettings } from "./settings";
import { ShellTerminals } from "./terminals/shell-terminals";

let mainWindow: BrowserWindow | undefined;

async function loadPiRuntime(): Promise<{ path: string; env: NodeJS.ProcessEnv }> {
  const [status, env] = await Promise.all([locatePi(), userEnvironment()]);
  switch (status.state) {
    case "ready":
      return { path: status.path, env };
    case "missing":
      throw new Error(`pi was not found. Install pi ${status.minimum} or newer and add it to your PATH.`);
    case "outdated":
      throw new Error(`pi ${status.version} at ${status.path} is too old. Update to pi ${status.minimum} or newer.`);
    case "unrecognized":
      throw new Error(`Could not determine the pi version at ${status.path}. Radian needs pi ${status.minimum} or newer.`);
  }
}

/** Older supported releases run conversations fine but have no `pi auth login`. */
async function loadLoginRuntime(): Promise<{ path: string; env: NodeJS.ProcessEnv }> {
  const [status, env] = await Promise.all([locatePi(), userEnvironment()]);
  if (status.state !== "ready") return loadPiRuntime();
  if (semver.lt(status.version, MIN_LOGIN_PI_VERSION))
    throw new Error(
      `Signing in from Radian needs pi ${MIN_LOGIN_PI_VERSION} or newer; pi ${status.version} is installed. Update pi, or use /login in the pi terminal app.`,
    );
  return { path: status.path, env };
}

async function createWindow(): Promise<void> {
  const developmentUrl =
    !app.isPackaged && MAIN_WINDOW_VITE_DEV_SERVER_URL
      ? new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL).href
      : undefined;
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    title: "Radian",
    show: false,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden" as const,
          trafficLightPosition: { x: 16, y: 18 },
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;
  win.once("ready-to-show", () => win.show());
  win.once("closed", () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Links in the app (npm, pi.dev, package sources) open in the default browser; nothing opens inside Radian.
    if (url.startsWith("https://") && URL.canParse(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event) => {
    // Vite may reload the exact dev entry while modules load; block anything else.
    if (!developmentUrl || event.url !== developmentUrl) event.preventDefault();
  });
  if (developmentUrl) await win.loadURL(developmentUrl);
  else
    await win.loadFile(
      join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  void app.whenReady().then(async () => {
    // Checks GitHub Releases through update.electronjs.org. Only Developer ID builds can apply
    // an update: Squirrel rejects a download whose signature differs from the running app.
    if (RADIAN_RELEASE_BUILD) {
      const notifyUser = makeUserNotifier();
      const { stopUpdates } = updateElectronApp({
        onNotifyUser: (info) => {
          // A later poll that finds the same staged update clears it, leaving Restart inert.
          stopUpdates();
          notifyUser(info);
        },
      });
    }
    const userData = app.getPath("userData");
    const scratchRoot = join(userData, "scratch");
    const piSettingsFile = async () => {
      const env = await userEnvironment();
      return join(agentDirectory(env, env.HOME || homedir()), "settings.json");
    };
    const withHome = (list: IndexedSessions): SessionList => ({ ...list, home: homedir(), scratchRoot });
    const sessions = new SessionIndex(async () => {
      const env = await userEnvironment();
      return readSessionRoot(env, env.HOME || homedir());
    }, (list) => {
      const win = mainWindow;
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
      win.webContents.send(IPC.sessionsChanged, withHome(list));
    });
    const agents = new AgentHost({
      bridgePath: app.isPackaged
        ? join(process.resourcesPath, "radian-bridge.js")
        : join(app.getAppPath(), "src/main/agents/bridge/radian-bridge.js"),
      loadRuntime: loadPiRuntime,
      spawn: (path, args, options) => spawn(path, args, { ...options, stdio: "pipe" }),
      findSession: async (file) => (await sessions.list()).sessions.find((session) => session.file === file),
      trashFile: (file) => shell.trashItem(file),
      readPiSettings: async () => readPiSettings(await piSettingsFile()),
      onEvents: (batch) => {
        const win = mainWindow;
        if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
        win.webContents.send(IPC.agentsEvents, batch);
      },
    });
    const settings = new AutoCompactSettings({
      settingsFile: join(userData, "settings.json"),
      piSettingsFile,
      models: () => agents.availableModels(),
      reloadSessions: () => agents.reloadForSettings(),
    });
    const applySavedAutoCompact = () => {
      void settings.apply().catch((error) => console.warn("[settings] could not apply auto-compact:", error));
    };
    const login = new LoginTerminals({
      loadRuntime: loadLoginRuntime,
      spawn: spawnPty,
      onSuccess: () => {
        agents.refreshModels();
        applySavedAutoCompact();
      },
    });
    const terminals = new ShellTerminals({
      loadEnv: userEnvironment,
      spawn: spawnPty,
      isKnownDirectory: async (cwd) =>
        agents.hasOpenDirectory(cwd) || (await sessions.list()).sessions.some((session) => session.cwd === cwd),
    });
    const worktrees = new Worktrees(userEnvironment);
    let quitting = false;
    let readyToQuit = false;
    app.on("before-quit", (event) => {
      if (readyToQuit) return;
      event.preventDefault();
      if (quitting) return;
      quitting = true;
      sessions.dispose();
      const finishQuit = () => {
        if (readyToQuit) return;
        readyToQuit = true;
        clearTimeout(deadline);
        // Not from inside the cancelled quit: when closing finishes in the same tick, Electron would
        // mark the app as not quitting after this quit starts, leaving it running with no window.
        setImmediate(() => app.quit());
      };
      const deadline = setTimeout(finishQuit, 10_000);
      void Promise.allSettled([login.closeAll(), terminals.closeAll(), agents.closeAll()]).then((results) => {
        for (const result of results) {
          if (result.status === "rejected") console.error("[main] could not close process:", result.reason);
        }
      }).finally(finishQuit);
    });
    registerIpcHandlers(() => mainWindow, async () => withHome(await sessions.list()), agents, login, settings, scratchRoot, async () => {
      const env = await userEnvironment();
      return readStartupDefaults(env, env.HOME || homedir());
    }, { piSettingsFile, loadPiRuntime, terminals, worktrees });
    applySavedAutoCompact();
    await createWindow();
    app.on("activate", () => {
      if (!quitting && !mainWindow) void createWindow();
    });
    // A second launch brings this instance forward; on macOS it may have no window left to focus.
    app.on("second-instance", () => {
      if (quitting) return;
      if (!mainWindow) return void createWindow();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    });
  });
}
