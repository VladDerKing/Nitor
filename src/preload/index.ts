import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

/** Wraps ipcRenderer.on so the renderer gets a plain unsubscribe for effect cleanup. */
function subscribe<T>(channel: string, callback: (payload: T) => void) {
    const handler = (_event: IpcRendererEvent, payload: T) => callback(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
}

const api = {
    getConfig: () => ipcRenderer.invoke("config:get"),
    saveConfig: (config: unknown, prefs: unknown) =>
        ipcRenderer.invoke("config:save", { config, prefs }),
    importLegacy: () => ipcRenderer.invoke("config:importLegacy"),
    exportDetectors: (detectors: unknown) =>
        ipcRenderer.invoke("config:exportDetectors", detectors),

    start: () => ipcRenderer.invoke("engine:start"),
    stop: () => ipcRenderer.invoke("engine:stop"),
    getState: () => ipcRenderer.invoke("engine:state"),

    discover: (dryRun: boolean) => ipcRenderer.invoke("joiner:start", dryRun),
    discoverStop: () => ipcRenderer.invoke("joiner:stop"),
    discoverState: () => ipcRenderer.invoke("joiner:state"),
    discoverHistory: () => ipcRenderer.invoke("joiner:history"),
    discoverReset: (rowId: string) => ipcRenderer.invoke("joiner:reset", rowId),

    validateToken: (token: string, proxy?: string) =>
        ipcRenderer.invoke("token:validate", token, proxy),
    testForwardWebhook: (url: string) => ipcRenderer.invoke("webhook:testForward", url),
    getLogTail: () => ipcRenderer.invoke("log:tail"),
    openExternal: (url: string) => ipcRenderer.invoke("app:openExternal", url),

    window: {
        minimize: () => ipcRenderer.send("win:minimize"),
        maximize: () => ipcRenderer.send("win:maximize"),
        close: () => ipcRenderer.send("win:close"),
        quit: () => ipcRenderer.send("app:quit"),
    },

    on: {
        logBatch: (cb: (entries: unknown[]) => void) => subscribe("log:batch", cb),
        stats: (cb: (stats: unknown) => void) => subscribe("engine:stats", cb),
        detectors: (cb: (detectors: unknown[]) => void) => subscribe("engine:detectors", cb),
        claim: (cb: (event: unknown) => void) => subscribe("engine:claim", cb),
        running: (cb: (running: boolean) => void) => subscribe("engine:running", cb),
        joinProgress: (cb: (progress: unknown) => void) => subscribe("joiner:progress", cb),
        join: (cb: (event: unknown) => void) => subscribe("joiner:join", cb),
        maximized: (cb: (maximized: boolean) => void) => subscribe("win:maximized", cb),
    },
};

contextBridge.exposeInMainWorld("nitor", api);

export type NitorApi = typeof api;
