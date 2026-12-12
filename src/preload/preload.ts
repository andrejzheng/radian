import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IPC, type AgentEventBatch, type RadianApi, type SessionList, type TerminalEvent } from "../shared/contracts";

const api: RadianApi = {
  platform: process.platform,
  pi: {
    status: () => ipcRenderer.invoke(IPC.piStatus),
    newerVersion: () => ipcRenderer.invoke(IPC.piNewerVersion),
    update: () => ipcRenderer.invoke(IPC.piUpdate),
  },
  settings: {
    autoCompact: () => ipcRenderer.invoke(IPC.settingsAutoCompact),
    setAutoCompact: (input) => ipcRenderer.invoke(IPC.settingsSetAutoCompact, input),
  },
  packages: {
    list: () => ipcRenderer.invoke(IPC.packagesList),
    setEnabled: (input) => ipcRenderer.invoke(IPC.packagesSetEnabled, input),
    install: (input) => ipcRenderer.invoke(IPC.packagesInstall, input),
    remove: (input) => ipcRenderer.invoke(IPC.packagesRemove, input),
    updates: () => ipcRenderer.invoke(IPC.packagesUpdates),
    update: (input) => ipcRenderer.invoke(IPC.packagesUpdate, input),
    updateAll: () => ipcRenderer.invoke(IPC.packagesUpdateAll),
  },
  market: {
    search: (input) => ipcRenderer.invoke(IPC.marketSearch, input),
  },
  login: {
    providers: () => ipcRenderer.invoke(IPC.loginProviders),
    start: (input) => ipcRenderer.invoke(IPC.loginStart, input),
    write: (input) => ipcRenderer.invoke(IPC.loginWrite, input),
    resize: (input) => ipcRenderer.invoke(IPC.loginResize, input),
    stop: (input) => ipcRenderer.invoke(IPC.loginStop, input),
    onTerminal(callback) {
      const listener = (_event: IpcRendererEvent, value: TerminalEvent) => callback(value);
      ipcRenderer.on(IPC.loginTerminal, listener);
      return () => { ipcRenderer.removeListener(IPC.loginTerminal, listener); };
    },
  },
  terminals: {
    create: (input) => ipcRenderer.invoke(IPC.terminalsCreate, input),
    write: (input) => ipcRenderer.invoke(IPC.terminalsWrite, input),
    resize: (input) => ipcRenderer.invoke(IPC.terminalsResize, input),
    close: (input) => ipcRenderer.invoke(IPC.terminalsClose, input),
    onEvent(callback) {
      const listener = (_event: IpcRendererEvent, value: TerminalEvent) => callback(value);
      ipcRenderer.on(IPC.terminalsEvent, listener);
      return () => { ipcRenderer.removeListener(IPC.terminalsEvent, listener); };
    },
  },
  git: {
    inspect: (input) => ipcRenderer.invoke(IPC.gitInspect, input),
  },
  files: {
    search: (input) => ipcRenderer.invoke(IPC.filesSearch, input),
  },
  sessions: {
    list: () => ipcRenderer.invoke(IPC.sessionsList),
    rename: (input) => ipcRenderer.invoke(IPC.sessionsRename, input),
    delete: (input) => ipcRenderer.invoke(IPC.sessionsDelete, input),
    onChanged(callback) {
      const listener = (_event: IpcRendererEvent, list: SessionList) => callback(list);
      ipcRenderer.on(IPC.sessionsChanged, listener);
      return () => { ipcRenderer.removeListener(IPC.sessionsChanged, listener); };
    },
  },
  agents: {
    open: (input) => ipcRenderer.invoke(IPC.agentsOpen, input),
    create: (input) => ipcRenderer.invoke(IPC.agentsCreate, input),
    pickDirectory: () => ipcRenderer.invoke(IPC.agentsPickDirectory),
    prompt: (input) => ipcRenderer.invoke(IPC.agentsPrompt, input),
    abort: (input) => ipcRenderer.invoke(IPC.agentsAbort, input),
    dequeue: (input) => ipcRenderer.invoke(IPC.agentsDequeue, input),
    stats: (input) => ipcRenderer.invoke(IPC.agentsStats, input),
    compact: (input) => ipcRenderer.invoke(IPC.agentsCompact, input),
    tree: (input) => ipcRenderer.invoke(IPC.agentsTree, input),
    navigate: (input) => ipcRenderer.invoke(IPC.agentsNavigate, input),
    models: (input) => ipcRenderer.invoke(IPC.agentsModels, input),
    startupDefaults: () => ipcRenderer.invoke(IPC.agentsStartupDefaults),
    startupCatalog: () => ipcRenderer.invoke(IPC.agentsStartupCatalog),
    commands: (input) => ipcRenderer.invoke(IPC.agentsCommands, input),
    setSessionName: (input) => ipcRenderer.invoke(IPC.agentsSetSessionName, input),
    setModel: (input) => ipcRenderer.invoke(IPC.agentsSetModel, input),
    setThinkingLevel: (input) => ipcRenderer.invoke(IPC.agentsSetThinkingLevel, input),
    answerDialog: (input) => ipcRenderer.invoke(IPC.agentsAnswerDialog, input),
    close: (input) => ipcRenderer.invoke(IPC.agentsClose, input),
    onEvents(callback) {
      const listener = (_event: IpcRendererEvent, batch: AgentEventBatch) => callback(batch);
      ipcRenderer.on(IPC.agentsEvents, listener);
      return () => { ipcRenderer.removeListener(IPC.agentsEvents, listener); };
    },
  },
};

contextBridge.exposeInMainWorld("radian", api);
