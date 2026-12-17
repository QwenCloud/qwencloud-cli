/** Check generated Usage completion contracts without executing a Shell. */
import { describe, expect, it } from 'vitest';
import { generateCompletionScript } from '../helpers/completion-script.js';

type Shell = 'bash' | 'zsh' | 'fish';
const shells: Shell[] = ['bash', 'zsh', 'fish'];
const commonFlags = ['--from', '--to', '--period', '--workspace', '--format', '--help'];
const queryPeriods = ['1h', '3h', '6h', '24h', 'today', 'yesterday', 'week'];
const commandFlags = {
  summary: commonFlags,
  payg: [
    ...commonFlags,
    '--days',
    '--model',
    '--page',
    '--page-size',
    '--sort-field',
    '--sort-order',
  ],
  breakdown: [...commonFlags, '--days', '--model', '--granularity'],
  logs: [...commonFlags, '--model', '--status', '--request-id', '--page', '--page-size'],
  'free-tier': ['--format', '--help'],
};

// Inspect emitted declarations only; candidate expectations never come from the CLI tree.
function shellCase(script: string, label: string): string {
  for (const match of script.matchAll(/^([ \t]+)([^\s][^\n)]*)\)/gm)) {
    if (!match[2].split('|').includes(label)) continue;
    const remaining = script.slice(match.index! + match[0].length);
    const end = remaining.search(new RegExp('^' + match[1] + '(?:[^\\s][^\\n)]*\\)|esac\\b)', 'm'));
    const body = end < 0 ? remaining : remaining.slice(0, end);
    return body;
  }
  throw new Error('No generated completion case for ' + label);
}

function usageValueScope(script: string): { full: string; body: string } {
  const match = script.match(/^([ \t]+)if \[\[ [^\n]* == usage \]\]; then\n([\s\S]*?)^\1fi\b/m);
  if (!match) throw new Error('No Usage-specific value completion scope');
  return { full: match[0], body: match[2] };
}

function expandDeclarations(body: string, scope: string): string {
  return body.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (reference, braced, plain) => {
    const name = String(braced ?? plain);
    // Quoted option specifications may contain parentheses inside a one-line Shell array.
    const declaration = scope.match(
      new RegExp(String.raw`\b${name}=(?:"([^"]*)"|'([^']*)'|\(((?:'[^']*'|"[^"]*"|[^'")])*)\))`),
    );
    return declaration ? (declaration[1] ?? declaration[2] ?? declaration[3]) : reference;
  });
}

function fishDeclarations(script: string, family: string, command: string): string {
  return script
    .split('\n')
    .filter((line) => {
      if (!line.startsWith('complete ') || !/-l [\w-]+/.test(line)) return false;
      const condition = line.match(/-n '([^']*)'/)?.[1];
      if (!condition) return /-l (?:format|help)\b/.test(line);
      return (
        new RegExp('\\b' + family + '\\b').test(condition) &&
        new RegExp('\\b' + command + '\\b').test(condition)
      );
    })
    .join('\n');
}

function commandDeclarations(
  script: string,
  shell: Shell,
  family: string,
  command: string,
): string {
  if (shell === 'fish') return fishDeclarations(script, family, command);
  const scope = shellCase(script, family);
  return expandDeclarations(shellCase(scope, command), scope);
}

function flags(declarations: string, shell: Shell): string[] {
  const pattern = shell === 'fish' ? /-l ([\w-]+)/g : /(--[\w-]+)/g;
  return [
    ...new Set(
      [...declarations.matchAll(pattern)].map((match) =>
        shell === 'fish' ? '--' + match[1] : match[1],
      ),
    ),
  ].sort();
}

