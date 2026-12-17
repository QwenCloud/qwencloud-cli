/** Run generated completion contracts in Bash and Zsh. */
import { spawnSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { generateCompletionScript } from '../helpers/completion-script.js';

function captureZshUsageArguments(
  script: string,
  command: string,
  args = [''],
  capture: '_arguments' | 'compadd' = '_arguments',
): string[] {
  const words = ['qwencloud', 'usage', command, ...args];
  const wordList = words.map((word) => "'" + word.replaceAll("'", "'\\''") + "'").join(' ');
  // The empty word marks the cursor. Zsh counts from one, including the executable.
  const current = words.indexOf('') + 1;
  // Capture the completion API boundary without requiring an interactive ZLE session.
  const input = `compdef() { return 0; }
${capture}() {
  (( ++captured_calls ))
  captured_arguments=("$@")
}
${script}
probe() {
  local -a words=(${wordList})
  local CURRENT=${current}
  local -a captured_arguments=()
  local -i captured_calls=0
  local before_words before_cursor=$CURRENT
  before_words=$(typeset -p words)
  _qwencloud
  if [[ "$(typeset -p words)" != "$before_words" || "$CURRENT" != "$before_cursor" ]]; then
    printf '%s\\n' 'Completion changed the caller words or cursor' >&2
    return 10
  fi
  if (( captured_calls != 1 )); then
    printf '%s\\n' 'Expected one ${capture} call' >&2
    return 9
  fi
  printf '%s\\0' "\${captured_arguments[@]}"
}
probe`;
  const result = spawnSync('zsh', ['-f'], {
    input,
    encoding: 'utf8',
    timeout: 5_000,
    env: { PATH: process.env.PATH },
  });
  const context = `Zsh: ${words.join(' ')}`;
  expect(result.error, context + '. Completion integration requires Zsh on PATH.').toBeUndefined();
  expect(result.stderr, context).toBe('');
  expect(result.status, context).toBe(0);
  const argumentsList = result.stdout.split('\0');
  expect(argumentsList.pop(), context + ' preserves argument boundaries').toBe('');
  return argumentsList;
}

describe('Zsh Usage argument declarations', () => {
  let script: string;
  beforeAll(async () => {
    script = await generateCompletionScript('zsh');
  });

  it('completes the sort order at the cursor before a trailing page size', () => {
    const args = ['--sort-order', '', '--page-size', '20'];
    expect(captureZshUsageArguments(script, 'payg', args, 'compadd')).toEqual([
      'asc',
      'desc',
      'none',
    ]);
  });

  const commonOptions = ['--from', '--to', '--period', '--workspace', '--format', '-h', '--help'];
  it.each([
    { command: 'summary', options: commonOptions },
    {
      command: 'payg',
      options: [
        ...commonOptions,
        '--days',
        '--model',
        '--page',
        '--page-size',
        '--sort-field',
        '--sort-order',
      ],
    },
    { command: 'breakdown', options: [...commonOptions, '--days', '--model', '--granularity'] },
    {
      command: 'logs',
      options: [...commonOptions, '--model', '--status', '--request-id', '--page', '--page-size'],
    },
    { command: 'free-tier', options: ['--format', '-h', '--help'] },
  ])(
    'passes independent help declarations and every $command option to _arguments',
    ({ command, options }) => {
      const declarations = captureZshUsageArguments(script, command);
      for (const declaration of declarations) expect(declaration).not.toMatch(/[{}]/);
      expect(declarations).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^(?:\([^)]*\))?-h\[[^\]]+\]$/),
          expect.stringMatching(/^(?:\([^)]*\))?--help\[[^\]]+\]$/),
        ]),
      );
      const declaredOptions = declarations.map(
        (declaration) => declaration.match(/^(?:\([^)]*\))?\*?(--?[\w-]+)\[/)?.[1],
      );
      expect(declaredOptions.sort()).toEqual([...options].sort());
    },
  );
});

