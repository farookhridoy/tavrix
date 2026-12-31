/** Downloading an update and putting it in place. No Electron imports, so it can be tested on its own. */
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { constants, createWriteStream, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const BUNDLE_ID = 'app.tavrix.desktop';

export type StreamFetch = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | null;
}>;

/** Save `url` to `dest`. The file only stays if its SHA-256 is the one GitHub lists for that release file. */
export async function downloadVerified(
  url: string,
  sha256: string,
  dest: string,
  fetchImpl: StreamFetch,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const part = dest + '.part';
  await fsp.mkdir(dirname(dest), { recursive: true });
  // A connection that stops sending must not leave the bar waiting indefinitely.
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), 30_000);
  const any = AbortSignal.any([signal, stalled.signal]);
  try {
    const res = await fetchImpl(url, { signal: any, headers: { Accept: 'application/octet-stream' } });
    if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    const hash = createHash('sha256');
    const out = createWriteStream(part);
    const failed = new Promise<never>((_r, reject) => out.once('error', reject));
    failed.catch(() => {});
    let done = 0;
    try {
      for await (const chunk of res.body) {
        any.throwIfAborted();
        clearTimeout(timer);
        timer = setTimeout(() => stalled.abort(), 30_000);
        hash.update(chunk);
        done += chunk.length;
        if (!out.write(chunk)) await Promise.race([new Promise((r) => out.once('drain', r)), failed]);
        onProgress(done, total);
      }
      await Promise.race([new Promise<void>((r) => out.end(() => r())), failed]);
    } finally {
      out.destroy();
    }
    if (hash.digest('hex') !== sha256) throw new Error('The downloaded file is not the one that was published; it was deleted');
    await fsp.rename(part, dest);
  } catch (err) {
    await fsp.rm(part, { force: true });
    if (signal.aborted) throw new Error('Cancelled');
    if (stalled.signal.aborted) throw new Error('The download stopped');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** The .app a running program belongs to: /Applications/Tavrix.app/Contents/MacOS/Tavrix → /Applications/Tavrix.app */
export function bundleOf(execPath: string): string | null {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return m ? m[1] : null;
}

/** Where an update goes: over the running copy, or to Applications when that one is on a disk image or a temporary read-only copy. */
export function installTarget(bundle: string): string {
  return bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/') ? '/Applications/Tavrix.app' : bundle;
}

async function plist(app: string, key: string): Promise<string> {
  return (await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Contents/Info.plist')])).stdout.trim();
}

/** Copy the app out of a disk image to a hidden folder beside `target`, after checking it is an intact Tavrix of that version. */
export async function stageMac(dmg: string, version: string, target: string): Promise<string> {
  const folder = dirname(target);
  await fsp.access(folder, constants.W_OK).catch(() => {
    throw new Error(`Tavrix may not write to ${folder}`);
  });
  // Left over if Tavrix was killed in the middle of an update. A day old, so never one that is still in progress.
  for (const name of await fsp.readdir(folder)) {
    if (!/^\.tavrix-update-\w{6}$/.test(name)) continue;
    const st = await fsp.stat(join(folder, name)).catch(() => undefined);
    if (st && Date.now() - st.mtimeMs > 86_400_000) await fsp.rm(join(folder, name), { recursive: true, force: true }).catch(() => {});
  }
  const mount = await fsp.mkdtemp(join(dirname(dmg), 'mount-'));
  const stage = await fsp.mkdtemp(join(folder, '.tavrix-update-'));
  try {
    await run('/usr/bin/hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount]);
    const app = join(stage, 'Tavrix.app');
    try {
      await run('/usr/bin/ditto', [join(mount, 'Tavrix.app'), app]);
    } finally {
      await run('/usr/bin/hdiutil', ['detach', mount, '-force']).catch(() => {});
    }
    const [id, v] = [await plist(app, 'CFBundleIdentifier'), await plist(app, 'CFBundleShortVersionString')];
    if (id !== BUNDLE_ID || v !== version) throw new Error(`The download contains ${id} ${v}, not Tavrix ${version}`);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    return app;
  } catch (err) {
    await fsp.rm(stage, { recursive: true, force: true });
    throw err;
  } finally {
    await fsp.rmdir(mount).catch(() => {});
  }
}

/** Put the staged app in place of `target`. Returns the folder holding the previous copy, or null if there was none. */
export async function replaceApp(staged: string, target: string): Promise<string | null> {
  const old = join(dirname(staged), 'previous.app');
  const had = await fsp.rename(target, old).then(() => true, (err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return false;
    throw err;
  });
  try {
    await fsp.rename(staged, target);
  } catch (err) {
    if (had) await fsp.rename(old, target);
    throw err;
  }
  if (had) return dirname(staged);
  await fsp.rm(dirname(staged), { recursive: true, force: true });
  return null;
}

/** Install the staged app next to the current one, with the version in its name. Returns its path. */
export async function keepBoth(staged: string, target: string, version: string): Promise<string> {
  const path = join(dirname(target), `Tavrix ${version}.app`);
  if (await fsp.stat(path).then(() => true, () => false)) throw new Error(`${posix.basename(path)} is already there`);
  await fsp.rename(staged, path);
  await fsp.rm(dirname(staged), { recursive: true, force: true });
  return path;
}

/** After this process has ended: delete the previous copy and open the new one. */
export function reopenAfterExit(app: string, previous: string | null): void {
  const script = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; if [ -n "$3" ]; then rm -rf -- "$3"; fi; exec /usr/bin/open "$2"';
  spawn('/bin/sh', ['-c', script, 'sh', String(process.pid), app, previous ?? ''], { detached: true, stdio: 'ignore', cwd: homedir() }).unref();
}
