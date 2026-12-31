/**
 * Keeping the file panel and the terminal in the same folder.
 *
 * Nothing is installed in, or typed into, the user's shell to find out where it is. A second, invisible channel on the same
 * connection runs `/bin/sh`, which asks the system (`ps`, `/proc` or `lsof`) for the shells of this connection, what is in the
 * foreground of each, and its folder. That also tells a shell waiting at its prompt from a running program, so a `cd` is
 * never typed into vim, a password prompt or a database console.
 */

/** Paths come from the server's own listing. A control character in one could press Enter or a shell shortcut, so refuse those. */
export function cdInput(path: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (!path.startsWith('/') || /[\u0000-\u001f\u007f-\u009f]/.test(path)) return null;
  // The leading space keeps it out of the history of shells set to ignore such lines.
  return ` cd '${path.replace(/'/g, `'\\''`)}'\r`;
}

/** Answers the terminal gives by itself (cursor position, device and colour reports, focus, mouse); not typing. */
// eslint-disable-next-line no-control-regex
const TERMINAL_REPLY = /\x1b\[[?>=]?[\d;]*[cRny]|\x1b\[[IO]|\x1b\[<[\d;]*[Mm]|\x1b\[M[\s\S]{3}|\x1b[\]P][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/**
 * Whether the command line of a shell is empty, judged from what was sent to it. Typing `cd` after a half-written
 * `rm -rf ` would be a disaster, so anything that cannot be followed exactly (history, completion, cursor keys, a pasted
 * block) counts as "not empty" until Enter or Ctrl+C.
 */
export class LineTracker {
  private length = 0;
  private unknown = false;
  private last = '';

  get empty(): boolean {
    return this.length === 0 && !this.unknown;
  }

  feed(data: string): void {
    for (const ch of data.replace(TERMINAL_REPLY, '')) {
      if (ch === '\r' || ch === '\n') {
        const continued = this.last === '\\'; // the command goes on in the next line
        this.length = 0;
        this.unknown = continued;
      } else if (ch === '\x03' || (ch === '\x15' && this.last === '\x05')) {
        // Ctrl+C, or Ctrl+E Ctrl+U: the whole line is gone
        this.length = 0;
        this.unknown = false;
      } else if (ch === '\x7f' || ch === '\b') {
        this.length = Math.max(0, this.length - 1);
      } else if (ch === '\x0c' || ch === '\x04') {
        // Ctrl+L redraws, Ctrl+D ends input: neither adds text
      } else if (ch < ' ') {
        this.unknown = true;
      } else {
        this.length++;
      }
      this.last = ch;
    }
  }
}

/** What a terminal is doing: waiting at a prompt (and where, if the system lets us see it) or running something. */
export type ShellState = { state: 'prompt'; cwd?: string } | { state: 'busy' } | { state: 'unsupported' };
export type CdResult = 'ok' | 'same' | 'busy' | 'typing' | 'unsupported' | 'bad-path';

/**
 * Defines `tavrix_probe`, run in the helper `/bin/sh`. It prints the processes started directly by this connection's server
 * process that have a terminal, plus whatever is in the foreground of those terminals, and the folder of each.
 */
export const PROBE_SCRIPT = `
tavrix_probe() {
  ps -A -ww -o pid= -o ppid= -o pgid= -o tpgid= -o tty= -o etime= -o args= 2>/dev/null </dev/null | awk -v p="$PPID" '
    { line[NR] = $0; pid[NR] = $1; own[NR] = ($2 == p && $5 !~ /^[?-]+$/); if (own[NR]) fg[$4] = 1 }
    END { for (i = 1; i <= NR; i++) if (own[i] || (pid[i] in fg)) print (own[i] ? "S " : "F ") line[i] }' |
  while read -r kind pid rest; do
    printf '%s %s %s\\n' "$kind" "$pid" "$rest"
    dir=$(readlink "/proc/$pid/cwd" 2>/dev/null </dev/null) ||
      dir=$(LC_ALL=en_US.UTF-8 lsof -a -p "$pid" -d cwd -Fn 2>/dev/null </dev/null | sed -n 's/^n//p')
    case $dir in /*) printf 'D %s %s\\n' "$pid" "$(printf '%s' "$dir" | tr '\\n' '?')";; esac
  done
  printf 'E %s\\n' "$1"
}
`;

interface Proc { pid: number; pgid: number; tpgid: number; age: number; args: string; own: boolean }

/** ps etime, [[dd-]hh:]mm:ss, in seconds. */
export function parseEtime(t: string): number {
  const [days, clock] = t.includes('-') ? t.split('-') : ['0', t];
  return clock.split(':').reduce((n, part) => n * 60 + Number(part), 0) + Number(days) * 86400;
}

/** A shell started to be typed into: `bash`, `-zsh`, `/bin/sh -l`; not `bash deploy.sh` or `sh -c "..."`. */
const INTERACTIVE_SHELL = /^-?(?:\S*\/)?(?:ba|z|da|k|mk|a|fi|tc|c)?sh(?:\s+-(?!c\b)\S+)*\s*$/;

/**
 * The state of the `index`-th of `count` open shells, oldest first. The server does not say which process belongs to which
 * channel, so they are matched by age; if the numbers differ (one is just starting or ending) the answer is "busy".
 */
export function shellState(output: string, index: number, count: number): ShellState {
  const procs = new Map<number, Proc>();
  const dirs = new Map<number, string>();
  for (const line of output.split('\n')) {
    const p = /^([SF])\s+(\d+)\s+\d+\s+(\d+)\s+(-?\d+)\s+\S+\s+([\d:-]+)\s+(.*)$/.exec(line);
    if (p) {
      procs.set(Number(p[2]), { own: p[1] === 'S', pid: Number(p[2]), pgid: Number(p[3]), tpgid: Number(p[4]), age: parseEtime(p[5]), args: p[6].trim() });
      continue;
    }
    const d = /^D (\d+) (\/.*)$/.exec(line);
    if (d) dirs.set(Number(d[1]), d[2]);
  }
  const shells = [...procs.values()].filter((p) => p.own).sort((a, b) => b.age - a.age || a.pid - b.pid);
  if (!shells.length) return { state: 'unsupported' };
  if (shells.length !== count) return { state: 'busy' };
  const shell = shells[index];
  const front = shell.tpgid === shell.pgid ? shell : procs.get(shell.tpgid);
  if (!front || (front !== shell && !INTERACTIVE_SHELL.test(front.args))) return { state: 'busy' };
  return { state: 'prompt', cwd: dirs.get(front.pid) };
}
