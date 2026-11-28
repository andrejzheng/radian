import { app, BrowserWindow } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { IPC, type SessionList } from "../shared/contracts";
import { registerIpcHandlers } from "./ipc";
import { userEnvironment } from "./platform/user-env";
import { SessionIndex } from "./sessions";
import { readSessionRoot } from "./sessions/root";

let mainWindow: BrowserWindow | undefined;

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
    app.once("before-quit", () => sessions.dispose());
    registerIpcHandlers(() => mainWindow, async () => withHome(await sessions.list()));
    await createWindow();
    app.on("activate", () => {
      if (!mainWindow) void createWindow();
    });
  });
}
