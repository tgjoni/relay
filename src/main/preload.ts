import { contextBridge, ipcRenderer } from "electron";

const on = (channel: string) => (cb: (payload: any) => void) => {
  const h = (_: unknown, payload: any) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld("relay", {
  tasks: {
    list: () => ipcRenderer.invoke("tasks:list"),
    create: (input: any) => ipcRenderer.invoke("tasks:create", input),
    delete: (id: string) => ipcRenderer.invoke("tasks:delete", id),
    rename: (id: string, name: string) => ipcRenderer.invoke("tasks:rename", id, name),
    select: (id: string | null) => ipcRenderer.invoke("tasks:select", id),
    pickFolder: () => ipcRenderer.invoke("dialog:pickFolder"),
  },
  browser: {
    mount: (slot: string, bounds: any, initialUrl?: string) => ipcRenderer.invoke("browser:mount", { slot, bounds, initialUrl }),
    unmount: (slot: string) => ipcRenderer.invoke("browser:unmount", slot),
    destroy: (slot: string) => ipcRenderer.invoke("browser:destroy", slot),
    setBounds: (slot: string, bounds: any) => ipcRenderer.send("browser:bounds", { slot, bounds }),
    overlay: (hidden: boolean) => ipcRenderer.invoke("browser:overlay", hidden),
    closeTab: (slot: string, tabId: string) => ipcRenderer.invoke("browser:closeTab", { slot, tabId }),
    navigate: (slot: string, url: string) => ipcRenderer.invoke("browser:navigate", { slot, url }),
    suggest: (q: string) => ipcRenderer.invoke("browser:suggest", q),
    action: (slot: string, action: string) => ipcRenderer.invoke("browser:action", { slot, action }),
    inspect: (slot: string, on: boolean) => ipcRenderer.invoke("browser:inspect", { slot, on }),
    onPick: on("browser:pick"),
    onTabs: on("browser:tabs"),
    onKey: on("browser:key"),
    onFrozen: on("browser:frozen"),
    focus: (slot: string) => ipcRenderer.invoke("browser:focus", slot),
    onAgent: on("browser:agent"),
  },
  tv: {
    list: (scan: boolean) => ipcRenderer.invoke("tv:list", scan),
    send: (slot: string, tvId: string | null) => ipcRenderer.invoke("tv:send", { slot, tvId }),
    forget: (id: string) => ipcRenderer.invoke("tv:forget", id),
    add: (ip: string) => ipcRenderer.invoke("tv:add", ip),
    onStatus: on("tv:status"),
  },
  term: {
    open: (key: string, taskId: string, cols: number, rows: number) => ipcRenderer.invoke("term:open", { key, taskId, cols, rows }),
    close: (key: string) => ipcRenderer.invoke("term:close", key),
    write: (key: string, data: string) => ipcRenderer.send("term:write", { key, data }),
    resize: (key: string, cols: number, rows: number) => ipcRenderer.send("term:resize", { key, cols, rows }),
    onData: on("term:data"),
    onExit: on("term:exit"),
  },
  preview: { onOpen: on("preview:open") },
  theme: { set: (mode: string) => ipcRenderer.invoke("theme:set", mode) },
  agent: {
    send: (taskId: string, text: string, browserSlot?: string, context?: string, conv?: string, images?: string[], model?: string, provider?: string) => ipcRenderer.invoke("agent:send", { taskId, text, browserSlot, context, conv, images, model, provider }),
    provider: (taskId: string, conv?: string) => ipcRenderer.invoke("agent:provider", taskId, conv),
    cursorModels: () => ipcRenderer.invoke("agent:cursorModels"),
    compare: (taskId: string, runId: string, text: string, models: { provider: string; model: string }[], browserSlot?: string, context?: string, images?: string[]) => ipcRenderer.invoke("agent:compare", { taskId, runId, text, models, browserSlot, context, images }),
    commands: (taskId: string, fresh?: boolean) => ipcRenderer.invoke("agent:commands", taskId, fresh),
    procs: (conv: string, taskId?: string) => ipcRenderer.invoke("agent:procs", conv, taskId),
    killProc: (conv: string, pid: number, taskId?: string) => ipcRenderer.invoke("agent:killproc", conv, pid, taskId),
    savePaste: (dataUrl: string) => ipcRenderer.invoke("agent:savepaste", dataUrl),
    cancel: (taskId: string, conv?: string) => ipcRenderer.invoke("agent:cancel", taskId, conv),
    reset: (taskId: string, conv?: string) => ipcRenderer.invoke("agent:reset", taskId, conv),
    history: (taskId: string, conv?: string) => ipcRenderer.invoke("agent:history", taskId, conv),
    sessions: (taskId: string) => ipcRenderer.invoke("agent:sessions", taskId),
    adopt: (taskId: string, conv: string, sessionId: string) => ipcRenderer.invoke("agent:adopt", taskId, conv, sessionId),
    fork: (taskId: string, from: string, at: string, parentTitle: string) => ipcRenderer.invoke("agent:fork", taskId, from, at, parentTitle),
    forks: (taskId: string) => ipcRenderer.invoke("agent:forks", taskId),
    onEvent: on("agent:event"),
    onStatus: on("agent:status"),
  },
  bookmarks: {
    state: (slot: string) => ipcRenderer.invoke("bookmarks:state", slot),
    save: (slot: string, p: { title?: string; folderId?: string; folderName?: string; pin?: boolean }) => ipcRenderer.invoke("bookmarks:save", slot, p),
    remove: (slot: string) => ipcRenderer.invoke("bookmarks:remove", slot),
  },
  logins: {
    import: (csvPath?: string) => ipcRenderer.invoke("logins:import", csvPath),
    count: () => ipcRenderer.invoke("logins:count"),
    for: (slot: string) => ipcRenderer.invoke("logins:for", slot),
    fill: (slot: string, id: string) => ipcRenderer.invoke("logins:fill", { slot, id }),
  },
  fs: {
    list: (cwd: string) => ipcRenderer.invoke("fs:list", cwd),
    suggestDirs: (typed: string) => ipcRenderer.invoke("fs:suggestDirs", typed),
    resolve: (raw: string, cwd: string) => ipcRenderer.invoke("fs:resolve", raw, cwd),
    read: (file: string) => ipcRenderer.invoke("fs:read", file),
    write: (file: string, content: string) => ipcRenderer.invoke("fs:write", { file, content }),
  },
  git: {
    status: (cwd: string) => ipcRenderer.invoke("git:status", cwd),
    branches: (cwd: string) => ipcRenderer.invoke("git:branches", cwd),
    switch: (cwd: string, name: string, create?: boolean) => ipcRenderer.invoke("git:switch", { cwd, name, create }),
  },
  time: { today: () => ipcRenderer.invoke("time:today") },
  sys: { stats: () => ipcRenderer.invoke("sys:stats"), windowButtons: (visible: boolean) => ipcRenderer.invoke("sys:windowButtons", visible), cursorY: () => ipcRenderer.invoke("sys:cursorY"), cursor: () => ipcRenderer.invoke("sys:cursor"), onFullscreen: on("sys:fullscreen") },
  shell: { onReload: on("shell:reload"), onOpenUrl: on("shell:openUrl"), ready: () => ipcRenderer.invoke("shell:ready") },
});
