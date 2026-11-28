import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IPC, type RadianApi, type SessionList } from "../shared/contracts";

const api: RadianApi = {
  pi: {
    status: () => ipcRenderer.invoke(IPC.piStatus),
  },
  sessions: {
    list: () => ipcRenderer.invoke(IPC.sessionsList),
    onChanged(callback) {
      const listener = (_event: IpcRendererEvent, list: SessionList) => callback(list);
      ipcRenderer.on(IPC.sessionsChanged, listener);
      return () => { ipcRenderer.removeListener(IPC.sessionsChanged, listener); };
    },
  },
};

contextBridge.exposeInMainWorld("radian", api);
