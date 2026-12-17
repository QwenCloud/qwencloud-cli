/** Exercises Benefit commands in a real POSIX pseudo-terminal. */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';

const ptyDriver = String.raw`
import errno, fcntl, json, os, pty, select, signal, struct, sys, tempfile, termios, time
node, fixture, mode, phase = sys.argv[1:]
command = b'benefit free-tier free-quota-only set on --all --confirm --format table\r'
with tempfile.TemporaryDirectory(dir=os.path.dirname(fixture), prefix='.benefit-pty-') as home:
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 45, 160, 0, 0))
        env = {'PATH': os.environ['PATH'], 'HOME': home, 'XDG_CONFIG_HOME': home,
               'XDG_CACHE_HOME': home, 'TMPDIR': home, 'TERM': 'xterm-256color',
               'QWENCLOUD_KEYRING': 'off', 'QWENCLOUD_TELEMETRY': '0', 'TSX_DISABLE_CACHE': '1'}
        os.execve(node, [node, '--import', 'tsx', fixture, mode, phase], env)
    log = bytearray()
    status = None
    stop = False
    def pump(timeout):
        global status, stop
        if not stop and select.select([fd], [], [], timeout)[0]:
            try:
                raw = os.read(fd, 65536)
                log.extend(raw)
                stop = not raw
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                stop = True
        if status is None:
            child, exit_status = os.waitpid(pid, os.WNOHANG)
            if child:
                status = (os.WEXITSTATUS(exit_status) if os.WIFEXITED(exit_status)
                          else -os.WTERMSIG(exit_status))
    def wait_for(predicate, label):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            pump(0.05)
            if predicate():
                return
            if status is not None and stop:
                break
        raise AssertionError(f'{label}; exit={status}; PTY tail={bytes(log[-3500:])!r}')
    def seen(text, after=0):
        wait_for(lambda: text in log[after:], repr(text))
    try:
        if mode == 'usage':
            seen(b'Page 1/2')
            os.write(fd, b'\x1b[C')
            seen(b'Page 2/2')
            checkpoint = len(log)
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 5, 160, 0, 0))
        elif phase == 'confirm':
            if mode == 'repl':
                seen('▸'.encode())
                os.write(fd, command.replace(b' --confirm', b''))
            seen(b'support this change. Continue> [y/N]')
            checkpoint = len(log)
            os.write(fd, b'\x03')
        else:
            if mode == 'repl':
                seen('▸'.encode())
                os.write(fd, command)
            seen(b'[fixture:write]')
            if phase == 'open':
                seen(b'Page 1/2')
            checkpoint = len(log)
            assert (b'\x1b[?1049h' in log) == (phase == 'open'), 'incorrect pager phase at SIGINT'
            os.kill(pid, signal.SIGINT)
        if mode == 'repl':
            seen('▸'.encode(), checkpoint)
            os.write(fd, b'fixture-next\r')
            seen(b'[fixture:next-command-ran]', checkpoint)
            os.write(fd, b'exit\r')
        wait_for(lambda: status is not None and stop, 'process exit and PTY EOF')
        print(json.dumps({'exit': status, 'log': log.decode(errors='replace'),
                          'after': log[checkpoint:].decode(errors='replace')}))
    finally:
        if status is None:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
        os.close(fd)
`;

function runPty(mode: 'set' | 'repl' | 'usage', phase: 'before' | 'open' | 'confirm') {
  return JSON.parse(
    execFileSync(
      'python3',
      [
        '-I',
        '-B',
        '-c',
        ptyDriver,
        process.execPath,
        resolve('tests/fixtures/benefit-pty.ts'),
        mode,
        phase,
      ],
      { encoding: 'utf8', timeout: 18_000, env: { PATH: process.env.PATH } },
    ),
  ) as {
    exit: number;
    log: string;
    after: string;
  };
}

function mainScreen(tail: string) {
  return stripVTControlCharacters(tail.split('\x1b[?1049l').at(-1) ?? '');
}

function expectStaticResult(log: string, after: string) {
  expect(log.match(/\[fixture:write\]/gu)).toHaveLength(1);
  expect(after).not.toContain('\x1b[?1049h');
  expect(mainScreen(after).match(/\bresult-\d{2}\b/gu)).toEqual(
    Array.from({ length: 23 }, (_, i) => `result-${String(i + 1).padStart(2, '0')}`),
  );
}

describe.skipIf(process.platform === 'win32')('offline Benefit in a real PTY', () => {
  beforeAll(() => {
    try {
      execFileSync('python3', ['-I', '-B', '-c', 'import pty'], {
        stdio: 'ignore',
        timeout: 5_000,
      });
    } catch (cause) {
      throw new Error('Benefit PTY integration requires Python 3 on PATH with the pty module.', {
        cause,
      });
    }
  });

  it.each(['before', 'open'] as const)(
    'external SIGINT %s the result pager exits 130 without replaying set',
    (phase) => {
      const { exit, log, after } = runPty('set', phase);
      expect.soft(exit).toBe(130);
      expectStaticResult(log, after);
    },
    20_000,
  );

  it.each(['before', 'open'] as const)(
    'external SIGINT %s the result pager restores the REPL',
    (phase) => {
      const { exit, log, after } = runPty('repl', phase);
      expect(exit).toBe(0);
      expectStaticResult(log, after);
      expect(after).toContain('[fixture:next-command-ran]');
    },
    20_000,
  );

  it('keyboard Ctrl+C at confirmation exits one-shot with 130 and performs no write', () => {
    const { exit, log, after } = runPty('set', 'confirm');
    expect(exit).toBe(130);
    expect(log).not.toContain('[fixture:write]');
    expect(after).toContain('Command interrupted.');
  }, 20_000);

  it('keyboard Ctrl+C at confirmation performs no write and restores the REPL', () => {
    const { exit, log, after } = runPty('repl', 'confirm');
    expect(exit).toBe(0);
    expect(log).not.toContain('[fixture:write]');
    expect(after).toContain('Command interrupted.');
    expect(after).toContain('[fixture:next-command-ran]');
  }, 20_000);

  it('renders the complete current PAYG page when the terminal height becomes insufficient', () => {
    const { exit, after } = runPty('usage', 'open');
    const output = mainScreen(after);
    expect(exit).toBe(0);
    expect(output).toContain('Page 2/2 | Page size 10 | Showing 8 of 18 | Has more: no');
    expect(output.match(/\bpayg-\d{2}\b/gu)).toEqual([
      'payg-11',
      'payg-12',
      'payg-13',
      'payg-14',
      'payg-15',
      'payg-16',
      'payg-17',
      'payg-18',
    ]);
    expect(output).toMatch(/Total\s+Tokens\s+─+\s+3600/);
    expect(output).toContain('The current page is shown in full.');
  }, 20_000);
});
