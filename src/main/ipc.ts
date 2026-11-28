import { ipcMain, type BrowserWindow } from "electron";
import { IPC, type Result, type SessionList } from "../shared/contracts";
import { locatePi } from "./pi/locator";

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
): void {
  function handle(channel: string, fn: () => Promise<unknown>): void {
    ipcMain.handle(channel, async (event): Promise<Result<unknown>> => {
      if (!isTrustedSender(event, getWindow()))
        throw new Error("Untrusted IPC sender");
      try {
        return { ok: true, data: await fn() };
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
  handle(IPC.sessionsList, listSessions);
}
