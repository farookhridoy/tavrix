import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleOf, downloadVerified, installTarget, keepBoth, replaceApp, stageMac, StreamFetch } from './updateinstall';

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const serve = (chunks: Buffer[], status = 200): StreamFetch => async () => ({
  ok: status === 200, status, headers: { get: () => String(chunks.reduce((n, c) => n + c.length, 0)) },
  body: (async function* () { yield* chunks; })(),
});
const inTemp = async (work: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'tavrix-upd-'));
  try { await work(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test('a download is kept only if its checksum matches', () => inTemp(async (dir) => {
  const parts = [Buffer.alloc(200_000, 1), Buffer.alloc(100_000, 2)];
  const dest = join(dir, 'sub', 'a.dmg');
  const seen: number[] = [];
  const never = new AbortController().signal;
  await downloadVerified('u', sha(Buffer.concat(parts)), dest, serve(parts), (d) => seen.push(d), never);
  assert.deepEqual(readFileSync(dest), Buffer.concat(parts));
  assert.deepEqual(seen, [200_000, 300_000]);
  const other = join(dir, 'b.dmg');
  await assert.rejects(downloadVerified('u', '0'.repeat(64), other, serve(parts), () => {}, never), /not the one that was published/);
  await assert.rejects(downloadVerified('u', '0'.repeat(64), other, serve([], 404), () => {}, never), /404/);
  const stop = new AbortController();
  await assert.rejects(downloadVerified('u', sha(Buffer.concat(parts)), other, serve(parts), () => stop.abort(), stop.signal), /Cancelled/);
  assert.deepEqual(readdirSync(dir), ['sub'], 'nothing left behind');
}));

test('where the update goes', () => {
  assert.equal(bundleOf('/Applications/Tavrix.app/Contents/MacOS/Tavrix'), '/Applications/Tavrix.app');
  assert.equal(bundleOf('/usr/bin/node'), null);
  assert.equal(installTarget('/Users/me/Applications/Tavrix.app'), '/Users/me/Applications/Tavrix.app');
  assert.equal(installTarget('/Volumes/Tavrix 1.0.0/Tavrix.app'), '/Applications/Tavrix.app');
  assert.equal(installTarget('/private/var/folders/x/AppTranslocation/y/d/Tavrix.app'), '/Applications/Tavrix.app');
});

test('replace, keep both, and refusing a wrong app, with real disk images', { skip: process.platform === 'darwin' ? false : 'Mac only' }, () => inTemp(async (dir) => {
  const make = (at: string, version: string, id = 'app.tavrix.desktop'): void => {
    mkdirSync(join(at, 'Contents/MacOS'), { recursive: true });
    writeFileSync(join(at, 'Contents/Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleExecutable</key><string>Tavrix</string></dict></plist>`);
    writeFileSync(join(at, 'Contents/MacOS/Tavrix'), '#!/bin/sh\n', { mode: 0o755 });
    execFileSync('codesign', ['-s', '-', at], { stdio: 'ignore' });
  };
  const image = (version: string, id?: string): string => {
    const src = mkdtempSync(join(dir, 'src-'));
    make(join(src, 'Tavrix.app'), version, id);
    const dmg = join(dir, `${id ?? 'ok'}-${version}.dmg`);
    execFileSync('hdiutil', ['create', '-srcfolder', src, '-volname', 'Tavrix test', '-quiet', dmg]);
    return dmg;
  };
  const apps = join(dir, 'Applications');
  const target = join(apps, 'Tavrix.app');
  make(target, '1.0.0');
  const versionAt = (p: string): string | undefined => /String<\/key><string>([\d.]+)/.exec(readFileSync(join(p, 'Contents/Info.plist'), 'utf8'))?.[1];
  const good = image('2.0.0');

  const previous = await replaceApp(await stageMac(good, '2.0.0', target), target);
  assert.equal(versionAt(target), '2.0.0');
  assert.ok(previous && versionAt(join(previous, 'previous.app')) === '1.0.0', 'the old copy is kept until the app has closed');
  rmSync(previous as string, { recursive: true });

  assert.equal(await keepBoth(await stageMac(good, '2.0.0', target), target, '2.0.0'), join(apps, 'Tavrix 2.0.0.app'));
  assert.deepEqual(readdirSync(apps).sort(), ['Tavrix 2.0.0.app', 'Tavrix.app']);

  await assert.rejects(stageMac(good, '3.0.0', target), /not Tavrix 3\.0\.0/);
  await assert.rejects(stageMac(image('2.0.0', 'com.example.other'), '2.0.0', target), /com\.example\.other/);
  await assert.rejects(replaceApp(join(apps, '.gone', 'Tavrix.app'), target));
  assert.equal(versionAt(target), '2.0.0', 'a failed replacement leaves the app alone');
  assert.deepEqual(readdirSync(apps).sort(), ['Tavrix 2.0.0.app', 'Tavrix.app'], 'no staging folders left');
  chmodSync(apps, 0o555);
  try { await assert.rejects(stageMac(good, '2.0.0', target), /may not write/); } finally { chmodSync(apps, 0o755); }
  assert.ok(existsSync(target));
}));
