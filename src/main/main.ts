import { app, BrowserWindow, ipcMain, dialog, shell, Menu, IpcMainInvokeEvent, MenuItemConstructorOptions, WebContents } from 'electron';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { homedir, userInfo } from 'node:os';
import { readFileSync, writeFileSync, existsSync, promises as fsp } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Session, ConnectRequest, Progress, KeyPassphraseError, JumpHostError, Hop, FileStat, inspectKeyFile, SecretPrompt, AuthFailedError, ConnectCancelledError } from './ssh';
import type { ForwardSpec } from './forwards';
import { parseSshConfig } from './sshconfig';
import {
  Profile,
  listProfiles,
  getProfile,
  saveProfile,
  deleteProfile,
  readSecret,
  knownFingerprint,
  trustHost,
  listSnippets, setTunnels,
  saveSnippet,
  deleteSnippet,
  Snippet,
  getSettings,
  saveSettings,
} from './store';
import { sanitizeConnection, sanitizeTerminal, sanitizeFolder, sanitizeKind, startupInput, DEFAULT_TERMINAL, DEFAULT_CONNECTION } from './prefs';
import { downloadVerified, stageMac, replaceApp, keepBoth, reopenAfterExit, bundleOf, installTarget } from './updateinstall';
import type { StreamFetch } from './updateinstall';
import { checkForUpdate, openTarget, isTrustedUrl, FEED_URL, UpdateInfo } from './updates';

/**
 * Send to a window, if it still exists. Connections report back from timers and sockets that can outlive the window
 * (closing it ends its sessions, and their last events arrive afterwards); sending to a destroyed window throws.
 */
function notify(contents: WebContents, channel: string, ...args: unknown[]): void {
  if (!contents.isDestroyed()) contents.send(channel, ...args);
}

/**
 * `Tavrix --smoke-test [--smoke-out=FILE]`: load the window hidden, check that the app's own page and bridge came up,
 * write the result as JSON and exit (0 = fine). Used by CI to prove a packaged build starts, e.g. on Windows.
 * It only reads this app's own page and takes no input from the network.
 */
const smokeTest = process.argv.includes('--smoke-test');
const smokeOut = process.argv.find((a) => a.startsWith('--smoke-out='))?.slice('--smoke-out='.length);

const sessions = new Map<string, Session>();
/** Startup input per connection, typed into the first shell opened on it and then forgotten. */
const pendingStartup = new Map<string, string>();
/** Password prompts waiting for an answer from the window, by request id. */
const secretWaiters = new Map<string, (value: string | null) => void>();

interface ConnectInput extends Partial<ConnectRequest> {
  profileId?: string;
  /** Saved session to pass through first, for an unsaved connection. */
  jumpHostId?: string;
  /** Password or key passphrase typed at connect time; never persisted. */
  secret?: string;
  /** Shown in password prompts so you know which session is asking. */
  title?: string;
  /** For an unsaved connection: typed into the first shell. */
  startupDir?: string;
  startupCommand?: string;
}

/** Marker the renderer matches to ask the user for a password/passphrase and retry. */
const NEEDS_SECRET = 'NEEDS_SECRET';

function get(id: string): Session {
  const s = sessions.get(id);
  if (!s) throw new Error('Session not found');
  return s;
}

function toBase64(hex: string): string {
  return 'SHA256:' + Buffer.from(hex, 'hex').toString('base64').replace(/=+$/, '');
}

function resolveRequest(input: ConnectInput): ConnectRequest {
  const base = input.profileId ? profileBase(input.profileId) : input;
  const { host, port, username, privateKeyPath } = base;
  if (!host) throw new Error('Host is required');
  const defaults = getSettings().connection;
  const own = sanitizeConnection(base);
  // A blank field means "nothing typed", not an empty password; it must not use up a login attempt.
  const secret = input.secret || input.password || (input.profileId ? readProfileSecret(input.profileId) : undefined) || undefined;
  return {
    host,
    port: port || 22,
    // Like OpenSSH, default to the local account name when none is configured.
    username: username || userInfo().username,
    privateKeyPath: privateKeyPath || undefined,
    password: privateKeyPath ? undefined : secret,
    passphrase: privateKeyPath ? secret : undefined,
    keepAliveSec: own.keepAliveSec ?? defaults.keepAliveSec,
    compression: own.compression ?? defaults.compression,
    connectTimeoutSec: own.connectTimeoutSec ?? defaults.connectTimeoutSec,
  };
}

