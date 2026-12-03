/**
 * Unit tests for the `completion` command (install + generate subcommands).
 *
 * Validates:
 *   - Shell auto-detection from $SHELL environment variable
 *   - Install for each shell type (zsh, bash, fish)
 *   - Duplicate installation detection (already installed)
 *   - Unsupported shell rejection
 *   - Generate subcommand output for each shell type
 *   - Generate without detectable shell errors out
 *   - Install without detectable shell errors out
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runCommand } from '../helpers/run-command.js';
import { spawnSync } from 'node:child_process';

// ── Module mocks ────────────────────────────────────────────────────────

vi.mock('fs', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ''),
    appendFileSync: vi.fn(),
    mkdirSync: vi.fn(),
  };
});

vi.mock('os', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    homedir: vi.fn(() => '/mock-home'),
  };
});

const { existsSync, readFileSync, appendFileSync, mkdirSync } = await import('fs');
const { registerCompletionCommand } = await import('../../src/commands/completion.js');

// ── Helpers ─────────────────────────────────────────────────────────────

function setupCompletion(program: import('commander').Command) {
  registerCompletionCommand(program);
}

let originalShell: string | undefined;

beforeEach(() => {
  originalShell = process.env.SHELL;
  vi.mocked(existsSync).mockReturnValue(false);
  vi.mocked(readFileSync).mockReturnValue('');
  vi.mocked(appendFileSync).mockReset();
  vi.mocked(mkdirSync).mockClear();
});

afterEach(() => {
  if (originalShell !== undefined) {
    process.env.SHELL = originalShell;
  } else {
    delete process.env.SHELL;
  }
});

// ── Tests ───────────────────────────────────────────────────────────────

describe('billing filter and refund completions', () => {
  it.each(['bash', 'zsh', 'fish'])('includes seat lifecycle status in %s', async (shell) => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await runCommand(setupCompletion, ['completion', 'generate', '--shell', shell]);
      const script = output.mock.calls.map(([value]) => String(value)).join('');
      expect(script).toContain('active expired refunded all');
      expect(script).toContain(shell === 'fish' ? '-l status' : '--status');
    } finally {
      output.mockRestore();
    }
  });
  it.each(['bash', 'zsh', 'fish'])('advertises selector and refund values in %s', async (shell) => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await runCommand(setupCompletion, ['completion', 'generate', '--shell', shell]);
    const script = output.mock.calls.map(([value]) => String(value)).join('');
    output.mockRestore();
    expect(script).toContain('list-filter-values');
    expect(script).toContain('service model api-key production-step fee-type');
    expect(script).toContain('purchase renew upgrade refund');
    if (shell === 'fish')
      expect(script).toContain(
        "-l list-filter-values -d 'List account filter values' -r -a 'service model api-key production-step fee-type'",
      );
    if (shell === 'zsh')
      expect(script).toContain(
        '--list-filter-values[List account filter values]:dimension:(service model api-key production-step fee-type)',
      );
  });
  it.each([
    {
      flag: '--list-filter-values',
      words: 'qwencloud billing payg-breakdown',
      expected: ['service', 'model', 'api-key', 'production-step', 'fee-type'],
    },
    {
      flag: '--type',
      words: 'qwencloud subscription orders',
      expected: ['purchase', 'renew', 'upgrade', 'refund'],
    },
  ])('executes Bash value completion for $flag', async ({ flag, words, expected }) => {
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await runCommand(setupCompletion, ['completion', 'generate', '--shell', 'bash']);
    const script = output.mock.calls.map(([value]) => String(value)).join('');
    output.mockRestore();
    const result = spawnSync(
      'bash',
      [
        '-c',
        `${script}\nCOMP_WORDS=(${words} ${flag} ''); COMP_CWORD=4; _qwencloud; printf '%s\\n' "\${COMPREPLY[@]}"`,
      ],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(expected);
  });
});

describe('completion install — shell detection', () => {
  it('detects zsh from $SHELL', async () => {
    process.env.SHELL = '/bin/zsh';
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('zsh');
    expect(appendFileSync).toHaveBeenCalled();
  });

  it('detects bash from $SHELL', async () => {
    process.env.SHELL = '/bin/bash';
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('bash');
    expect(appendFileSync).toHaveBeenCalled();
  });

  it('detects fish from $SHELL', async () => {
    process.env.SHELL = '/usr/local/bin/fish';
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('fish');
    expect(appendFileSync).toHaveBeenCalled();
  });

  it('exits with error when $SHELL is unrecognized', async () => {
    process.env.SHELL = '/usr/bin/csh';

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/unable to detect shell/i);
  });

  it('exits with error when $SHELL is empty', async () => {
    process.env.SHELL = '';

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/unable to detect shell/i);
  });
});

describe('completion install — explicit --shell flag', () => {
  it('installs zsh completion via --shell zsh', async () => {
    process.env.SHELL = '';
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'zsh']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('zsh');
    expect(appendFileSync).toHaveBeenCalledTimes(1);
    const appendedContent = vi.mocked(appendFileSync).mock.calls[0][1] as string;
    expect(appendedContent).toContain('qwencloud completion generate --shell zsh');
  });

  it('installs bash completion via --shell bash', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'bash']);

    expect(r.exitCode).toBeUndefined();
    expect(appendFileSync).toHaveBeenCalledTimes(1);
    const appendedContent = vi.mocked(appendFileSync).mock.calls[0][1] as string;
    expect(appendedContent).toContain('qwencloud completion generate --shell bash');
  });

  it('installs fish completion via --shell fish', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'fish']);

    expect(r.exitCode).toBeUndefined();
    expect(appendFileSync).toHaveBeenCalledTimes(1);
    const appendedContent = vi.mocked(appendFileSync).mock.calls[0][1] as string;
    expect(appendedContent).toContain('qwencloud completion generate --shell fish');
  });

  it('creates the fish config directory before writing so a fresh setup does not ENOENT', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'fish']);

    expect(r.exitCode).toBeUndefined();
    expect(mkdirSync).toHaveBeenCalledWith('/mock-home/.config/fish', { recursive: true });
    const mkdirOrder = vi.mocked(mkdirSync).mock.invocationCallOrder[0];
    const appendOrder = vi.mocked(appendFileSync).mock.invocationCallOrder[0];
    expect(mkdirOrder).toBeLessThan(appendOrder);
  });

  it('reports a graceful error (no stack trace) when the rc write fails', async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(appendFileSync).mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied');
    });

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'fish']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/failed to write completion config/i);
    expect(r.stderr).not.toMatch(/\n\s+at\s/);
  });

  it('rejects unsupported shell type with error', async () => {
    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'tcsh']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/unsupported shell/i);
  });
});

describe('completion install — duplicate detection', () => {
  it('skips installation when completion line already exists in rc file', async () => {
    process.env.SHELL = '/bin/zsh';
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(
      '# existing config\neval "$(qwencloud completion generate --shell zsh)"\n',
    );

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toMatch(/already installed/i);
    expect(appendFileSync).not.toHaveBeenCalled();
  });

  it('installs when rc file exists but does not contain completion line', async () => {
    process.env.SHELL = '/bin/zsh';
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue('# just some aliases\nalias ll="ls -la"\n');

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('Done');
    expect(appendFileSync).toHaveBeenCalledTimes(1);
  });
});

describe('completion install — success message', () => {
  it('prints source command hint after successful zsh install', async () => {
    process.env.SHELL = '/bin/zsh';
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('source ~/.zshrc');
  });

  it('prints source command hint after successful bash install', async () => {
    process.env.SHELL = '/bin/bash';
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('source ~/.bashrc');
  });

  it('prints source command hint after successful fish install', async () => {
    process.env.SHELL = '/usr/bin/fish';
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('source ~/.config/fish/config.fish');
  });
});

describe('completion generate — script output', () => {
  it('outputs zsh completion script to stdout', async () => {
    const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const r = await runCommand(setupCompletion, ['completion', 'generate', '--shell', 'zsh']);

    // The generate command writes directly to process.stdout.write
    expect(r.exitCode).toBeUndefined();
    const written = stdoutWriteSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(written).toContain('_qwencloud');
    expect(written).toContain('compdef');

    stdoutWriteSpy.mockRestore();
  });

  it('outputs bash completion script to stdout', async () => {
    const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const r = await runCommand(setupCompletion, ['completion', 'generate', '--shell', 'bash']);

    expect(r.exitCode).toBeUndefined();
    const written = stdoutWriteSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(written).toContain('_qwencloud');
    expect(written).toContain('complete -F');

    stdoutWriteSpy.mockRestore();
  });

  it('outputs fish completion script to stdout', async () => {
    const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const r = await runCommand(setupCompletion, ['completion', 'generate', '--shell', 'fish']);

    expect(r.exitCode).toBeUndefined();
    const written = stdoutWriteSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(written).toContain('complete -c qwencloud');

    stdoutWriteSpy.mockRestore();
  });

  it('auto-detects shell for generate when --shell is omitted', async () => {
    process.env.SHELL = '/bin/bash';
    const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const r = await runCommand(setupCompletion, ['completion', 'generate']);

    expect(r.exitCode).toBeUndefined();
    const written = stdoutWriteSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(written).toContain('complete -F _qwencloud');

    stdoutWriteSpy.mockRestore();
  });

  it('exits with error when generate cannot detect shell', async () => {
    process.env.SHELL = '';

    const r = await runCommand(setupCompletion, ['completion', 'generate']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/unable to detect shell/i);
  });

  it('rejects unsupported shell for generate', async () => {
    const r = await runCommand(setupCompletion, [
      'completion',
      'generate',
      '--shell',
      'powershell',
    ]);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/unsupported shell/i);
  });
});

async function generateScript(shell: string): Promise<string> {
  const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const r = await runCommand(setupCompletion, ['completion', 'generate', '--shell', shell]);
    expect(r.exitCode).toBeUndefined();
    return stdoutWriteSpy.mock.calls.map((c) => String(c[0])).join('');
  } finally {
    stdoutWriteSpy.mockRestore();
  }
}

describe('Generated shell completion with leading global options', () => {
  it.each(['bash', 'zsh'])(
    'executes %s completion while preserving the caller word state',
    async (shell) => {
      const script = await generateScript(shell);
      const cases = [
        {
          words: [
            'qwencloud',
            '--format',
            'json',
            '-q',
            'subscription',
            'tokenplan',
            'addons',
            'list',
            '--edition',
            '',
          ],
          expected: ['individual', 'team'],
        },
        {
          words: [
            'qwencloud',
            '--format=table',
            '--quiet',
            'billing',
            'breakdown',
            '--group-by',
            '',
          ],
          expected: ['model', 'api-key'],
        },
        {
          words: [
            'qwencloud',
            '-q',
            'subscription',
            'tokenplan',
            'addons',
            'list',
            '--edition',
            'individual',
            '--status',
            '',
          ],
          expected: ['active', 'all'],
        },
        ...(shell === 'bash'
          ? [
              {
                words: [
                  'qwencloud',
                  '--format',
                  '=',
                  'json',
                  '-q',
                  'subscription',
                  'tokenplan',
                  'addons',
                  'list',
                  '--edition',
                  '',
                ],
                expected: ['individual', 'team'],
              },
              {
                words: [
                  'qwencloud',
                  'subscription',
                  'tokenplan',
                  'addons',
                  'list',
                  '--edition',
                  '=',
                  'team',
                  '--status',
                  '',
                ],
                expected: ['active', 'expired', 'refunded', 'all'],
              },
              {
                words: [
                  'qwencloud',
                  'subscription',
                  'tokenplan',
                  'addons',
                  'list',
                  '--edition',
                  '=',
                  'individual',
                  '--status',
                  '',
                ],
                expected: ['active', 'all'],
              },
            ]
          : []),
      ];
      for (const entry of cases) {
        const array = entry.words.map((word) => `'${word}'`).join(' ');
        const invocation =
          shell === 'bash'
            ? `COMP_WORDS=(${array})\nCOMP_CWORD=${entry.words.length - 1}\n_qwencloud\nprintf '%s\\n' "\${COMPREPLY[@]}"\nprintf 'STATE:%s:%s\\n' "$COMP_CWORD" "\${COMP_WORDS[*]}"`
            : `words=(${array})\nCURRENT=${entry.words.length}\n_qwencloud\nprint -r -- "STATE:$CURRENT:\${(j: :)words}"`;
        const preamble =
          shell === 'zsh' ? 'compdef() { :; }\ncompadd() { print -l -- "$@"; }\n' : '';
        const run = spawnSync(shell, shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'], {
          input: `${preamble}${script}\n${invocation}\n`,
          encoding: 'utf8',
          timeout: 5000,
        });
        expect(run.error).toBeUndefined();
        expect(run.status).toBe(0);
        expect(run.stderr).toBe('');
        expect(run.stdout.trimEnd().split('\n')).toEqual([
          ...entry.expected,
          `STATE:${entry.words.length - (shell === 'bash' ? 1 : 0)}:${entry.words.join(' ')}`.trimEnd(),
        ]);
      }
    },
  );
});

describe('completion generate — payment methods', () => {
  it.each(['bash', 'zsh'])('executes %s payment-method completions', async (shell) => {
    const script = await generateScript(shell);
    const prefixes = [[], ['--format', 'json', '-q'], ['--format=table', '--quiet']];
    const cases = [
      {
        path: ['billing', ''],
        // Supported commands first, so the deprecated pair is not what users reach for.
        expected: [
          'overview',
          'total-due',
          'payg-breakdown',
          'limit',
          'payment-method',
          'breakdown',
          'summary',
        ],
      },
      {
        path: ['billing', 'payment-method', ''],
        expected: shell === 'bash' ? ['bind', 'list', '-h', '--help'] : ['bind', 'list'],
      },
      { path: ['billing', 'payment-method', 'bind', ''], expected: ['--format', '-h', '--help'] },
      { path: ['billing', 'payment-method', 'list', ''], expected: ['--format', '-h', '--help'] },
      { path: ['billing', 'payment-method', 'bind', '-'], expected: ['--format', '-h', '--help'] },
      { path: ['billing', 'payment-method', 'list', '-'], expected: ['--format', '-h', '--help'] },
      {
        path: ['billing', 'payment-method', 'list', '--format', ''],
        expected: ['table', 'json', 'text'],
      },
    ];
    for (const prefix of prefixes) {
      for (const entry of cases) {
        const words = ['qwencloud', ...prefix, ...entry.path];
        const array = words.map((word) => `'${word}'`).join(' ');
        const invocation =
          shell === 'bash'
            ? `COMP_WORDS=(${array})\nCOMP_CWORD=${words.length - 1}\n_qwencloud\nprintf '%s\\n' "\${COMPREPLY[@]}"`
            : `words=(${array})\nCURRENT=${words.length}\n_qwencloud`;
        const preamble =
          shell === 'bash'
            ? ''
            : `compdef() { :; }
compadd() { print -l -- "$@"; }
_describe() { local item; for item in "\${(@P)4}"; do print -r -- "\${item%%:*}"; done; }
_arguments() {
  if (( CURRENT != 2 || \${#words} != 2 )) || [[ "\${words[2]}" != '' && "\${words[2]}" != '-' ]]; then
    print -u2 -- 'Invalid leaf option context'
    return 1
  fi
  local opt
  for opt in "$@"; do
    if [[ "$opt" == --* ]]; then print -r -- "\${opt%%\\[*}"
    elif [[ "$opt" == *'-h --help'* ]]; then print -l -- -h --help
    fi
  done
}
`;
        const run = spawnSync(shell, shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'], {
          input: `${preamble}${script}\n${invocation}\n`,
          encoding: 'utf8',
          timeout: 5000,
        });
        expect(run.error).toBeUndefined();
        expect(run.status).toBe(0);
        expect(run.stderr).toBe('');
        expect([...new Set(run.stdout.trim().split('\n'))]).toEqual(entry.expected);
      }
    }
  });

  it('scopes Fish payment-method children and options without leaking model list flags', async () => {
    const script = await generateScript('fish');
    const root =
      '__fish_seen_subcommand_from billing; and not __fish_seen_subcommand_from limit summary overview total-due breakdown payg-breakdown payment-method';
    const group =
      '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payment-method';
    expect(script).toContain(`-n '${root}' -a payment-method`);
    expect(script).toContain(
      `-n '${group}; and not __fish_seen_subcommand_from bind list' -a bind`,
    );
    expect(script).toContain(
      `-n '${group}; and not __fish_seen_subcommand_from bind list' -a list`,
    );
    expect(script).toContain(
      `-n '${group}; and __fish_seen_subcommand_from bind list' -l format -r -a 'table json text'`,
    );
    expect(script).toContain(`-n '${group}' -s h -l help`);
    expect(script).not.toContain("-n '__fish_seen_subcommand_from list'");
  });
});

describe('completion generate — auth subcommand surface', () => {
  it('zsh script offers login/logout/status but never refresh', async () => {
    const script = await generateScript('zsh');
    expect(script).toContain('login');
    expect(script).toContain('logout');
    expect(script).toContain('status');
    expect(script).not.toContain('refresh');
    expect(script).not.toContain('Refresh token');
  });

  it('bash script offers login/logout/status but never refresh', async () => {
    const script = await generateScript('bash');
    expect(script).toContain('login');
    expect(script).toContain('logout');
    expect(script).toContain('status');
    expect(script).not.toContain('refresh');
  });

  it('fish script offers login/logout/status but never refresh', async () => {
    const script = await generateScript('fish');
    expect(script).toContain('login');
    expect(script).toContain('logout');
    expect(script).toContain('status');
    expect(script).not.toContain('refresh');
  });
});

describe('completion — bare command shows help', () => {
  it('does not crash when no subcommand is given', async () => {
    const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const r = await runCommand(setupCompletion, ['completion']);

    // The bare command calls outputHelp() which Commander swallows in test mode,
    // then writes a newline to process.stdout.write. Just verify no error exit.
    expect(r.exitCode).toBeUndefined();

    stdoutWriteSpy.mockRestore();
  });
});

describe('completion generate — deprecated billing commands', () => {
  it('zsh names the replacement and lists the deprecated pair last', async () => {
    const script = await generateScript('zsh');
    expect(script).toContain(
      "subs=('overview:Billing overview' 'total-due:Total amount due' 'payg-breakdown:PAYG billing items' 'limit:View billing limit' 'payment-method:Manage payment methods' 'breakdown:Cost breakdown (deprecated; use payg-breakdown)' 'summary:Billing summary (deprecated; use overview)')",
    );
  });

  it('bash lists the supported billing commands before the deprecated pair', async () => {
    const script = await generateScript('bash');
    expect(script).toContain(
      'compgen -W "overview total-due payg-breakdown limit payment-method breakdown summary"',
    );
  });

  it('fish names the replacement in the subcommand description', async () => {
    const script = await generateScript('fish');
    expect(script).toContain("-a breakdown -d 'breakdown (deprecated; use payg-breakdown)'");
    expect(script).toContain("-a summary -d 'summary (deprecated; use overview)'");
  });

  it('leaves the supported billing descriptions unmarked', async () => {
    const zsh = await generateScript('zsh');
    expect(zsh).toContain("'overview:Billing overview'");
    expect(zsh).toContain("'total-due:Total amount due'");
    expect(zsh).toContain("'payg-breakdown:PAYG billing items'");

    const fish = await generateScript('fish');
    expect(fish).toContain("-a overview -d 'overview'");
    expect(fish).toContain("-a total-due -d 'total-due'");
    expect(fish).toContain("-a payg-breakdown -d 'payg-breakdown'");
  });
});

it('Bash completion preserves caller arrays while completing a nonempty refund prefix', async () => {
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  await runCommand(setupCompletion, ['completion', 'generate', '--shell', 'bash']);
  const script = output.mock.calls.map(([value]) => String(value)).join('');
  output.mockRestore();
  const run = spawnSync('/bin/bash', ['--noprofile', '--norc'], {
    input: `${script}\nprobe() { local -a COMP_WORDS=(qwencloud --format text subscription orders --type r); local COMP_CWORD=6; local before=$(declare -p COMP_WORDS); _qwencloud; [[ "$(declare -p COMP_WORDS)" == "$before" && "$COMP_CWORD" == 6 ]] || exit 9; printf '%s\\n' "\${COMPREPLY[@]}"; }; probe\n`,
    encoding: 'utf8',
    timeout: 5000,
  });
  expect(run.error).toBeUndefined();
  expect(run.status).toBe(0);
  expect(run.stderr).toBe('');
  expect(run.stdout.trimEnd().split('\n')).toEqual(['renew', 'refund']);
});
