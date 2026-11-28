import { contextBridge, ipcRenderer } from "electron";
import { IPC, type RadianApi } from "../shared/contracts";

const api: RadianApi = {
  pi: {
    status: () => ipcRenderer.invoke(IPC.piStatus),
  },
};

contextBridge.exposeInMainWorld("radian", api);