function candidateLists(script: string, shell: Shell, command: string, flag: string): string[][] {
  if (shell === 'fish') {
    return fishDeclarations(script, 'usage', command)
      .split('\n')
      .filter((line) => line.match(new RegExp('-l ' + flag.slice(2) + '\\b')))
      .flatMap((line) =>
        [...line.matchAll(/-a '([^']*)'/g)].map((match) => match[1].split(/\s+/).sort()),
      );
  }
  const scope = usageValueScope(script).body;
  const option = shellCase(scope, flag);
  const block = flag === '--period' ? shellCase(option, command) : option;
  if (shell === 'zsh') {
    return [...block.matchAll(/\bcompadd[ \t]+([^;\n]+)/g)].map((match) =>
      match[1].trim().split(/\s+/).sort(),
    );
  }
  const values = [...block.matchAll(/compgen[^\n]*?-W "([^"$]*)"/g)].map((match) => match[1]);
  // A shared compgen call may consume a variable assigned inside the option case.
  const variables = new Set(
    [...scope.matchAll(/compgen[^\n]*?-W "\$\{?(\w+)\}?"/g)].map((match) => match[1]),
  );
  for (const variable of variables) {
    const assignments = new RegExp('\\b' + variable + '=([\'"])(.*?)\\1', 'g');
    values.push(...[...block.matchAll(assignments)].map((match) => match[2]));
  }
  return values.map((value) => value.trim().split(/\s+/).sort());
}

describe.each(shells)('%s Usage completion', (shell) => {
  it('offers every current query flag and only format/help for the retired quota command', async () => {
    const script = await generateCompletionScript(shell);
    for (const [command, expected] of Object.entries(commandFlags)) {
      expect(flags(commandDeclarations(script, shell, 'usage', command), shell), command).toEqual(
        [...expected].sort(),
      );
    }
  });

  it('offers query periods, logs-only longer periods, and the current sort and bucket values', async () => {
    const script = await generateCompletionScript(shell);
    const values = [
      { command: 'summary', flag: '--period', values: queryPeriods },
      { command: 'payg', flag: '--period', values: queryPeriods },
      { command: 'breakdown', flag: '--period', values: queryPeriods },
      { command: 'logs', flag: '--period', values: [...queryPeriods, '7d', '14d'] },
      { command: 'payg', flag: '--sort-field', values: ['callCount', 'callSuccessCount'] },
      { command: 'payg', flag: '--sort-order', values: ['asc', 'desc', 'none'] },
      { command: 'payg', flag: '--page-size', values: ['10', '20', '50'] },
      { command: 'breakdown', flag: '--granularity', values: ['minute', 'hour', 'day'] },
      { command: 'logs', flag: '--status', values: ['0', '2xx', '4xx', '5xx'] },
      ...['summary', 'payg', 'breakdown', 'logs'].map((command) => ({
        command,
        flag: '--format',
        values: ['json', 'table', 'text', 'auto'],
      })),
    ];
    for (const row of values) {
      const offered = candidateLists(script, shell, row.command, row.flag);
      expect([...new Set(offered.flat())].sort(), row.command + ' ' + row.flag).toEqual(
        [...row.values].sort(),
      );
    }
    if (shell !== 'fish') {
      const scope = usageValueScope(script).body;
      const periods = shellCase(scope, '--period');
      expect(periods).toContain('logs');
      for (const flag of ['--sort-field', '--sort-order']) {
        const block = shellCase(scope, flag);
        expect(block).toContain('payg');
      }
    }
  });

  it('keeps Usage parameters separate from billing, models and support', async () => {
    const script = await generateCompletionScript(shell);
    for (const [family, command] of [
      ['billing', 'payg-breakdown'],
      ['models', 'list'],
      ['support', 'list'],
    ]) {
      const offered = flags(commandDeclarations(script, shell, family, command), shell);
      expect(offered, family + ' ' + command).not.toContain('--workspace');
      expect(offered, family + ' ' + command).not.toContain('--sort-field');
      expect(offered, family + ' ' + command).not.toContain('--sort-order');
    }
    if (shell === 'fish') {
      const billing = fishDeclarations(script, 'billing', 'payg-breakdown');
      const granularity = billing.split('\n').find((line) => /-l granularity\b/.test(line));
      expect(
        granularity
          ?.match(/-a '([^']*)'/)?.[1]
          .split(/\s+/)
          .sort(),
      ).toEqual(['day', 'month']);
      expect(billing).not.toMatch(/-l granularity\b[^\n]*\bminute\b/);
    } else {
      const scope = usageValueScope(script);
      expect(shellCase(scope.body, '--granularity')).toContain('breakdown');
      const block = shellCase(script.replace(scope.full, ''), '--granularity');
      const pattern = shell === 'bash' ? /compgen -W "day month"/ : /compadd day month\b/;
      expect(block).toMatch(pattern);
    }
  });
});