/** What to type into the first shell of this connection (startup folder and command), or ''. */
function startupFor(input: ConnectInput): string {
  const src = input.profileId ? profileBase(input.profileId) : input;
  return startupInput(src.startupDir, src.startupCommand);
}

/** The only fields a saved session may have, each validated; anything else the UI sends is dropped. */
function cleanProfile(p: Partial<Profile> & Record<string, unknown>, id: string): Profile {
  const text = (v: unknown, max = 500): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const conn = sanitizeConnection(p);
  const kind = sanitizeKind(p.kind);
  // A files-only session never opens a shell, so terminal look and startup command mean nothing for it.
  const terminal = kind === 'sftp' ? {} : sanitizeTerminal(p.terminal);
  return {
    id,
    name: text(p.name, 100) ?? 'Untitled',
    host: text(p.host, 255) ?? '',
    port: Math.min(65535, Math.max(1, Math.round(Number(p.port)) || 22)),
    username: text(p.username, 100) ?? '',
    privateKeyPath: text(p.privateKeyPath, 1000),
    jumpHostId: text(p.jumpHostId, 100),
    folder: sanitizeFolder(p.folder),
    kind,
    startupDir: text(p.startupDir, 1000),
    startupCommand: kind === 'sftp' ? undefined : text(p.startupCommand, 2000),
    ...conn,
    terminal: Object.keys(terminal).length ? terminal : undefined,
  };
}

function profileBase(id: string): Profile {
  const p = getProfile(id);
  if (!p) throw new Error('Saved session not found');
  return p;
}

function readProfileSecret(id: string): string | undefined {
  return readSecret(profileBase(id));
}

/** Turn "we need a secret from the user" failures into a marker the renderer can act on. */
function classifyConnectError(err: unknown, req: ConnectRequest): Error {
  // Jump-host problems, refused logins and cancelled prompts are final answers, not a reason to connect again.
  if (err instanceof JumpHostError || err instanceof AuthFailedError || err instanceof ConnectCancelledError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof KeyPassphraseError) {
    return new Error(`${NEEDS_SECRET}:passphrase${err.reason === 'wrong' ? ':Wrong passphrase' : ''}`);
  }
  return err instanceof Error ? err : new Error(msg);
}

/** Hops to traverse before the destination, outermost first. Jump hosts use their saved credentials. */
function jumpHops(win: BrowserWindow | null, input: ConnectInput): Hop[] {
  const hops: Hop[] = [];
  const seen = new Set<string>(input.profileId ? [input.profileId] : []);
  let id = input.profileId ? getProfile(input.profileId)?.jumpHostId : input.jumpHostId;
  while (id) {
    if (seen.has(id) || seen.size > 5) throw new Error('The jump host chain is circular or longer than 5 hops');
    seen.add(id);
    const req = resolveRequest({ profileId: id });
    hops.unshift({ req, verify: hostVerifier(win, req.host, req.port) });
    id = profileBase(id).jumpHostId;
  }
  return hops;
}

