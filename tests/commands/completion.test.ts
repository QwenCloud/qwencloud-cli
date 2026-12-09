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
import { generateCompletionScript } from '../helpers/completion-script.js';
import { runCommand } from '../helpers/run-command.js';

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

beforeEach(() => {
  vi.mocked(existsSync).mockReturnValue(false);
  vi.mocked(readFileSync).mockReturnValue('');
  vi.mocked(appendFileSync).mockReset();
  vi.mocked(mkdirSync).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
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
});

describe('completion install — shell detection', () => {
  it('detects zsh from $SHELL', async () => {
    vi.stubEnv('SHELL', '/bin/zsh');
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('zsh');
    expect(appendFileSync).toHaveBeenCalled();
  });

  it('detects bash from $SHELL', async () => {
    vi.stubEnv('SHELL', '/bin/bash');
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('bash');
    expect(appendFileSync).toHaveBeenCalled();
  });

  it('detects fish from $SHELL', async () => {
    vi.stubEnv('SHELL', '/usr/local/bin/fish');
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('fish');
    expect(appendFileSync).toHaveBeenCalled();
  });

  it('exits with error when $SHELL is unrecognized', async () => {
    vi.stubEnv('SHELL', '/usr/bin/csh');

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/unable to detect shell/i);
  });

  it('exits with error when $SHELL is empty', async () => {
    vi.stubEnv('SHELL', '');

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/unable to detect shell/i);
  });
});

describe('completion install — explicit --shell flag', () => {
  it('installs zsh completion via --shell zsh', async () => {
    vi.stubEnv('SHELL', '');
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
    vi.stubEnv('SHELL', '/bin/zsh');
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
    vi.stubEnv('SHELL', '/bin/zsh');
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
    vi.stubEnv('SHELL', '/bin/zsh');
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('source ~/.zshrc');
  });

  it('prints source command hint after successful bash install', async () => {
    vi.stubEnv('SHELL', '/bin/bash');
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install']);

    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('source ~/.bashrc');
  });

  it('prints source command hint after successful fish install', async () => {
    vi.stubEnv('SHELL', '/usr/bin/fish');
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
    vi.stubEnv('SHELL', '/bin/bash');
    const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const r = await runCommand(setupCompletion, ['completion', 'generate']);

    expect(r.exitCode).toBeUndefined();
    const written = stdoutWriteSpy.mock.calls.map((c) => String(c[0])).join('');
    expect(written).toContain('complete -F _qwencloud');

    stdoutWriteSpy.mockRestore();
  });

  it('exits with error when generate cannot detect shell', async () => {
    vi.stubEnv('SHELL', '');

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

it('generates local Zsh completion state before handling leading global options', async () => {
  const script = await generateCompletionScript('zsh');
  const prefixLoop = script.match(/while \(\( prefixIndex < CURRENT \)\); do[\s\S]*?\n[ \t]+done/u);

  expect(prefixLoop?.[0]).toContain('--format)');
  expect(prefixLoop?.[0]).toContain('--format=*|--quiet|-q)');
  const prelude = script.slice(0, prefixLoop?.index);
  expect(prelude).toMatch(/^\s*local -a words=\("\$\{words\[@\]\}"\)$/mu);
  expect(prelude).toMatch(/^\s*local CURRENT=\$CURRENT\b/mu);
});

describe('completion generate — payment methods', () => {
  it('generates Zsh options in the payment-method leaf context', async () => {
    const script = await generateCompletionScript('zsh');
    const paymentMethod = script.match(/^\s*payment-method\)\n([\s\S]*?)^\s*;;$/mu)?.[1];
    expect(paymentMethod).toContain("'bind:Open payment method management'");
    expect(paymentMethod).toContain("'list:List payment methods'");

    const leaf = paymentMethod?.split(
      'elif [[ "${words[4]}" == bind || "${words[4]}" == list ]]; then',
    )[1];
    const context = leaf?.split('_arguments')[0];
    expect(context).toContain('words=("${words[1]}" "${(@)words[5,-1]}")');
    expect(context).toContain('(( CURRENT -= 3 ))');
    expect(leaf).toContain("_arguments '--format[Output format]:format:(table json text)'");
    expect(leaf).toContain('{-h,--help}');
  });

  it('scopes Fish payment-method children and options without leaking model list flags', async () => {
    const script = await generateCompletionScript('fish');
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
    const script = await generateCompletionScript('zsh');
    expect(script).toContain('login');
    expect(script).toContain('logout');
    expect(script).toContain('status');
    expect(script).not.toContain('refresh');
    expect(script).not.toContain('Refresh token');
  });

  it('bash script offers login/logout/status but never refresh', async () => {
    const script = await generateCompletionScript('bash');
    expect(script).toContain('login');
    expect(script).toContain('logout');
    expect(script).toContain('status');
    expect(script).not.toContain('refresh');
  });

  it('fish script offers login/logout/status but never refresh', async () => {
    const script = await generateCompletionScript('fish');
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
    const script = await generateCompletionScript('zsh');
    expect(script).toContain(
      "subs=('overview:Billing overview' 'total-due:Total amount due' 'payg-breakdown:PAYG billing items' 'limit:View billing limit' 'payment-method:Manage payment methods' 'breakdown:Cost breakdown (deprecated; use payg-breakdown)' 'summary:Billing summary (deprecated; use overview)')",
    );
  });

  it('bash lists the supported billing commands before the deprecated pair', async () => {
    const script = await generateCompletionScript('bash');
    expect(script).toContain(
      'compgen -W "overview total-due payg-breakdown limit payment-method breakdown summary"',
    );
  });

  it('fish names the replacement in the subcommand description', async () => {
    const script = await generateCompletionScript('fish');
    expect(script).toContain("-a breakdown -d 'breakdown (deprecated; use payg-breakdown)'");
    expect(script).toContain("-a summary -d 'summary (deprecated; use overview)'");
  });

  it('leaves the supported billing descriptions unmarked', async () => {
    const zsh = await generateCompletionScript('zsh');
    expect(zsh).toContain("'overview:Billing overview'");
    expect(zsh).toContain("'total-due:Total amount due'");
    expect(zsh).toContain("'payg-breakdown:PAYG billing items'");

    const fish = await generateCompletionScript('fish');
    expect(fish).toContain("-a overview -d 'overview'");
    expect(fish).toContain("-a total-due -d 'total-due'");
    expect(fish).toContain("-a payg-breakdown -d 'payg-breakdown'");
  });
});
