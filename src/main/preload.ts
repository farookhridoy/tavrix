import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  connect: (input: unknown) => ipcRenderer.invoke('ssh:connect', input),
  openShell: (id: string, cols: number, rows: number) => ipcRenderer.invoke('ssh:open-shell', id, cols, rows),
  write: (id: string, shellId: string, data: string) => ipcRenderer.send('ssh:write', id, shellId, data),
  shellState: (id: string, shellId: string) => ipcRenderer.invoke('ssh:shell-state', id, shellId),
  changeDir: (id: string, shellId: string, path: string) => ipcRenderer.invoke('ssh:cd', id, shellId, path),
  resize: (id: string, shellId: string, cols: number, rows: number) => ipcRenderer.send('ssh:resize', id, shellId, cols, rows),
  closeShell: (id: string, shellId: string) => ipcRenderer.send('ssh:close-shell', id, shellId),
  forwards: {
    list: (id: string) => ipcRenderer.invoke('fwd:list', id),
    start: (id: string, spec: unknown, saveTo?: string) => ipcRenderer.invoke('fwd:start', id, spec, saveTo),
    saved: (profileId: string) => ipcRenderer.invoke('tunnels:list', profileId),
    forget: (profileId: string, index: number) => ipcRenderer.invoke('tunnels:remove', profileId, index),
    stop: (id: string, fwdId: string) => ipcRenderer.invoke('fwd:stop', id, fwdId),
  },
  onNeedSecret: (cb: (q: { reqId: string; title: string; label: string; previousFailed: boolean; secret: boolean }) => void) =>
    ipcRenderer.on('ssh:need-secret', (_e, q) => cb(q)),
  replySecret: (reqId: string, value: string | null) => ipcRenderer.send('ssh:secret-reply', reqId, value),
  onToggle: (cb: (what: 'sessions' | 'files' | 'editor-full') => void) => ipcRenderer.on('ui:toggle', (_e, what) => cb(what)),
  help: { open: (key: 'manual' | 'readme' | 'issues' | 'releases') => ipcRenderer.invoke('help:open', key) },
  tour: { done: () => ipcRenderer.invoke('tour:done') },
  onHelp: (cb: (what: 'tour' | 'manual') => void) => {
    ipcRenderer.on('ui:tour', () => cb('tour'));
    ipcRenderer.on('ui:manual', () => cb('manual'));
  },
  keys: {
    pick: () => ipcRenderer.invoke('keys:pick'),
    inspect: (path: string) => ipcRenderer.invoke('keys:inspect', path),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch: unknown) => ipcRenderer.invoke('settings:set', patch),
    onChanged: (cb: (s: unknown) => void) => ipcRenderer.on('settings:changed', (_e, s) => cb(s)),
    onOpen: (cb: () => void) => ipcRenderer.on('ui:open-settings', () => cb()),
  },
  update: {
    open: (kind: 'download' | 'notes') => ipcRenderer.invoke('update:open', kind),
    download: () => ipcRenderer.invoke('update:download'),
    cancel: () => ipcRenderer.invoke('update:cancel'),
    install: (mode: 'replace' | 'both') => ipcRenderer.invoke('update:install', mode),
    onProgress: (cb: (done: number, total: number) => void) => ipcRenderer.on('update:progress', (_e, done, total) => cb(done, total)),
    skip: () => ipcRenderer.invoke('update:skip'),
    later: () => ipcRenderer.invoke('update:later'),
    onAvailable: (cb: (info: { current: string; latest: string; notes: string; canInstall: boolean; keepBoth: boolean }) => void) =>
      ipcRenderer.on('update:available', (_e, info) => cb(info)),
  },
  snippets: {
    list: () => ipcRenderer.invoke('snippets:list'),
    save: (s: unknown) => ipcRenderer.invoke('snippets:save', s),
    remove: (id: string) => ipcRenderer.invoke('snippets:delete', id),
  },
  list: (id: string, path: string) => ipcRenderer.invoke('sftp:list', id, path),
  openFile: (id: string, path: string) => ipcRenderer.invoke('sftp:open', id, path),
  stat: (id: string, path: string) => ipcRenderer.invoke('sftp:stat', id, path),
  createFile: (id: string, path: string) => ipcRenderer.invoke('sftp:create', id, path),
  saveFile: (id: string, path: string, content: string, expected: unknown, force: boolean) =>
    ipcRenderer.invoke('sftp:save', id, path, content, expected, force),
  mkdir: (id: string, path: string) => ipcRenderer.invoke('sftp:mkdir', id, path),
  rename: (id: string, from: string, to: string) => ipcRenderer.invoke('sftp:rename', id, from, to),
  chmod: (id: string, path: string, mode: number) => ipcRenderer.invoke('sftp:chmod', id, path, mode),
  remove: (id: string, path: string) => ipcRenderer.invoke('sftp:remove', id, path),
  upload: (id: string, remoteDir: string, locals?: string[]) => ipcRenderer.invoke('xfer:upload', id, remoteDir, locals),
  download: (id: string, remotes: string[]) => ipcRenderer.invoke('xfer:download', id, remotes),
  cancelTransfer: (id: string) => ipcRenderer.send('xfer:cancel', id),
  pathFor: (file: File) => webUtils.getPathForFile(file),
  onProgress: (cb: (id: string, p: { name: string; done: number; total: number }) => void) =>
    ipcRenderer.on('xfer:progress', (_e, id, p) => cb(id, p)),
  disconnect: (id: string) => ipcRenderer.invoke('ssh:disconnect', id),
  onData: (cb: (id: string, shellId: string, d: string) => void) => ipcRenderer.on('ssh:data', (_e, id, shellId, d) => cb(id, shellId, d)),
  onShellClosed: (cb: (id: string, shellId: string) => void) => ipcRenderer.on('ssh:shell-closed', (_e, id, shellId) => cb(id, shellId)),
  onClosed: (cb: (id: string) => void) => ipcRenderer.on('ssh:closed', (_e, id) => cb(id)),
  profiles: {
    list: () => ipcRenderer.invoke('profiles:list'),
    save: (p: unknown, secret?: string) => ipcRenderer.invoke('profiles:save', p, secret),
    remove: (id: string) => ipcRenderer.invoke('profiles:delete', id),
    importSshConfig: () => ipcRenderer.invoke('profiles:import-ssh-config'),
  },
});
