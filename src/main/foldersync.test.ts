import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Session } from './ssh';
import { cdInput, LineTracker, parseEtime, shellState } from './foldersync';

const lineAfter = (...parts: string[]): boolean => {
  const t = new LineTracker();
  for (const p of parts) t.feed(p);
  return t.empty;
};

test('cd input is quoted, and names that could press keys are refused', () => {
  assert.equal(cdInput('/var/www'), " cd '/var/www'\r");
  assert.equal(cdInput("/a b/it's $HOME"), " cd '/a b/it'\\''s $HOME'\r");
  for (const bad of ['relative', '', '/a\rrm -rf ~', '/a\nb', '/a\x1b[A', '/a\x03', '/a\x9b']) assert.equal(cdInput(bad), null, JSON.stringify(bad));
});

test('the command line counts as empty only when that is certain', () => {
  assert.equal(lineAfter(), true);
  assert.equal(lineAfter('ls -la\r'), true);
  assert.equal(lineAfter('rm -rf '), false);
  assert.equal(lineAfter('l', 's', '\x7f', '\x7f'), true, 'typed and erased');
  assert.equal(lineAfter('rm -rf ', '\x03'), true, 'Ctrl+C');
  assert.equal(lineAfter('rm -rf ', '\x05\x15'), true, 'go to the end, erase to the start');
  assert.equal(lineAfter('rm -rf ', '\x15'), false, 'the cursor may have been in the middle');
  assert.equal(lineAfter('rm -rf \\', '\r'), false, 'a backslash continues the command on the next line');
  assert.equal(lineAfter('rm \\', '\r', 'x\r'), true);
  assert.equal(lineAfter('\x1b[A'), false, 'history');
  assert.equal(lineAfter('\x1b[A', '\x7f'), false);
  assert.equal(lineAfter('\x1b[A', '\r'), true);
  assert.equal(lineAfter('\t'), false, 'completion');
  assert.equal(lineAfter('\x1b[200~ls\rpwd\x1b[201~'), false, 'a pasted block');
  assert.equal(lineAfter('\x1b[?1;2c', '\x1b[12;40R', '\x1b[I', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'), true, 'replies the terminal sends by itself');
});

test('elapsed times from ps', () => {
  assert.equal(parseEtime('00:07'), 7);
  assert.equal(parseEtime('01:02:03'), 3723);
  assert.equal(parseEtime('2-01:00:00'), 176400);
});

test('shell state: prompt, running program, nested shell, and which shell is which', () => {
  const one = (fg: string, extra = ''): string => `S 100 90 100 ${fg} pts/0 05:00 -bash\nD 100 /home/me\n${extra}`;
  assert.deepEqual(shellState(one('100'), 0, 1), { state: 'prompt', cwd: '/home/me' });
  assert.deepEqual(shellState(one('200', 'F 200 100 200 200 pts/0 00:03 vim notes\nD 200 /etc\n'), 0, 1), { state: 'busy' });
  assert.deepEqual(shellState(one('200', 'F 200 100 200 200 pts/0 00:03 /bin/bash -l\nD 200 /etc\n'), 0, 1), { state: 'prompt', cwd: '/etc' });
  assert.deepEqual(shellState(one('200', 'F 200 100 200 200 pts/0 00:03 -bash\n'), 0, 1), { state: 'prompt', cwd: undefined }, 'a root shell: its folder is not ours to see');
  for (const script of ['bash deploy.sh', 'sh -c sleep 9', 'ssh web-02', 'python3']) {
    assert.equal(shellState(one('200', `F 200 100 200 200 pts/0 00:03 ${script}\n`), 0, 1).state, 'busy', script);
  }
  assert.equal(shellState(one('300'), 0, 1).state, 'busy', 'foreground process not listed');
  const two = 'S 50 90 50 50 pts/1 00:10 -zsh\nD 50 /new\nS 100 90 100 100 pts/0 05:00 -zsh\nD 100 /old dir\n';
  assert.deepEqual(shellState(two, 0, 2), { state: 'prompt', cwd: '/old dir' }, 'matched by age, not by number');
  assert.deepEqual(shellState(two, 1, 2), { state: 'prompt', cwd: '/new' });
  assert.equal(shellState(two, 0, 1).state, 'busy', 'one more than we opened: do not guess');
  assert.equal(shellState('', 0, 1).state, 'unsupported');
});

// Runs against a real SSH server on this computer: TAVRIX_TEST_SSH=127.0.0.1:2299:me:/path/to/key npm test
const target = process.env.TAVRIX_TEST_SSH;

test('folder sync against a real server', { skip: target ? false : 'set TAVRIX_TEST_SSH=host:port:user:keyPath to run' }, async () => {
  const [host, port, username, privateKeyPath] = (target as string).split(':');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tavrix-sync-')));
  const odd = join(root, "it's a $dir ü");
  mkdirSync(odd);
  mkdirSync(join(root, 'other'));
  symlinkSync(odd, join(root, 'link'));
  const s = new Session();
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const until = async (id: string, want: (r: Awaited<ReturnType<Session['shellState']>>) => boolean): Promise<void> => {
    let last;
    for (let i = 0; i < 50; i++) {
      last = await s.shellState(id);
      if (want(last)) return;
      await wait(100);
    }
    assert.fail('never reached the expected state; last: ' + JSON.stringify(last));
  };
  const at = (dir: string) => (r: Awaited<ReturnType<Session['shellState']>>): boolean => r.state === 'prompt' && r.cwd === dir;
  try {
    await s.connect({ host, port: Number(port), username, privateKeyPath }, async () => true);
    await s.list('/'); // the SFTP channel must not be mistaken for a shell
    const a = await s.openShell(80, 24, () => {}, () => {});
    await until(a, (r) => r.state === 'prompt' && Boolean(r.cwd));
    await wait(500);

    s.write(a, `cd ${root}/other\r`);
    await until(a, at(join(root, 'other')));
    assert.equal(await s.changeDir(a, join(root, 'other')), 'same');
    assert.equal(await s.changeDir(a, odd), 'ok');
    await until(a, at(odd));
    s.write(a, 'cd /\r');
    await until(a, at('/'));
    assert.equal(await s.changeDir(a, join(root, 'link')), 'ok');
    await until(a, at(odd));

    // never into a running program or a half-typed command
    s.write(a, 'sleep 60\r');
    await until(a, (r) => r.state === 'busy');
    assert.equal(await s.changeDir(a, root), 'busy');
    s.write(a, '\x03');
    await until(a, at(odd));
    s.write(a, 'rm -rf ');
    assert.equal(await s.changeDir(a, root), 'typing');
    s.write(a, '\x03');

    // two terminals keep their own folders, and still do after the first one is closed
    const b = await s.openShell(80, 24, () => {}, () => {});
    await until(b, (r) => r.state === 'prompt' && Boolean(r.cwd));
    await wait(500);
    assert.equal(await s.changeDir(b, root), 'ok');
    await until(b, at(root));
    await until(a, at(odd));
    s.write(a, 'exit\r');
    await until(b, at(root));
  } finally {
    s.close();
    rmSync(root, { recursive: true, force: true });
  }
});
