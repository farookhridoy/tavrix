import { Client, ClientChannel, SFTPWrapper, FileEntryWithStats, utils } from 'ssh2';
import type { AuthHandlerMiddleware } from 'ssh2';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { promises as fsp } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { posix, join as pathJoin, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { Forwards } from './forwards';
import { DEFAULT_CONNECTION } from './prefs';
import { cdInput, LineTracker, PROBE_SCRIPT, shellState } from './foldersync';
import type { CdResult, ShellState } from './foldersync';

/** The private key is encrypted and needs a passphrase ('required'), or the one given did not decrypt it ('wrong'). */
export class KeyPassphraseError extends Error {
  constructor(readonly reason: 'required' | 'wrong') {
    super(reason === 'required' ? 'The private key is encrypted and needs a passphrase' : 'Wrong passphrase for the private key');
    this.name = 'KeyPassphraseError';
  }
}

/** `~` and `~/x` mean the home folder, as in a shell; the file APIs do not do this themselves. */
export function expandHome(path: string): string {
  if (path === '~') return homedir();
  // `~/x` anywhere, and `~\x` as people type it on Windows. Joined, not concatenated, so Windows gets one kind of slash.
  if (path.startsWith('~/') || (process.platform === 'win32' && path.startsWith('~\\'))) return pathJoin(homedir(), path.slice(2));
  return path;
}

export type KeyFileInfo =
  | { kind: 'private'; type: string }
  | { kind: 'private-encrypted' }
  | { kind: 'public' }
  | { kind: 'invalid'; message: string };

/** What a chosen file is, without ever returning its contents: a usable private key, an encrypted one, a public key, or something else. */
export function inspectKeyFile(path: string): KeyFileInfo {
  let data: Buffer;
  try {
    data = readFileSync(expandHome(path));
  } catch (err) {
    return { kind: 'invalid', message: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'File not found' : `Cannot read the file: ${(err as Error).message}` };
  }
  if (data.length > 64 * 1024) return { kind: 'invalid', message: 'This file is too large to be an SSH key' };
  const parsed = utils.parseKey(data);
  if (parsed instanceof Error) {
    return /no passphrase given/i.test(parsed.message) ? { kind: 'private-encrypted' } : { kind: 'invalid', message: 'This does not look like an SSH key file' };
  }
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  return key.isPrivateKey() ? { kind: 'private', type: key.type } : { kind: 'public' };
}

/** Read and validate a private key file, distinguishing a missing/wrong passphrase from an unreadable key. */
export function loadPrivateKey(path: string, passphrase?: string): Buffer {
  const data = readFileSync(expandHome(path));
  const parsed = utils.parseKey(data, passphrase || undefined);
  if (!(parsed instanceof Error)) return data;
  if (/no passphrase given/i.test(parsed.message)) throw new KeyPassphraseError('required');
  if (passphrase && /(bad passphrase|passphrase|decrypt)/i.test(parsed.message)) throw new KeyPassphraseError('wrong');
  throw new Error(`Cannot read private key ${path}: ${parsed.message}`);
}

export interface ConnectRequest {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKeyPath?: string;
  passphrase?: string;
  /** Seconds between keep-alive probes (0 = off). */
  keepAliveSec?: number;
  compression?: boolean;
  connectTimeoutSec?: number;
}

export interface RemoteEntry {
  name: string;
  isDir: boolean;
  isLink: boolean;
  size: number;
  mtime: number;
  /** permission bits (mode & 0o7777) */
  mode: number;
}

export interface FileStat {
  size: number;
  mtime: number;
  mode: number;
}

export type SaveResult = { conflict: false; stat: FileStat | null } | { conflict: true; stat: FileStat | null };

/** SFTP status code for end-of-directory. */
const EOF_CODE = 1;
/** How many directory-read requests to keep outstanding. */
const READDIR_WINDOW = 16;

/** Size of one parallel read request. */
const READ_PIECE = 32 * 1024;

/** Largest file the editor will open; bigger files are for download. */
export const MAX_EDIT_BYTES = 5 * 1024 * 1024;

export interface Progress {
  name: string;
  done: number;
  total: number;
}

export interface TransferResult {
  files: number;
  bytes: number;
  cancelled: boolean;
}

export type OnProgress = (p: Progress) => void;
/** Asked once per top-level item that already exists at the destination. */
export type ConfirmOverwrite = (name: string) => Promise<boolean>;

/** One hop to pass through before the final host (OpenSSH ProxyJump). */
export interface Hop {
  req: ConnectRequest;
  verify: (sha256Hex: string) => Promise<boolean>;
}

/** A failure on a jump host rather than the destination; never a prompt-for-secret case. */
export class JumpHostError extends Error {
  constructor(hop: ConnectRequest, cause: unknown) {
    super(`Jump host ${hop.username}@${hop.host}:${hop.port}: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'JumpHostError';
  }
}

/** Asks the user for a password, or for another answer the server wants (one-time code); null means they cancelled. */
export type SecretPrompt = (q: { label: string; previousFailed: boolean; secret: boolean }) => Promise<string | null>;

/** Login was refused, or this server does not take passwords at all. Not a reason to ask for a password again. */
export class AuthFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthFailedError';
  }
}

export class ConnectCancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'ConnectCancelledError';
  }
}

/** A timeout that is only counted while the program, not the user, is the one being waited for. */
class Deadline {
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly ms: number,
    private readonly onExpire: () => void,
  ) {
    this.resume();
  }
  pause(): void {
    clearTimeout(this.timer);
  }
  resume(): void {
    clearTimeout(this.timer);
    if (this.ms > 0) this.timer = setTimeout(this.onExpire, this.ms);
  }
  stop(): void {
    clearTimeout(this.timer);
  }
  /** Run something that waits for the user (a dialog) without the clock running. */
  async whilePaused<T>(work: () => Promise<T>): Promise<T> {
    this.pause();
    try {
      return await work();
    } finally {
      this.resume();
    }
  }
}

const MAX_PASSWORD_TRIES = 3;

/**
 * Password login on one connection, like OpenSSH: ask the server what it accepts ("none" is not counted as a failed
 * login), try a saved password first, then ask the user, up to three times. Servers that only offer
 * keyboard-interactive get their prompts answered the same way. Reasons for giving up go to `fail` so the caller can
 * report them instead of ssh2's generic "all methods failed".
 */
function makeAuthHandler(req: ConnectRequest, prompt: SecretPrompt, fail: (e: Error) => void): AuthHandlerMiddleware {
  let attempts = 0;
  let password = req.password; // a saved password goes first, without bothering the user
  let gaveUp = false;
  return (authsLeft, _partial, next) => {
    // ssh2 accepts `false` to stop trying, though its type declarations leave it out.
    const stop = (): void => (next as unknown as (v: false) => void)(false);
    const give = (e: Error): void => {
      gaveUp = true;
      fail(e);
      stop();
    };
    if (gaveUp) return void stop();
    if (!authsLeft) return void next('none'); // first call: ssh2 has not heard from the server yet
    const canPassword = authsLeft.includes('password');
    const canKeyboard = authsLeft.includes('keyboard-interactive');
    if (!canPassword && !canKeyboard) {
      return give(new AuthFailedError(`The server does not accept password login (it offers: ${authsLeft.join(', ') || 'nothing'}). Use a private key.`));
    }
    if (attempts >= MAX_PASSWORD_TRIES) return give(new AuthFailedError('Authentication failed'));
    const previousFailed = attempts > 0;
    attempts++;
    const ask = (label: string, secret: boolean): Promise<string | null> => prompt({ label, previousFailed, secret });
    if (canPassword) {
      const answer = attempts === 1 && password !== undefined ? Promise.resolve<string | null>(password) : ask('Password', true);
      answer.then(
        (value) => {
          if (value === null) return give(new ConnectCancelledError());
          password = value;
          next({ type: 'password', username: req.username, password: value });
        },
        (err) => give(err instanceof Error ? err : new Error(String(err))),
      );
      return;
    }
    next({
      type: 'keyboard-interactive',
      username: req.username,
      prompt: (_name, _instructions, _lang, prompts, finish) => {
        void (async () => {
          const answers: string[] = [];
          for (const p of prompts) {
            const isPassword = /password/i.test(p.prompt);
            const value = isPassword && attempts === 1 && password !== undefined ? password : await ask(p.prompt.replace(/[:\s]+$/, '') || 'Password', !p.echo);
            if (value === null) {
              gaveUp = true; // answer nothing; the server refuses and the handler is called once more to stop
              fail(new ConnectCancelledError());
              return finish([]);
            }
            if (isPassword) password = value;
            answers.push(value);
          }
          finish(answers);
        })().catch(() => finish([]));
      },
    });
  };
}

function connectClient(
  client: Client,
  req: ConnectRequest,
  verifyHost: (sha256Hex: string) => Promise<boolean>,
  sock?: Duplex,
  promptSecret?: SecretPrompt,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let authError: Error | undefined;
    // Our own clock instead of ssh2's, so time spent in the host-key dialog or typing a password does not count.
    const deadline = new Deadline((req.connectTimeoutSec ?? DEFAULT_CONNECTION.connectTimeoutSec) * 1000, () => {
      reject(new Error('Timed out while waiting for handshake'));
      client.destroy();
    });
    client.once('ready', () => {
      deadline.stop();
      resolve();
    });
    // Stay subscribed for the life of the client: ssh2 may report more than one error (for example a keep-alive timeout
    // followed by "connection lost"), and an error event nobody listens to would crash the app. Rejecting twice is harmless;
    // a dropped connection is reported through the 'close' event.
    client.on('error', (err: Error & { level?: string }) => {
      deadline.stop();
      reject(err.level === 'client-authentication' && authError ? authError : err);
    });
    const prompt: SecretPrompt | undefined = promptSecret && !req.privateKeyPath ? (q) => deadline.whilePaused(() => promptSecret(q)) : undefined;
    client.connect({
      host: req.host,
      port: req.port,
      username: req.username,
      password: prompt ? undefined : req.password,
      authHandler: prompt ? makeAuthHandler(req, prompt, (e) => void (authError ??= e)) : undefined,
      privateKey: req.privateKeyPath ? loadPrivateKey(req.privateKeyPath, req.passphrase) : undefined,
      passphrase: req.passphrase,
      sock,
      readyTimeout: 0, // replaced by the deadline above
      // A dead link is noticed after about three missed probes instead of hanging; 0 turns this off.
      keepaliveInterval: (req.keepAliveSec ?? DEFAULT_CONNECTION.keepAliveSec) * 1000,
      keepaliveCountMax: 3,
      algorithms: req.compression ? { compress: ['zlib@openssh.com', 'zlib', 'none'] } : undefined,
      hostHash: 'sha256',
      // ssh2 uses the callback when the function returns undefined.
      hostVerifier: ((hash: string, cb: (ok: boolean) => void): undefined => {
        deadline.whilePaused(() => verifyHost(hash)).then(cb, () => cb(false));
      }) as unknown as (hash: string) => boolean,
    });
  });
}

/** How long the folder helper may take to answer before this server counts as not supporting it. */
const PROBE_TIMEOUT_MS = 8000;

export class Session {
  private client = new Client();
  private jumpClients: Client[] = [];
  private shells = new Map<string, ClientChannel>();
  private lines = new Map<string, LineTracker>();
  /** The invisible channel that looks up folders; opened on first use, null once this server turned out not to support it. */
  private helper?: Promise<ClientChannel> | null;
  private probeQueue: Promise<unknown> = Promise.resolve();
  private sftpHandle?: SFTPWrapper;
  private cancelled = false;
  readonly forwards = new Forwards(this.client);

  /** Connect to req, passing through each hop in order (outermost first). */
  async connect(req: ConnectRequest, verifyHost: Hop['verify'], jumps: Hop[] = [], promptSecret?: SecretPrompt): Promise<void> {
    const chain: Hop[] = [...jumps, { req, verify: verifyHost }];
    let via: Client | undefined;
    try {
      for (let i = 0; i < chain.length; i++) {
        const hop = chain[i];
        const last = i === chain.length - 1;
        const client = last ? this.client : new Client();
        if (!last) this.jumpClients.push(client);
        try {
          const sock = via ? await this.openChannel(via, hop.req) : undefined;
          // A jump host may ask for a password too; say which server is asking.
          const ask: SecretPrompt | undefined =
            promptSecret && !last ? (q) => promptSecret({ ...q, label: `${q.label} (jump host ${hop.req.username}@${hop.req.host})` }) : promptSecret;
          await connectClient(client, hop.req, hop.verify, sock, ask);
          // Send keystrokes and pastes at once, as OpenSSH does for interactive sessions. ssh2 leaves Nagle's algorithm on,
          // which can hold the last part of a paste until the server acknowledges the part before it.
          client.setNoDelay(true);
        } catch (err) {
          throw last ? err : new JumpHostError(hop.req, err);
        }
        via = client;
      }
    } catch (err) {
      this.close();
      throw err;
    }
  }

  private openChannel(via: Client, to: ConnectRequest): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      via.forwardOut('127.0.0.1', 0, to.host, to.port, (err, channel) => (err ? reject(err) : resolve(channel)));
    });
  }

  /** Called once if the connection to the destination ends (dropped or closed). */
  onDisconnect(cb: () => void): void {
    this.client.once('close', cb);
  }

  openShell(
    cols: number,
    rows: number,
    onData: (shellId: string, d: string) => void,
    onClose: (shellId: string) => void,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      this.client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
        if (err) return reject(err);
        const id = randomUUID();
        this.shells.set(id, stream);
        this.lines.set(id, new LineTracker());
        stream.on('error', () => {}); // the channel's 'close' event reports the end
        // A character can be split between two packets, so decode the stream as a whole, not packet by packet.
        const decoder = new StringDecoder('utf8');
        stream.on('data', (d: Buffer) => onData(id, decoder.write(d)));
        stream.on('close', () => {
          this.shells.delete(id);
          this.lines.delete(id);
          onClose(id);
        });
        resolve(id);
      });
    });
  }

  shellCount(): number {
    return this.shells.size;
  }

  write(shellId: string, data: string): void {
    this.lines.get(shellId)?.feed(data);
    this.shells.get(shellId)?.write(data);
  }

  /** Whether a terminal is at its prompt, and in which folder. One question at a time. */
  shellState(shellId: string): Promise<ShellState> {
    const next = this.probeQueue.then(async (): Promise<ShellState> => {
      const before = [...this.shells.keys()];
      const index = before.indexOf(shellId);
      if (index < 0) return { state: 'busy' };
      const output = await this.probe();
      if (output === null) return { state: 'unsupported' };
      return shellState(output, index, before.length);
    });
    this.probeQueue = next.catch(() => {});
    return next;
  }

  /** Type `cd` into a terminal, but only if it is waiting at an empty prompt. */
  async changeDir(shellId: string, path: string): Promise<CdResult> {
    const input = cdInput(path);
    if (!input) return 'bad-path';
    if (!this.lines.get(shellId)?.empty) return 'typing';
    const s = await this.shellState(shellId);
    if (s.state !== 'prompt') return s.state;
    if (s.cwd === path) return 'same';
    if (!this.lines.get(shellId)?.empty) return 'typing'; // something was typed while we were asking
    this.write(shellId, input);
    return 'ok';
  }

  private openHelper(): Promise<ClientChannel> {
    return new Promise((resolve, reject) => {
      this.client.exec('exec /bin/sh', (err, stream) => {
        if (err) return reject(err);
        stream.on('error', () => {});
        stream.stderr.resume();
        stream.write(PROBE_SCRIPT);
        resolve(stream);
      });
    });
  }

  /** The probe's output, or null if this server cannot answer (no exec allowed, no usable `ps`, no reply). */
  private async probe(): Promise<string | null> {
    if (this.helper === null) return null;
    let stream: ClientChannel | undefined;
    try {
      stream = await (this.helper ??= this.openHelper());
      return await this.askHelper(stream);
    } catch {
      this.helper = null;
      stream?.close();
      return null;
    }
  }

  private askHelper(stream: ClientChannel): Promise<string> {
    return new Promise((resolve, reject) => {
      const token = randomUUID();
      const decoder = new StringDecoder('utf8');
      let output = '';
      const finish = (err?: Error): void => {
        clearTimeout(timer);
        stream.off('data', onData);
        stream.off('close', onClose);
        if (err) reject(err);
        else resolve(output);
      };
      const onClose = (): void => finish(new Error('The helper ended'));
      const onData = (d: Buffer): void => {
        output += decoder.write(d);
        if (output.includes(`E ${token}\n`)) finish();
        else if (output.length > 1_000_000) finish(new Error('Unexpected output'));
      };
      const timer = setTimeout(() => finish(new Error('No answer')), PROBE_TIMEOUT_MS);
      stream.on('data', onData);
      stream.on('close', onClose);
      if (stream.destroyed || !stream.writable) return onClose();
      stream.write(`tavrix_probe ${token}\n`);
    });
  }

  resize(shellId: string, cols: number, rows: number): void {
    this.shells.get(shellId)?.setWindow(rows, cols, 0, 0);
  }

  closeShell(shellId: string): void {
    this.shells.get(shellId)?.close();
  }

  private sftp(): Promise<SFTPWrapper> {
    if (this.sftpHandle) return Promise.resolve(this.sftpHandle);
    return new Promise((resolve, reject) => {
      this.client.sftp((err, s) => {
        if (err) return reject(err);
        this.sftpHandle = s;
        s.once('close', () => {
          if (this.sftpHandle === s) this.sftpHandle = undefined;
        });
        resolve(s);
      });
    });
  }

  async list(path: string): Promise<RemoteEntry[]> {
    const items = await this.readDirPipelined(path);
    return items
      .map((i) => ({
        name: i.filename,
        isDir: i.attrs.isDirectory(),
        isLink: i.attrs.isSymbolicLink(),
        size: i.attrs.size,
        mtime: i.attrs.mtime,
        mode: i.attrs.mode & 0o7777,
      }))
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  }

  /**
   * Read a directory with several READDIR requests in flight at once. The server hands out successive batches
   * in the order it receives the requests, so batch i is the i-th reply; reading one batch per round trip made
   * big folders cost dozens of round trips on a slow link.
   */
  private async readDirPipelined(path: string): Promise<FileEntryWithStats[]> {
    const s = await this.sftp();
    const handle = await this.call<Buffer>((sf, cb) => sf.opendir(path, cb));
    const batches: FileEntryWithStats[][] = [];
    let issued = 0;
    let inFlight = 0;
    let finished = false;
    let failure: Error | undefined;
    try {
      await new Promise<void>((resolve) => {
        const pump = (): void => {
          while (!finished && inFlight < READDIR_WINDOW) {
            const index = issued++;
            inFlight++;
            s.readdir(handle, (err, list) => {
              inFlight--;
              if (err) {
                finished = true; // EOF or a real error: stop asking for more
                if ((err as { code?: number }).code !== EOF_CODE) failure ??= err;
              } else if (list) {
                batches[index] = list;
              }
              if (inFlight === 0 && finished) resolve();
              else pump();
            });
          }
        };
        pump();
      });
    } finally {
      s.close(handle, () => {}); // nothing depends on the close, so do not wait a round trip for it
    }
    if (failure) throw failure;
    return batches.flat();
  }


  private async call<T>(fn: (s: SFTPWrapper, cb: (err: Error | null | undefined, v?: T) => void) => void): Promise<T> {
    const s = await this.sftp();
    return new Promise<T>((resolve, reject) => fn(s, (err, v) => (err ? reject(err) : resolve(v as T))));
  }

  async exists(path: string): Promise<boolean> {
    try {
      await this.call((s, cb) => s.lstat(path, (e) => cb(e)));
      return true;
    } catch {
      return false;
    }
  }

  async mkdir(path: string): Promise<void> {
    await this.call<void>((s, cb) => s.mkdir(path, (e) => cb(e)));
  }

  async rename(from: string, to: string): Promise<void> {
    if (await this.exists(to)) throw new Error(`${posix.basename(to)} already exists`);
    await this.call<void>((s, cb) => s.rename(from, to, (e) => cb(e)));
  }

  async chmod(path: string, mode: number): Promise<void> {
    await this.call<void>((s, cb) => s.chmod(path, mode, (e) => cb(e)));
  }

  /** Delete a file or a directory tree. Symlinks are removed, never followed. */
  async remove(path: string): Promise<void> {
    const clean = posix.normalize(path);
    if (clean === '/' || clean === '.' || clean === '') throw new Error('Refusing to delete the root or an empty path');
    const st = await this.call<import('ssh2').Stats>((s, cb) => s.lstat(clean, cb));
    if (!st.isDirectory()) {
      await this.call<void>((s, cb) => s.unlink(clean, (e) => cb(e)));
      return;
    }
    for (const child of await this.list(clean)) await this.remove(posix.join(clean, child.name));
    await this.call<void>((s, cb) => s.rmdir(clean, (e) => cb(e)));
  }

  private async transferAll(
    plan: { src: string; dst: string; dir: boolean; size: number; mode?: number }[],
    kind: 'up' | 'down',
    onProgress: OnProgress,
  ): Promise<TransferResult> {
    this.cancelled = false;
    const total = plan.reduce((n, p) => n + p.size, 0);
    let done = 0;
    let files = 0;
    for (const p of plan) {
      if (this.cancelled) break;
      const name = basename(kind === 'up' ? p.src : p.dst);
      if (p.dir) {
        if (kind === 'up') {
          if (!(await this.exists(p.dst))) await this.mkdir(p.dst);
        } else {
          await fsp.mkdir(p.dst, { recursive: true });
        }
        continue;
      }
      const base = done;
      try {
        await this.call<void>((s, cb) => {
          const opts = { step: (t: number) => onProgress({ name, done: base + t, total }), mode: p.mode };
          if (kind === 'up') s.fastPut(p.src, p.dst, opts, (e) => cb(e));
          else s.fastGet(p.src, p.dst, opts, (e) => cb(e));
        });
        // fastGet creates local files with default permissions; keep the remote ones (e.g. an executable script).
        if (kind === 'down' && p.mode !== undefined) await fsp.chmod(p.dst, p.mode);
      } catch (err) {
        if (!this.cancelled) throw err;
        // Cancelled mid-file: the SFTP channel was closed, so remove the partial destination.
        if (kind === 'down') await fsp.rm(p.dst, { force: true });
        else await this.remove(p.dst).catch(() => {});
        break;
      }
      done += p.size;
      files++;
      onProgress({ name, done, total });
    }
    return { files, bytes: done, cancelled: this.cancelled };
  }

  /** Abort the running transfer: stop after the current file and close the SFTP channel to interrupt it. */
  cancelTransfer(): void {
    this.cancelled = true;
    this.sftpHandle?.end();
    this.sftpHandle = undefined;
  }

  /** Upload local files/folders into remoteDir. Symlinks are skipped. */
  async upload(
    locals: string[],
    remoteDir: string,
    onProgress: OnProgress,
    confirmOverwrite: ConfirmOverwrite,
  ): Promise<TransferResult> {
    const plan: { src: string; dst: string; dir: boolean; size: number; mode?: number }[] = [];
    const walk = async (src: string, dst: string): Promise<void> => {
      const st = await fsp.lstat(src);
      if (st.isDirectory()) {
        plan.push({ src, dst, dir: true, size: 0 });
        for (const n of await fsp.readdir(src)) await walk(pathJoin(src, n), posix.join(dst, n));
      } else if (st.isFile()) {
        plan.push({ src, dst, dir: false, size: st.size, mode: st.mode & 0o777 });
      }
    };
    for (const local of locals) {
      const dst = posix.join(remoteDir, basename(local));
      if ((await this.exists(dst)) && !(await confirmOverwrite(basename(local)))) continue;
      await walk(local, dst);
    }
    return this.transferAll(plan, 'up', onProgress);
  }

  /** Download remote files/folders into localDir. Remote symlinks are skipped. */
  async download(
    remotes: string[],
    localDir: string,
    onProgress: OnProgress,
    confirmOverwrite: ConfirmOverwrite,
  ): Promise<TransferResult> {
    const plan: { src: string; dst: string; dir: boolean; size: number; mode?: number }[] = [];
    const walk = async (src: string, dst: string): Promise<void> => {
      const st = await this.call<import('ssh2').Stats>((s, cb) => s.lstat(src, cb));
      if (st.isDirectory()) {
        plan.push({ src, dst, dir: true, size: 0 });
        for (const c of await this.list(src)) await walk(posix.join(src, c.name), pathJoin(dst, c.name));
      } else if (st.isFile()) {
        plan.push({ src, dst, dir: false, size: st.size, mode: st.mode & 0o777 });
      }
    };
    for (const remote of remotes) {
      const dst = pathJoin(localDir, posix.basename(remote));
      const taken = await fsp.lstat(dst).then(() => true, () => false);
      if (taken && !(await confirmOverwrite(posix.basename(remote)))) continue;
      await walk(remote, dst);
    }
    return this.transferAll(plan, 'down', onProgress);
  }

  async realpath(path: string): Promise<string> {
    const s = await this.sftp();
    return new Promise((resolve, reject) => s.realpath(path, (e, p) => (e ? reject(e) : resolve(p))));
  }

  /** Size, modification time (seconds) and permission bits; null when the path does not exist. */
  async stat(path: string): Promise<FileStat | null> {
    try {
      const st = await this.call<import('ssh2').Stats>((s, cb) => s.stat(path, cb));
      return { size: st.size, mtime: st.mtime, mode: st.mode & 0o7777 };
    } catch (err) {
      if ((err as { code?: number }).code === 2) return null; // SFTP NO_SUCH_FILE
      throw err;
    }
  }

  /** Create an empty file (0644). Fails if it already exists. */
  async createFile(path: string): Promise<void> {
    const handle = await this.call<Buffer>((s, cb) => s.open(path, 'wx', 0o644, cb));
    await this.call<void>((s, cb) => s.close(handle, (e) => cb(e)));
  }

  /**
   * Read a text file for editing, with the stat it was read under. Refuses files that would not survive a text
   * round trip. The stat and the open go out together and the data is read in parallel 32 KB pieces, so a file
   * costs about two round trips however large it is. If the file changes while it is read, the saved stat no
   * longer matches and the next save is treated as a conflict.
   */
  async openText(path: string): Promise<{ content: string; stat: FileStat }> {
    const s = await this.sftp();
    const [stat, opened] = await Promise.all([
      this.stat(path),
      this.call<Buffer>((sf, cb) => sf.open(path, 'r', cb)).then((h) => ({ h }), (error: Error) => ({ error })),
    ]);
    const handle = 'h' in opened ? opened.h : undefined;
    const closeHandle = (): void => {
      if (handle) s.close(handle, () => {}); // nothing depends on the close, so do not wait for it
    };
    try {
      if (!stat) throw new Error(`${path} does not exist`);
      if ('error' in opened) throw opened.error;
      if (stat.size > MAX_EDIT_BYTES) {
        throw new Error(`This file is ${(stat.size / 1048576).toFixed(1)} MB, too large to edit here (limit ${MAX_EDIT_BYTES / 1048576} MB). Download it instead.`);
      }
      const buf = Buffer.alloc(stat.size);
      const readPiece = async (offset: number): Promise<number> => {
        const end = Math.min(offset + READ_PIECE, stat.size);
        let at = offset;
        while (at < end) {
          const n = await this.call<number>((sf, cb) => sf.read(opened.h, buf, at, end - at, at, (e, bytes) => cb(e, bytes)));
          if (!n) break; // the file got shorter than its stat said
          at += n;
        }
        return at;
      };
      const reads: Promise<number>[] = [];
      for (let offset = 0; offset < stat.size; offset += READ_PIECE) reads.push(readPiece(offset));
      await Promise.all(reads);
      if (buf.includes(0)) throw new Error('This looks like a binary file; saving it as text would corrupt it. Download it instead.');
      try {
        return { content: new TextDecoder('utf-8', { fatal: true }).decode(buf), stat };
      } catch {
        throw new Error('This file is not valid UTF-8 text; saving it would corrupt it. Download it instead.');
      }
    } finally {
      closeHandle();
    }
  }

  async readFile(path: string): Promise<string> {
    return (await this.openText(path)).content;
  }

  /**
   * Replace a file without ever leaving it half written: write a temporary file next to it, then rename it over the original,
   * so a dropped connection or a full disk keeps the old content. Where that would change what the file is (another owner or
   * group) or cannot be done (read-only folder, no atomic rename on the server), the file is written in place instead.
   */
  async writeFile(path: string, content: string): Promise<void> {
    const data = Buffer.from(content, 'utf8');
    const target = await this.resolveLink(path);
    if (target === undefined || !(await this.replaceFile(target, data))) await this.writeInPlace(path, data);
  }

  /** The file a path really points to, or undefined if a symlink cannot be followed. */
  private async resolveLink(path: string): Promise<string | undefined> {
    const lstat = (p: string) => this.call<import('ssh2').Stats>((s, cb) => s.lstat(p, cb)).catch(() => undefined);
    if (!(await lstat(path))?.isSymbolicLink()) return path;
    const real = await this.realpath(path).catch(() => undefined);
    // Some servers answer realpath without following the link; renaming over that would replace the link itself.
    return real !== undefined && (await lstat(real))?.isFile() ? real : undefined;
  }

  /** False means "not done, write in place": the original has not been touched. Failures while writing the content throw. */
  private async replaceFile(path: string, data: Buffer): Promise<boolean> {
    const original = await this.call<import('ssh2').Stats>((s, cb) => s.stat(path, cb)).catch(() => undefined);
    if (!original?.isFile()) return false;
    // A rename would get past a file that is not writable for us; let the in-place write report that instead.
    const writable = await this.call<Buffer>((s, cb) => s.open(path, 'r+', cb)).catch(() => undefined);
    if (!writable) return false;
    await this.call<void>((s, cb) => s.close(writable, (e) => cb(e)));
    const temp = posix.join(posix.dirname(path), `.${posix.basename(path).slice(0, 48)}.tavrix-${randomUUID().slice(0, 8)}`);
    const handle = await this.call<Buffer>((s, cb) => s.open(temp, 'wx', { mode: 0o600 }, cb)).catch(() => undefined);
    if (!handle) return false;
    let renamed = false;
    try {
      try {
        if (data.length) await this.call<void>((s, cb) => s.write(handle, data, 0, data.length, 0, (e) => cb(e)));
      } finally {
        await this.call<void>((s, cb) => s.close(handle, (e) => cb(e)));
      }
      const made = await this.call<import('ssh2').Stats>((s, cb) => s.stat(temp, cb));
      if (made.uid !== original.uid || made.gid !== original.gid) {
        const owned = await this.call<void>((s, cb) => s.chown(temp, original.uid, original.gid, (e) => cb(e))).then(() => true, () => false);
        if (!owned) return false;
      }
      await this.chmod(temp, original.mode & 0o7777); // after chown, which clears the set-id bits
      renamed = await this.call<void>((s, cb) => s.ext_openssh_rename(temp, path, (e) => cb(e))).then(() => true, () => false);
      return renamed;
    } finally {
      if (!renamed) await this.call<void>((s, cb) => s.unlink(temp, (e) => cb(e))).catch(() => {});
    }
  }

  private async writeInPlace(path: string, data: Buffer): Promise<void> {
    await this.call<void>((s, cb) => s.writeFile(path, data, (e) => cb(e)));
  }

  /**
   * Save unless the file changed (or vanished) since `expected` was recorded. `force` skips the check.
   * The check and the write are separate SFTP calls, so a change landing in between is still possible.
   */
  async saveFile(path: string, content: string, expected: FileStat | undefined, force: boolean): Promise<SaveResult> {
    if (!force && expected) {
      const cur = await this.stat(path);
      if (!cur || cur.size !== expected.size || cur.mtime !== expected.mtime) return { conflict: true, stat: cur };
    }
    await this.writeFile(path, content);
    return { conflict: false, stat: await this.stat(path) };
  }

  close(): void {
    void this.forwards.closeAll();
    this.client.end();
    for (const c of this.jumpClients) c.end();
    this.jumpClients = [];
  }
}