function runCompletion(script: string, words: string[]): string[] {
  const wordList = words.map((word) => "'" + word.replaceAll("'", "'\\''") + "'").join(' ');
  const input = `${script}
probe() {
  local -a COMP_WORDS=(${wordList})
  local COMP_CWORD=${words.length - 1}
  local before_words before_cursor=$COMP_CWORD
  before_words=$(declare -p COMP_WORDS)
  COMPREPLY=(stale)
  _qwencloud
  if [[ "$(declare -p COMP_WORDS)" != "$before_words" || "$COMP_CWORD" != "$before_cursor" ]]; then
    printf '%s\\n' 'Completion changed the caller words or cursor' >&2
    return 9
  fi
  printf '%s\\n' "\${COMPREPLY[@]}"
}
probe`;

  const result = spawnSync('bash', ['--noprofile', '--norc'], {
    input,
    encoding: 'utf8',
    timeout: 5_000,
    env: { PATH: process.env.PATH },
  });
  const context = `Bash: ${words.join(' ')}`;
  expect(result.error, `${context}. Bash completion tests require Bash on PATH.`).toBeUndefined();
  expect(result.stderr, context).toBe('');
  expect(result.status, context).toBe(0);
  return result.stdout.trim().split('\n').filter(Boolean);
}

describe('Bash completion', () => {
  let script: string;
  beforeAll(async () => {
    script = await generateCompletionScript('bash');
  });

  it.each([
    { wordBreaks: ' =', expected: 'today' },
    { wordBreaks: ' ', expected: '--period=today' },
  ])('completes an attached period as $expected', ({ wordBreaks, expected }) => {
    // Bash 3.2 can pass a single word even when Readline replaces only the value.
    const words = ['qwencloud', 'usage', 'summary', '--period=t'];
    expect(runCompletion(`COMP_WORDBREAKS='${wordBreaks}'\n${script}`, words)).toEqual([expected]);
  });

  it('completes billing values after leading --format and --quiet', () => {
    const words = [
      'qwencloud',
      '--format',
      'json',
      '--quiet',
      'billing',
      'breakdown',
      '--group-by',
      '',
    ];
    expect(runCompletion(script, words)).toEqual(['model', 'api-key']);
  });

  it('completes add-on edition after an attached format and the quiet alias', () => {
    const words = [
      'qwencloud',
      '--format=table',
      '-q',
      'subscription',
      'tokenplan',
      'addons',
      'list',
      '--edition',
      '',
    ];
    expect(runCompletion(script, words)).toEqual(['individual', 'team']);
  });

  it('completes add-on status for the selected edition', () => {
    // Bash can present the equals sign as a separate word in both options.
    const words = [
      'qwencloud',
      '--format',
      '=',
      'json',
      '--quiet',
      'subscription',
      'tokenplan',
      'addons',
      'list',
      '--edition',
      '=',
      'team',
      '--status',
      '',
    ];
    expect(runCompletion(script, words)).toEqual(['active', 'expired', 'refunded', 'all']);
  });

  it('completes scoped coupon statuses after a parent format option', () => {
    const format = ['--format', '=', 'json'];
    const words = ['qwencloud', 'benefit', ...format, 'coupon', '--status', ''];
    expect(runCompletion(script, words).sort()).toEqual([
      'active',
      'expired',
      'fully-redeemed',
      'voided',
    ]);
  });

  it('completes the PAYG filter dimensions', () => {
    const words = ['qwencloud', 'billing', 'payg-breakdown', '--list-filter-values', ''];
    expect(runCompletion(script, words)).toEqual([
      'service',
      'model',
      'api-key',
      'production-step',
      'fee-type',
    ]);
  });

  it('completes the payment-method menu', () => {
    const words = ['qwencloud', 'billing', 'payment-method', ''];
    expect(runCompletion(script, words)).toEqual(['bind', 'list', '-h', '--help']);
  });

  it.each([
    { leaf: 'bind', format: ['--format', 'json'], current: '-' },
    { leaf: 'list', format: ['--format=table'], current: '' },
  ])('completes the $leaf leaf options after leading globals', ({ leaf, format, current }) => {
    const words = ['qwencloud', ...format, '--quiet', 'billing', 'payment-method', leaf, current];
    expect(runCompletion(script, words)).toEqual(['--format', '-h', '--help']);
  });

  it('completes format values on the payment-method list leaf', () => {
    const words = ['qwencloud', 'billing', 'payment-method', 'list', '--format', ''];
    expect(runCompletion(script, words)).toEqual(['table', 'json', 'text']);
  });

  it('completes a nonempty refund prefix after the leading format option', () => {
    const words = ['qwencloud', '--format', 'text', 'subscription', 'orders', '--type', 'r'];
    expect(runCompletion(script, words)).toEqual(['renew', 'refund']);
  });
});
