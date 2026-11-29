import { app, BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { IPC, type SessionList } from "../shared/contracts";
import { AgentHost } from "./agents/host";
import { registerIpcHandlers } from "./ipc";
import { locatePi } from "./pi/locator";
import { userEnvironment } from "./platform/user-env";
import { SessionIndex } from "./sessions";
import { readSessionRoot } from "./sessions/root";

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
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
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
  app.on("second-instance", () => mainWindow?.focus());
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  void app.whenReady().then(async () => {
    const withHome = (list: Omit<SessionList, "home">): SessionList => ({ ...list, home: homedir() });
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
      onEvents: (batch) => {
        const win = mainWindow;
        if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
        win.webContents.send(IPC.agentsEvents, batch);
      },
    });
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
        app.quit();
      };
      const deadline = setTimeout(finishQuit, 10_000);
      void agents.closeAll().catch((error) => console.error("[agents] could not close pi sessions:", error))
        .finally(finishQuit);
    });
    registerIpcHandlers(() => mainWindow, async () => withHome(await sessions.list()), agents);
    await createWindow();
    app.on("activate", () => {
      if (!quitting && !mainWindow) void createWindow();
    });
  });
}