function hostVerifier(win: BrowserWindow | null, host: string, port: number) {
  return async (hex: string): Promise<boolean> => {
    const fp = toBase64(hex);
    const known = knownFingerprint(host, port);
    if (known === fp) return true;
    const opts = win ? [win] : [];
    if (known) {
      await dialog.showMessageBox(...(opts as [BrowserWindow]), {
        type: 'error',
        message: `Host key for ${host}:${port} has CHANGED`,
        detail: `Saved: ${known}\nPresented: ${fp}\n\nThe connection was blocked. This could be a man-in-the-middle attack. If the server was reinstalled, remove its entry from known_hosts.json in the app data folder.`,
        buttons: ['OK'],
      });
      return false;
    }
    const r = await dialog.showMessageBox(...(opts as [BrowserWindow]), {
      type: 'question',
      message: `Trust new host ${host}:${port}?`,
      detail: `Fingerprint:\n${fp}`,
      buttons: ['Trust and connect', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (r.response !== 0) return false;
    trustHost(host, port, fp);
    return true;
  };
}

/* ---------- help ---------- */

/** The only places the Help buttons can open. The window names one by key; it never supplies a URL. */
const HELP_LINKS = {
  manual: 'https://github.com/farookhridoy/tavrix/blob/main/docs/MANUAL.md',
  readme: 'https://github.com/farookhridoy/tavrix#readme',
  issues: 'https://github.com/farookhridoy/tavrix/issues',
  releases: 'https://github.com/farookhridoy/tavrix/releases',
} as const;
type HelpLink = keyof typeof HELP_LINKS;
const isHelpLink = (k: unknown): k is HelpLink => typeof k === 'string' && Object.hasOwn(HELP_LINKS, k);

/** Links clicked inside the manual: web pages open in the default browser; nothing else is ever opened or navigated to. */
function openWebLink(url: string): void {
  try {
    if (new URL(url).protocol === 'https:') void shell.openExternal(url);
  } catch { /* not a URL */ }
}

function sendUi(channel: string): void {
  const w = BrowserWindow.getAllWindows()[0];
  if (w) notify(w.webContents, channel);
}

/* ---------- updates ---------- */

let pendingUpdate: UpdateInfo | null = null;
const HOUR = 3600_000;
/** When the last automatic check started; a window gaining focus re-checks if it has been a while. */
let lastBackgroundCheck = 0;
/** The version the user dismissed with "Later": not shown again until the app restarts or they check manually. */
let laterVersion: string | null = null;

/** Test hooks apply only to unpackaged runs, so a shipped app can only ever ask this project's GitHub feed. */
const feedUrl = (): string => (!app.isPackaged && process.env.TAVRIX_UPDATE_URL) || FEED_URL;

function announceUpdate(): void {
  if (!pendingUpdate) return;
  for (const w of BrowserWindow.getAllWindows()) notify(w.webContents, 'update:available', { ...pendingUpdate, canInstall: canInstall(pendingUpdate), keepBoth: isMac });
}

async function runUpdateCheck(manual: boolean): Promise<void> {
  if (!manual && !getSettings().updateCheck) return;
  if (!manual) lastBackgroundCheck = Date.now();
  else laterVersion = null; // asking explicitly always shows the result
  const r = await checkForUpdate(app.getVersion(), fetch as never, feedUrl());
  if (r.kind === 'available') {
    if (!manual && (getSettings().skippedVersion === r.info.latest || laterVersion === r.info.latest)) return;
    pendingUpdate = r.info;
    announceUpdate();
    if (manual) BrowserWindow.getAllWindows()[0]?.focus();
    return;
  }
  if (!manual) return; // background checks stay silent unless there is something to say
  const win = BrowserWindow.getAllWindows()[0];
  const opts = {
    type: r.kind === 'error' ? ('warning' as const) : ('info' as const),
    message: r.kind === 'current' ? `Tavrix ${r.current} is up to date` : r.kind === 'none' ? 'No releases have been published yet' : 'Could not check for updates',
    detail: r.kind === 'error' ? r.message : r.kind === 'current' ? `The latest release is ${r.latest}.` : undefined,
    buttons: ['OK'],
  };
  if (win) await dialog.showMessageBox(win, opts);
  else await dialog.showMessageBox(opts);
}

/** An update that has been downloaded and checked, ready to install. `staged` is the unpacked Mac app. */
let ready: { version: string; file: string; staged?: string } | null = null;
let downloading: AbortController | null = null;

/** The app to update. An unpackaged run is Electron's own copy, so it only installs where a test says. */
function updateTarget(): string | null {
  if (!app.isPackaged) return process.env.TAVRIX_UPDATE_TARGET || null;
  const bundle = bundleOf(app.getPath('exe'));
  return bundle && installTarget(bundle);
}

const canInstall = (info: UpdateInfo): boolean => Boolean(info.downloadUrl && info.sha256 && (isMac ? updateTarget() : process.platform === 'win32'));

async function discardReady(): Promise<void> {
  const old = ready;
  ready = null;
  if (old?.staged) await fsp.rm(dirname(old.staged), { recursive: true, force: true });
  if (old) await fsp.rm(old.file, { force: true });
}

async function downloadUpdate(onProgress: (done: number, total: number) => void): Promise<void> {
  const info = pendingUpdate;
  if (!info || !canInstall(info) || !isTrustedUrl(info.downloadUrl)) throw new Error('This update has to be downloaded in the browser');
  if (ready?.version === info.latest) return;
  if (downloading) throw new Error('Already downloading');
  downloading = new AbortController();
  try {
    await discardReady();
    const file = join(app.getPath('temp'), 'tavrix-update', `Tavrix-${info.latest}.${isMac ? 'dmg' : 'exe'}`);
    await downloadVerified(info.downloadUrl, info.sha256!, file, fetch as unknown as StreamFetch, onProgress, downloading.signal);
    ready = { version: info.latest, file, staged: isMac ? await stageMac(file, info.latest, updateTarget()!) : undefined };
  } finally {
    downloading = null;
  }
}

/** 'replace' puts the new version where this one is and restarts; 'both' (Mac) installs it beside this one, named by version. */
async function installUpdate(mode: 'replace' | 'both'): Promise<string> {
  const update = ready;
  if (!update) throw new Error('Download the update first');
  if (!isMac) {
    // The normal installer takes over; it closes and replaces the installed copy.
    const problem = await shell.openPath(update.file);
    if (problem) throw new Error(problem);
    setTimeout(() => app.quit(), 500);
    return 'restarting';
  }
  const target = updateTarget()!;
  if (mode === 'both') {
    const path = await keepBoth(update.staged!, target, update.version);
    ready = null;
    await fsp.rm(update.file, { force: true });
    shell.showItemInFolder(path);
    return basename(path);
  }
  const previous = await replaceApp(update.staged!, target);
  ready = null;
  await fsp.rm(update.file, { force: true });
  reopenAfterExit(target, previous);
  setTimeout(() => app.exit(0), 300);
  return 'restarting';
}

const recheckAfterMs = (): number => Number(!app.isPackaged && process.env.TAVRIX_UPDATE_RECHECK_MS) || HOUR;

/** Coming back to the window after a while: look again, so a release published since launch is noticed. */
function recheckOnFocus(): void {
  if (Date.now() - lastBackgroundCheck > recheckAfterMs()) void runUpdateCheck(false);
}

function scheduleUpdateChecks(): void {
  lastBackgroundCheck = Date.now(); // the window's first focus at launch must not trigger a second check; the scheduled one runs shortly
  const first = Number(!app.isPackaged && process.env.TAVRIX_UPDATE_DELAY_MS) || 10_000;
  setTimeout(() => void runUpdateCheck(false), first);
  setInterval(() => void runUpdateCheck(false), 12 * HOUR).unref();
}

/** Ask the window to show/hide a panel or switch the editor to full screen. */
function toggleUi(what: 'sessions' | 'files' | 'editor-full'): void {
  const w = BrowserWindow.getAllWindows()[0];
  if (w) notify(w.webContents, 'ui:toggle', what);
}

const isMac = process.platform === 'darwin';

function showAbout(): void {
  const win = BrowserWindow.getAllWindows()[0];
  const opts = { type: 'info' as const, title: 'About Tavrix', message: `Tavrix ${app.getVersion()}`, detail: 'SSH terminal, file manager and editor.\nOpen source, MIT license.\nhttps://tavrix.farookhridoy.com', buttons: ['OK'] };
  if (win) void dialog.showMessageBox(win, opts);
  else void dialog.showMessageBox(opts);
}

function buildMenu(): void {
  const settingsItem: MenuItemConstructorOptions = {
    label: 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    click: () => { const w = BrowserWindow.getAllWindows()[0]; if (w) notify(w.webContents, 'ui:open-settings'); },
  };
  const updateItems: MenuItemConstructorOptions[] = [
    { label: 'Check for Updates…', click: () => void runUpdateCheck(true) },
    {
      label: 'Check for Updates Automatically',
      type: 'checkbox',
      checked: getSettings().updateCheck,
      click: (item) => saveSettings({ updateCheck: item.checked }),
    },
  ];
  // macOS keeps these under the app's own menu; Windows and Linux have a File menu instead.
  const first: MenuItemConstructorOptions = isMac
    ? {
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          settingsItem,
          { type: 'separator' },
          ...updateItems,
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      }
    : {
        label: 'File',
        submenu: [settingsItem, { type: 'separator' }, ...updateItems, { type: 'separator' }, { role: 'quit' }],
      };
  // On Windows a menu accelerator takes the key before the page sees it, so Ctrl+C would copy instead of interrupting
  // the program running in the terminal, and Ctrl+Z / Ctrl+R would never reach the shell. Keep the entries (and show the
  // keys) but do not register them; the renderer handles copy and paste in the terminal itself.
  const passThrough = (item: MenuItemConstructorOptions): MenuItemConstructorOptions => (isMac ? item : { ...item, registerAccelerator: false });
  const edit: MenuItemConstructorOptions = isMac
    ? { role: 'editMenu' }
    : {
        label: 'Edit',
        submenu: [
          passThrough({ role: 'undo' }),
          passThrough({ role: 'redo' }),
          { type: 'separator' },
          passThrough({ role: 'cut' }),
          passThrough({ role: 'copy' }),
          passThrough({ role: 'paste' }),
          passThrough({ role: 'selectAll' }),
        ],
      };
  const template: MenuItemConstructorOptions[] = [
    first,
    edit,
    {
      label: 'View',
      submenu: [
        // Plain Ctrl+B is tmux's prefix key, so on Windows these use Ctrl+Shift.
        { label: 'Show/Hide Sessions Sidebar', accelerator: isMac ? 'Cmd+B' : 'Ctrl+Shift+B', click: () => toggleUi('sessions') },
        { label: 'Show/Hide File Panel', accelerator: isMac ? 'Cmd+Shift+B' : 'Ctrl+Shift+E', click: () => toggleUi('files') },
        { label: 'Full Screen Editor', accelerator: 'CmdOrCtrl+Shift+F', click: () => toggleUi('editor-full') },
        { type: 'separator' },
        passThrough({ role: 'reload' }),
        passThrough({ role: 'forceReload' }),
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Quick Tour', click: () => sendUi('ui:tour') },
        { label: 'Manual', accelerator: 'F1', click: () => sendUi('ui:manual') },
        { type: 'separator' },
        { label: 'Manual on GitHub', click: () => openWebLink(HELP_LINKS.manual) },
        { label: 'Check for Updates…', click: () => void runUpdateCheck(true) },
        { label: 'Release Notes', click: () => openWebLink(HELP_LINKS.releases) },
        { label: 'Report an Issue…', click: () => openWebLink(HELP_LINKS.issues) },
        ...(isMac ? [] : ([{ type: 'separator' }, { label: 'About Tavrix', click: showAbout }] as MenuItemConstructorOptions[])),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 840,
    // macOS draws its traffic lights over our own title strip; Windows keeps the normal frame and menu bar.
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const } : {}),
    backgroundColor: '#1e1e1e',
    show: !smokeTest,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(join(__dirname, '../../src/renderer/index.html'));
  // The window only ever shows the app's own files. A link the user clicks in the manual (target=_blank) opens in the browser;
  // anything that tries to navigate the window or the manual frame away from the app is simply blocked.
  const appRoot = pathToFileURL(join(__dirname, '../..')).href;
  const blockOutside = (e: { preventDefault(): void }, url: string): void => {
    if (!url.startsWith(appRoot)) e.preventDefault();
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    openWebLink(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => blockOutside(e, url));
  win.webContents.on('will-frame-navigate', (e) => blockOutside(e, e.url));
  if (smokeTest) {
    win.webContents.once('did-finish-load', () => void runSmokeTest(win));
    setTimeout(() => app.exit(2), 45_000).unref();
  }
  win.on('focus', recheckOnFocus);
  win.webContents.on('did-finish-load', announceUpdate); // a window opened after the check still gets the banner
  return win;
}

async function runSmokeTest(win: BrowserWindow): Promise<void> {
  let result: Record<string, unknown>;
  try {
    result = (await win.webContents.executeJavaScript(`(async () => ({
      bridge: typeof window.api?.connect === 'function' && typeof window.api?.platform === 'string',
      platform: window.api?.platform,
      ui: Boolean(document.getElementById('new') && document.getElementById('newSftp') && document.getElementById('sessionList') && document.getElementById('tabbar')),
      notMac: document.body.classList.contains('notmac'),
      sessionsTitle: document.getElementById('tglSessions')?.title,
      terminal: typeof Terminal === 'function',
      profiles: Array.isArray(await window.api.profiles.list()),
      title: document.title,
    }))()`)) as Record<string, unknown>;
  } catch (err) {
    result = { error: err instanceof Error ? err.message : String(err) };
  }
  const ok = result.bridge === true && result.ui === true && result.terminal === true && result.profiles === true;
  const line = JSON.stringify({ ok, version: app.getVersion(), packaged: app.isPackaged, ...result });
  if (smokeOut) {
    try { writeFileSync(smokeOut, line + '\n'); } catch { /* the exit code still tells the story */ }
  }
  console.log('SMOKE ' + line);
  app.exit(ok ? 0 : 1);
}

function publicProfile(p: Profile) {
  const { secret, ...rest } = p;
  return { ...rest, hasSecret: Boolean(secret) };
}

function registerIpc(): void {
  ipcMain.handle('ssh:connect', async (e, input: ConnectInput) => {
    const req = resolveRequest(input);
    const id = randomUUID();
    const session = new Session();
    const win = BrowserWindow.fromWebContents(e.sender);
    // The password is asked for on the live connection (like OpenSSH) instead of connecting, failing, and connecting again.
    const promptSecret: SecretPrompt = (q) =>
      new Promise((resolve) => {
        const reqId = randomUUID();
        secretWaiters.set(reqId, resolve);
        e.sender.once('destroyed', () => resolve(null));
        notify(e.sender, 'ssh:need-secret', { reqId, title: input.title || req.host, ...q });
      });
    try {
      await session.connect(req, hostVerifier(win, req.host, req.port), jumpHops(win, input), promptSecret);
    } catch (err) {
      throw classifyConnectError(err, req);
    }
    sessions.set(id, session);
    e.sender.once('destroyed', () => session.close()); // a closed window ends its sessions
    pendingStartup.set(id, startupFor(input));
    session.onDisconnect(() => {
      pendingStartup.delete(id);
      if (sessions.delete(id)) notify(e.sender, 'ssh:closed', id);
    });
    const home = await session.realpath('.');
    // A tunnel that cannot start (a busy port, say) is reported; the session itself still opens.
    const tunnelErrors: string[] = [];
    for (const spec of (input.profileId && getProfile(input.profileId)?.tunnels) || []) {
      await session.forwards.start(spec).catch((err: Error) => tunnelErrors.push(`port ${spec.bindPort}: ${err.message}`));
    }
    return { id, home, tunnelErrors };
  });
  ipcMain.handle('ssh:open-shell', (e, id: string, cols: number, rows: number) => {
    const session = get(id);
    const opened = session.openShell(
      cols,
      rows,
      (shellId, d) => notify(e.sender, 'ssh:data', id, shellId, d),
      (shellId) => {
        notify(e.sender, 'ssh:shell-closed', id, shellId);
        // Typing `exit` in the last shell ends the session, as before split panes existed.
        if (session.shellCount() === 0) session.close();
      },
    );
    return opened.then((shellId) => {
      // Only the first shell gets the startup folder/command. It is typed like a user would, so it is visible in the terminal.
      const startup = pendingStartup.get(id);
      pendingStartup.delete(id);
      if (startup) session.write(shellId, startup);
      return shellId;
    });
  });
  ipcMain.on('ssh:write', (_e, id: string, shellId: string, data: string) => sessions.get(id)?.write(shellId, data));
  ipcMain.handle('ssh:shell-state', (_e, id: string, shellId: string) => get(id).shellState(String(shellId)));
  ipcMain.handle('ssh:cd', (_e, id: string, shellId: string, path: string) => get(id).changeDir(String(shellId), String(path)));
  ipcMain.on('ssh:resize', (_e, id: string, shellId: string, cols: number, rows: number) => sessions.get(id)?.resize(shellId, cols, rows));
  ipcMain.on('ssh:close-shell', (_e, id: string, shellId: string) => sessions.get(id)?.closeShell(shellId));
  ipcMain.handle('sftp:list', (_e, id: string, path: string) => get(id).list(path));
  // The stat is taken before the bytes are read, so a later change is never mistaken for "unchanged".
  ipcMain.handle('sftp:open', (_e, id: string, path: string) => get(id).openText(path));
  ipcMain.handle('sftp:stat', (_e, id: string, path: string) => get(id).stat(path));
  ipcMain.handle('sftp:create', (_e, id: string, path: string) => get(id).createFile(path));
  ipcMain.handle(
    'sftp:save',
    (_e, id: string, path: string, content: string, expected: FileStat | undefined, force: boolean) =>
      get(id).saveFile(path, content, expected, Boolean(force)),
  );

  ipcMain.handle('sftp:mkdir', (_e, id: string, path: string) => get(id).mkdir(path));
  ipcMain.handle('sftp:rename', (_e, id: string, from: string, to: string) => get(id).rename(from, to));
  ipcMain.handle('sftp:chmod', (_e, id: string, path: string, mode: number) => get(id).chmod(path, mode));
  ipcMain.handle('sftp:remove', (_e, id: string, path: string) => get(id).remove(path));

  const progressSender = (e: IpcMainInvokeEvent, id: string) => {
    let last = 0;
    return (p: Progress) => {
      const now = Date.now();
      if (now - last < 100 && p.done < p.total) return;
      last = now;
      notify(e.sender, 'xfer:progress', id, p);
    };
  };
  const overwriteAsker = (win: BrowserWindow | null) => async (name: string) => {
    const opts = {
      type: 'question' as const,
      message: `"${name}" already exists. Replace it?`,
      buttons: ['Replace', 'Skip'],
      defaultId: 1,
      cancelId: 1,
    };
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    return r.response === 0;
  };

  // locals is omitted when the user picks files through the dialog; drag and drop passes paths.
  ipcMain.handle('xfer:upload', async (e, id: string, remoteDir: string, locals?: string[]) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    let paths = locals;
    if (!paths) {
      const opts = { properties: ['openFile', 'openDirectory', 'multiSelections'] as ('openFile' | 'openDirectory' | 'multiSelections')[] };
      const pick = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (pick.canceled) return null;
      paths = pick.filePaths;
    }
    return get(id).upload(paths, remoteDir, progressSender(e, id), overwriteAsker(win));
  });
  ipcMain.on('xfer:cancel', (_e, id: string) => sessions.get(id)?.cancelTransfer());
  ipcMain.handle('xfer:download', async (e, id: string, remotes: string[]) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = {
      title: 'Choose where to save',
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
      defaultPath: app.getPath('downloads'),
    };
    const pick = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (pick.canceled || !pick.filePaths[0]) return null;
    return get(id).download(remotes, pick.filePaths[0], progressSender(e, id), overwriteAsker(win));
  });

  ipcMain.handle('ssh:disconnect', (_e, id: string) => {
    sessions.get(id)?.close();
    sessions.delete(id);
  });

  // The renderer only says which button was pressed; the URL always comes from what the main process verified.
  ipcMain.handle('update:open', async (_e, kind: 'download' | 'notes') => {
    const url = openTarget(pendingUpdate, kind === 'notes' ? 'notes' : 'download');
    if (url) await shell.openExternal(url);
  });
  ipcMain.handle('update:download', (e) => {
    let last = 0;
    return downloadUpdate((done, total) => {
      const now = Date.now();
      if (now - last < 100 && done < total) return;
      last = now;
      notify(e.sender, 'update:progress', done, total);
    });
  });
  ipcMain.handle('update:cancel', () => downloading?.abort());
  ipcMain.handle('update:install', (_e, mode: unknown) => installUpdate(mode === 'both' ? 'both' : 'replace'));
  ipcMain.handle('update:later', () => {
    laterVersion = pendingUpdate?.latest ?? null;
    pendingUpdate = null;
  });
  ipcMain.handle('update:skip', () => {
    if (pendingUpdate) saveSettings({ skippedVersion: pendingUpdate.latest });
    pendingUpdate = null;
  });

  // Choose a private key file. Opens in ~/.ssh with hidden files shown; only the path goes back to the page.
  ipcMain.handle('keys:pick', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const ssh = join(homedir(), '.ssh');
    const opts = {
      title: 'Choose a private key',
      defaultPath: existsSync(ssh) ? ssh : homedir(),
      properties: ['openFile', 'showHiddenFiles'] as ('openFile' | 'showHiddenFiles')[],
    };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle('keys:inspect', (_e, path: string) => inspectKeyFile(String(path ?? '')));

  ipcMain.on('ssh:secret-reply', (_e, reqId: string, value: string | null) => {
    secretWaiters.get(reqId)?.(typeof value === 'string' ? value : null);
    secretWaiters.delete(reqId);
  });

  ipcMain.handle('help:open', (_e, key: unknown) => {
    if (isHelpLink(key)) openWebLink(HELP_LINKS[key]);
  });
  ipcMain.handle('tour:done', () => {
    saveSettings({ tourSeen: true });
  });

  ipcMain.handle('settings:get', () => ({ ...getSettings(), defaults: { terminal: DEFAULT_TERMINAL, connection: DEFAULT_CONNECTION } }));
  ipcMain.handle('settings:set', (_e, patch: { terminal?: unknown; connection?: unknown }) => {
    // The renderer may change appearance and connection defaults; update-check fields stay under the menu's control.
    const next = saveSettings({ terminal: patch?.terminal, connection: patch?.connection });
    for (const w of BrowserWindow.getAllWindows()) notify(w.webContents, 'settings:changed', next);
    return next;
  });

  ipcMain.handle('fwd:list', (_e, id: string) => get(id).forwards.list());
  ipcMain.handle('fwd:start', async (e, id: string, raw: ForwardSpec, saveTo?: string) => {
    const spec: ForwardSpec = {
      kind: raw.kind,
      bindHost: String(raw.bindHost || '127.0.0.1'),
      bindPort: Number(raw.bindPort),
      destHost: raw.destHost ? String(raw.destHost) : undefined,
      destPort: raw.destPort ? Number(raw.destPort) : undefined,
    };
    if (!['local', 'remote', 'dynamic'].includes(spec.kind)) throw new Error('Unknown tunnel type');
    const loopback = ['127.0.0.1', 'localhost', '::1'].includes(spec.bindHost);
    if (spec.kind !== 'remote' && !loopback) {
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts = {
        type: 'warning' as const,
        message: `Listen on ${spec.bindHost}?`,
        detail: 'Anyone who can reach this Mac on that address will be able to use the tunnel.',
        buttons: ['Listen', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      };
      const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
      if (r.response !== 0) throw new Error('Cancelled');
    }
    const info = await get(id).forwards.start(spec);
    const saved = saveTo ? getProfile(String(saveTo)) : undefined;
    if (saved) setTunnels(saved.id, [...(saved.tunnels ?? []), spec]);
    return info;
  });
  ipcMain.handle('tunnels:list', (_e, profileId: string) => getProfile(String(profileId))?.tunnels ?? []);
  ipcMain.handle('tunnels:remove', (_e, profileId: string, index: number) => {
    const tunnels = getProfile(String(profileId))?.tunnels ?? [];
    setTunnels(String(profileId), tunnels.filter((_t, i) => i !== index));
  });
  ipcMain.handle('fwd:stop', (_e, id: string, fwdId: string) => get(id).forwards.stop(fwdId));

  ipcMain.handle('snippets:list', () => listSnippets());
  ipcMain.handle('snippets:save', (_e, sn: Partial<Snippet>) => {
    if (!sn.name || !sn.text) throw new Error('A snippet needs a name and text');
    const snippet: Snippet = { id: sn.id ?? randomUUID(), name: String(sn.name), text: String(sn.text), run: Boolean(sn.run) };
    saveSnippet(snippet);
    return snippet.id;
  });
  ipcMain.handle('snippets:delete', (_e, id: string) => deleteSnippet(id));

  ipcMain.handle('profiles:list', () => listProfiles().map(publicProfile));
  ipcMain.handle(
    'profiles:save',
    (_e, p: Partial<Profile> & Record<string, unknown>, secret?: string) => {
      const profile = cleanProfile(p, typeof p.id === 'string' && p.id ? p.id : randomUUID());
      if (!profile.host) throw new Error('A host is required');
      if (profile.jumpHostId && (profile.jumpHostId === profile.id || !getProfile(profile.jumpHostId))) {
        throw new Error('Choose a different saved session as the jump host');
      }
      saveProfile(profile, secret || undefined);
      return profile.id;
    },
  );

  ipcMain.handle('profiles:delete', (_e, id: string) => deleteProfile(id));
  ipcMain.handle('profiles:import-ssh-config', () => {
    let text: string;
    try {
      text = readFileSync(join(homedir(), '.ssh', 'config'), 'utf8');
    } catch {
      return { added: 0, skipped: 0 };
    }
    const existing = new Set(listProfiles().map((p) => `${p.username}@${p.host}:${p.port}`));
    let added = 0;
    let skipped = 0;
    const hosts = parseSshConfig(text, homedir(), userInfo().username);
    for (const h of hosts) {
      const key = `${h.username}@${h.host}:${h.port}`;
      if (existing.has(key)) {
        skipped++;
        continue;
      }
      saveProfile({
        id: randomUUID(),
        name: h.alias,
        host: h.host,
        port: h.port,
        username: h.username,
        privateKeyPath: h.privateKeyPath,
      });
      existing.add(key);
      added++;
    }
    // Second pass, once every host has a profile: link ProxyJump aliases (single hop only).
    let jumpsLinked = 0;
    let jumpsUnresolved = 0;
    for (const h of hosts) {
      if (!h.proxyJump) continue;
      const me = listProfiles().find((p) => p.name === h.alias);
      const target = h.proxyJump.includes(',') ? undefined : listProfiles().find((p) => p.name === h.proxyJump);
      if (!me || !target || target.id === me.id || me.jumpHostId) {
        if (!me?.jumpHostId) jumpsUnresolved++;
        continue;
      }
      saveProfile({ ...me, jumpHostId: target.id });
      jumpsLinked++;
    }
    return { added, skipped, jumpsLinked, jumpsUnresolved };
  });
}

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('app.tavrix.desktop'); // taskbar grouping and pinning
  registerIpc();
  buildMenu();
  createWindow();
  if (!smokeTest) scheduleUpdateChecks();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let cleaned = false;
app.on('will-quit', (e) => {
  if (cleaned || !ready || !isMac) return; // downloaded but not installed: do not leave the unpacked copy behind
  e.preventDefault();
  cleaned = true;
  void discardReady().finally(() => app.quit());
});

app.on('window-all-closed', () => {
  for (const s of sessions.values()) s.close();
  if (process.platform !== 'darwin') app.quit();
});
