import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRelease, extractHighlights, escapeHtml, fillTemplate, tokensFor, buildSite, offlineFacts, parseChangelog, historyHtml, releaseDates, shorten, withNewerWindows, REPO } from './build-site.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHA_A = 'a'.repeat(64);
const SHA_X = 'b'.repeat(64);

const BODY = `## Tavrix 1.7.0: tour, manual, tabs and a resizable layout

- **Quick tour** on first launch (8 short steps; close it any time).
- **Manual** button opens the [full documentation](https://example.com/x) inside the app.
- Short
- Fixes: the editor could only grow when dragging its divider.

| Mac | File |
|---|---|
| Apple Silicon | \`Tavrix-1.7.0-arm64.dmg\` (87 MB) |

**Not signed by an Apple developer:** macOS blocks a downloaded copy.

SHA-256
- arm64: \`${SHA_A}\`
- x64: \`${SHA_X}\`
`;

const release = (over = {}) => ({
  tag_name: 'v1.7.0', draft: false, prerelease: false, html_url: `https://github.com/${REPO}/releases/tag/v1.7.0`,
  published_at: '2026-10-15T08:30:00Z', body: BODY,
  assets: [
    { name: 'Tavrix-1.7.0-arm64.dmg', size: 91_000_000, digest: `sha256:${SHA_A}`, browser_download_url: `https://github.com/${REPO}/releases/download/v1.7.0/Tavrix-1.7.0-arm64.dmg` },
    { name: 'Tavrix-1.7.0-x64.dmg', size: 101_000_000, digest: `sha256:${SHA_X}`, browser_download_url: `https://github.com/${REPO}/releases/download/v1.7.0/Tavrix-1.7.0-x64.dmg` },
  ],
  ...over,
});
const rejected = (over, re) => assert.throws(() => parseRelease(release(over)), re);

test('a normal release is read correctly', () => {
  const f = parseRelease(release());
  assert.equal(f.version, '1.7.0');
  assert.equal(f.assets.arm64.sha256, SHA_A);
  assert.equal(f.assets.x64.bytes, 101_000_000);
  assert.equal(f.publishedAt, '2026-10-15T08:30:00.000Z');
});

test('the "what\'s new" list takes the opening bullets only: no table, checksums or warnings', () => {
  const h = extractHighlights(BODY);
  assert.deepEqual(h, [
    'Quick tour on first launch (8 short steps; close it any time).',
    'Manual button opens the full documentation inside the app.',
    'Fixes: the editor could only grow when dragging its divider.',
  ]);
  assert.ok(!h.some((x) => /SHA|arm64:|Not signed/i.test(x)));
  assert.deepEqual(extractHighlights(''), []);
  assert.deepEqual(extractHighlights(undefined), []);
  assert.equal(extractHighlights('- ' + 'x'.repeat(400))[0].length, 168);
});

test('releases that are not a plain Tavrix release are refused, so a bad one can never reach the site', () => {
  rejected({ draft: true }, /draft/);
  rejected({ prerelease: true }, /pre-release/);
  rejected({ tag_name: 'v1.7.0-beta' }, /unexpected tag/);
  rejected({ tag_name: 'nightly' }, /unexpected tag/);
  rejected({ html_url: 'https://evil.example/releases/tag/v1.7.0' }, /not in this repository/);
  rejected({ published_at: 'yesterday' }, /publish date/);
  rejected({ assets: release().assets.slice(0, 1) }, /x64 installer.*not attached/);
  rejected({ assets: [] }, /not attached/);
  const swap = (i, patch) => release().assets.map((a, n) => (n === i ? { ...a, ...patch } : a));
  rejected({ assets: swap(0, { browser_download_url: 'https://evil.example/Tavrix-1.7.0-arm64.dmg' }) }, /download address/);
  rejected({ assets: swap(0, { browser_download_url: `https://github.com/someone-else/tavrix/releases/download/v1.7.0/Tavrix-1.7.0-arm64.dmg` }) }, /download address/);
  rejected({ assets: swap(1, { size: 12 }) }, /implausible size/);
  rejected({ assets: swap(1, { size: 5_000_000_000 }) }, /implausible size/);
  rejected({ assets: swap(0, { digest: 'sha256:xyz' }) }, /checksum is malformed/);
  rejected({ assets: swap(0, { digest: `md5:${'a'.repeat(32)}` }) }, /checksum is malformed/);
  assert.throws(() => parseRelease(null), /no release data/);
});

test('a release without checksums is accepted (older API responses); the page simply omits the line', () => {
  const noDigest = release().assets.map((a) => ({ ...a, digest: null }));
  const f = parseRelease(release({ assets: noDigest }));
  assert.equal(f.assets.arm64.sha256, '');
  assert.equal(tokensFor(f, 'https://x.example').arm64_sha_line, '');
});

test('text from the release is escaped, so release notes cannot inject markup into the page', () => {
  assert.equal(escapeHtml(`<script>alert("x")</script> & 'y'`), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;');
  const f = parseRelease(release({ body: `- Hello <img src=x onerror=alert(1)> and "quotes" & more\n- <script>steal()</script> second bullet here` }));
  const { whatsnew } = tokensFor(f, 'https://x.example');
  assert.ok(!/<img|<script/i.test(whatsnew), whatsnew);
  assert.match(whatsnew, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(whatsnew, /^<ul><li>.*<\/li><li>.*<\/li><\/ul>$/);
});

test('the template is filled completely, and an unknown token fails loudly', () => {
  const tokens = tokensFor(parseRelease(release()), 'https://tavrix.example');
  assert.equal(fillTemplate('v{{version}} on {{released}} ({{released_iso}})', tokens, { hasNews: true }), 'v1.7.0 on October 15, 2026 (2026-10-15)');
  assert.throws(() => fillTemplate('{{version}} {{nope}}', tokens, { hasNews: true }), /unknown token: \{\{nope\}\}/);
  assert.equal(fillTemplate('a<!--whatsnew-->NEWS<!--/whatsnew-->b', tokens, { hasNews: false }), 'ab');
  assert.equal(fillTemplate('a<!--whatsnew-->NEWS<!--/whatsnew-->b', tokens, { hasNews: true }), 'aNEWSb');
  assert.equal(tokensFor(parseRelease(release()), 'https://tavrix.example').arm64_size, '87 MB');
});

test('a full build produces a complete, clean, deterministic site', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tavrix-site-'));
  try {
    const facts = parseRelease(release());
    const a = join(dir, 'a'); const b = join(dir, 'b');
    buildSite({ sourceDir: join(root, 'site'), outDir: a, facts, siteUrl: 'https://tavrix.example' });
    buildSite({ sourceDir: join(root, 'site'), outDir: b, facts, siteUrl: 'https://tavrix.example' });

    const files = readdirSync(a).sort();
    for (const f of ['.htaccess', '404.html', 'README.md', 'app.js', 'favicon.png', 'img', 'index.html', 'latest.json', 'og.png', 'robots.txt', 'sitemap.xml', 'styles.css']) assert.ok(files.includes(f), `${f} is in the build`);
    assert.ok(!files.includes('vercel.json'));

    const html = readFileSync(join(a, 'index.html'), 'utf8');
    assert.ok(!/\{\{|\}\}|<!--\/?whatsnew-->/.test(html), 'no leftover template markers');
    assert.match(html, /Version 1\.7\.0 · released October 15, 2026/);
    assert.match(html, new RegExp(`href="https://github\\.com/${REPO}/releases/download/v1\\.7\\.0/Tavrix-1\\.7\\.0-arm64\\.dmg"`));
    assert.match(html, new RegExp(`SHA-256 ${SHA_A}`));
    assert.match(html, /What's new in 1\.7\.0/);
    assert.match(html, /<link rel="canonical" href="https:\/\/tavrix\.example\/">/);
    assert.match(html, /"softwareVersion": "1\.7\.0"/);
    assert.ok(!/__SITE_URL__/.test(html));

    const latest = JSON.parse(readFileSync(join(a, 'latest.json'), 'utf8'));
    assert.equal(latest.version, '1.7.0');
    assert.equal(latest.downloads.arm64.sha256, SHA_A);
    assert.match(readFileSync(join(a, 'sitemap.xml'), 'utf8'), /<loc>https:\/\/tavrix\.example\/<\/loc><lastmod>2026-10-15<\/lastmod>/);
    assert.match(readFileSync(join(a, 'robots.txt'), 'utf8'), /Sitemap: https:\/\/tavrix\.example\/sitemap\.xml/);

    for (const f of ['index.html', 'latest.json', 'sitemap.xml', 'robots.txt', '.htaccess', 'README.md']) {
      assert.equal(readFileSync(join(a, f), 'utf8'), readFileSync(join(b, f), 'utf8'), `${f} is identical across builds, so re-running never creates a pointless commit`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('without highlights the "what\'s new" block disappears entirely; offline previews still build', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tavrix-site-'));
  try {
    buildSite({ sourceDir: join(root, 'site'), outDir: dir, facts: parseRelease(release({ body: '' })) });
    assert.ok(!/What's new/.test(readFileSync(join(dir, 'index.html'), 'utf8')));
    buildSite({ sourceDir: join(root, 'site'), outDir: dir, facts: offlineFacts() });
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    assert.match(html, /Version latest/);
    assert.ok(!/\{\{/.test(html));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the server config blocks hidden files, sets security headers, and its short links point only at this project', () => {
  const ht = readFileSync(join(root, 'site', '.htaccess'), 'utf8');
  assert.match(ht, /Options -Indexes/);
  assert.match(ht, /frame-ancestors 'none'/);
  assert.match(ht, /default-src 'self'/);
  assert.ok(!/unsafe-inline|unsafe-eval/.test(ht));
  for (const target of ht.match(/https:\/\/[^\s\]]+/g).filter((u) => !u.includes('schemas'))) assert.ok(target.startsWith(`https://github.com/${REPO}`), target);
  assert.ok(existsSync(join(root, 'site', '404.html')));
});

// ---------- Windows installer (optional asset) ----------
const SHA_W = 'c'.repeat(64);
const winAsset = (over = {}) => ({
  name: 'Tavrix-1.7.0-x64.exe', size: 95_000_000, digest: `sha256:${SHA_W}`,
  browser_download_url: `https://github.com/${REPO}/releases/download/v1.7.0/Tavrix-1.7.0-x64.exe`, ...over,
});
const withWindows = (over) => release({ assets: [...release().assets, winAsset(over)] });

test('a Windows installer, when attached, is read and checked like the Mac ones', () => {
  const f = parseRelease(withWindows());
  assert.equal(f.assets.win.sha256, SHA_W);
  assert.equal(f.assets.win.bytes, 95_000_000);
  const t = tokensFor(f, 'https://x.example');
  assert.match(t.win_url, /Tavrix-1\.7\.0-x64\.exe$/);
  assert.equal(t.win_size, '91 MB');
  assert.equal(t.platforms, 'Mac and Windows');
  assert.equal(t.os_list, 'macOS, Windows');
});

test('a release with no Windows installer is still valid: it just offers no Windows download', () => {
  const f = parseRelease(release());
  assert.equal(f.assets.win, null);
  const t = tokensFor(f, 'https://x.example');
  assert.equal(t.platforms, 'Mac');
  assert.equal(t.win_name, '');
  assert.equal(t.win_sha_line, '');
  assert.equal(t.win_url, f.releaseUrl, 'any stray Windows link falls back to the release page');
});

test('a bad Windows asset is refused just like a bad Mac one', () => {
  assert.throws(() => parseRelease(withWindows({ browser_download_url: 'https://evil.example/Tavrix-1.7.0-x64.exe' })), /Windows download address/);
  assert.throws(() => parseRelease(withWindows({ size: 100 })), /Windows installer has an implausible size/);
  assert.throws(() => parseRelease(withWindows({ digest: 'sha256:nope' })), /Windows checksum is malformed/);
  // a differently named .exe is not "the" installer; it is ignored rather than trusted
  assert.equal(parseRelease(release({ assets: [...release().assets, winAsset({ name: 'setup.exe', browser_download_url: `https://github.com/${REPO}/releases/download/v1.7.0/setup.exe` })] })).assets.win, null);
});

test('the Windows parts of the page appear only when there is a Windows installer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tavrix-site-win-'));
  try {
    const build = (name, rel) => {
      const out = join(dir, name);
      buildSite({ sourceDir: join(root, 'site'), outDir: out, facts: parseRelease(rel), siteUrl: 'https://tavrix.example' });
      return { html: readFileSync(join(out, 'index.html'), 'utf8'), latest: JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8')) };
    };
    const yes = build('yes', withWindows());
    assert.ok(!/\{\{|\}\}|<!--\/?(windows|whatsnew)-->/.test(yes.html), 'no leftover markers');
    assert.match(yes.html, /data-arch="win"/);
    assert.match(yes.html, new RegExp(`href="https://github\\.com/${REPO}/releases/download/v1\\.7\\.0/Tavrix-1\\.7\\.0-x64\\.exe"`));
    assert.match(yes.html, new RegExp(`SHA-256 ${SHA_W}`));
    assert.match(yes.html, /Windows protected your PC/);
    assert.match(yes.html, /Get-FileHash/);
    assert.match(yes.html, /src="\/img\/windows\.jpg"/, 'the Windows screenshot is shown');
    assert.ok(existsSync(join(dir, 'yes', 'img', 'windows.jpg')), 'and shipped with the site');
    assert.match(yes.html, /for Mac and Windows<\/title>/);
    assert.match(yes.html, /"operatingSystem": "macOS, Windows"/);
    assert.equal(yes.latest.downloads.windows.sha256, SHA_W);

    const no = build('no', release());
    assert.ok(!/\{\{|\}\}|<!--\/?(windows|whatsnew)-->/.test(no.html), 'no leftover markers');
    assert.ok(!/data-arch="win"|Windows protected your PC|Get-FileHash|os-tabs|windows\.jpg/.test(no.html), 'no Windows download, steps, switch or screenshot');
    assert.match(no.html, /for Mac<\/title>/);
    assert.match(no.html, /"operatingSystem": "macOS"/);
    assert.equal(no.latest.downloads.windows, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------- release history ----------
const LOG = `# Changelog

## Unreleased
- **Secret.** Not out yet.

## 1.8.0
- **Too new.** Written before its release.

## 1.7.0
- **Tour.** Eight steps with <b>markup</b> & a [link](https://evil.example/x). ${'Very long detail. '.repeat(20)}
- Uses \`cd\` and *emphasis*.
- **For maintainers**: a new workflow.

## 1.6.0: logins
- **Fix: crash** on close.
`;

test('the release history: released versions only, newest first, shortened and escaped', () => {
  const v = parseChangelog(LOG, '1.7.0');
  assert.deepEqual(v.map((x) => x.version), ['1.7.0', '1.6.0'], 'nothing unreleased');
  assert.equal(v[0].items.length, 2, 'maintainer notes are left out');
  assert.ok(v[0].items[0].length <= 300);
  const html = historyHtml(v, { '1.7.0': '2026-10-15T08:30:00.000Z' });
  assert.match(html, /<strong>Tour\.<\/strong> Eight steps with &lt;b&gt;markup&lt;\/b&gt; &amp; a link\./);
  assert.match(html, /Uses <code>cd<\/code> and emphasis\./);
  assert.ok(!/evil|\*|`/.test(html));
  assert.equal(html.match(/<details/g).length, 2);
  assert.equal(html.match(/ open>/g).length, 1, 'only the newest is open');
  assert.match(html, /releases\/tag\/v1\.7\.0/);
  assert.ok(!/releases\/tag\/v1\.6\.0/.test(html), 'no link to a version GitHub has no release for');
  assert.equal(shorten('**Lead.** One. Two.', 14), '**Lead.** One.');
  assert.equal(shorten('**Lead.** A long first sentence. Two.', 5), '**Lead.** A long first sentence.', 'a title never stands alone');
  assert.deepEqual(releaseDates([{ tag_name: 'v1.0.0', published_at: '2026-01-02T03:04:05Z' }, { tag_name: 'v2.0.0', draft: true, published_at: '2026-01-02T03:04:05Z' }, { tag_name: 'x' }, null]), { '1.0.0': '2026-01-02T03:04:05.000Z' });
});

test('the real changelog builds into the page', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tavrix-site-log-'));
  try {
    buildSite({ sourceDir: join(root, 'site'), outDir: dir, facts: parseRelease(release()), changelog: readFileSync(join(root, 'CHANGELOG.md'), 'utf8') });
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    assert.match(html, /id="releases"/);
    assert.match(html, /<strong>1\.7\.0<\/strong>/);
    assert.ok(!/<strong>1\.8\.0<\/strong>/.test(html));
    assert.ok(!/\{\{|<!--\/?history-->/.test(html));
    const section = html.slice(html.indexOf('id="releases"'), html.indexOf('id="download"'));
    assert.ok(!/\*\*|`/.test(section), 'no leftover markdown');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a Windows-only release updates the Windows download and the history, and leaves the Mac downloads alone', () => {
  const v = (n, over = {}) => ({ tag_name: `v${n}`, draft: false, prerelease: false, html_url: `https://github.com/${REPO}/releases/tag/v${n}`, published_at: '2026-10-16T08:00:00Z', body: '',
    assets: [{ name: `Tavrix-${n}-x64.exe`, size: 95_000_000, digest: `sha256:${SHA_W}`, browser_download_url: `https://github.com/${REPO}/releases/download/v${n}/Tavrix-${n}-x64.exe` }], ...over });
  const base = parseRelease(withWindows());
  const f = withNewerWindows(base, [v('1.6.0'), v('1.7.1'), v('1.7.2', { draft: true }), v('1.7.3', { assets: [] })]);
  assert.equal(f.assets.win.name, 'Tavrix-1.7.1-x64.exe');
  assert.equal(f.assets.arm64.name, 'Tavrix-1.7.0-arm64.dmg');
  assert.equal(f.version, '1.7.0');
  assert.equal(tokensFor(f, 'https://x.example').win_version_note, ' · Windows 1.7.1');
  assert.equal(tokensFor(base, 'https://x.example').win_version_note, '');
  assert.equal(withNewerWindows(base, [v('1.6.0')]), base);
  assert.throws(() => withNewerWindows(base, [v('1.7.1', { assets: [{ ...v('1.7.1').assets[0], browser_download_url: 'https://evil.example/x.exe' }] })]), /download address/);
  const dir = mkdtempSync(join(tmpdir(), 'tavrix-site-winonly-'));
  try {
    buildSite({ sourceDir: join(root, 'site'), outDir: dir, facts: f, changelog: '## 1.7.1 (Windows)\n- **Fixed.** It.\n\n## 1.7.0\n- **Tour.** It.\n' });
    assert.match(readFileSync(join(dir, 'index.html'), 'utf8'), /<strong>1\.7\.1<\/strong>/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
