import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Command } from 'commander';
import { createProgram } from '../../../src/cli.js';
import { formatHelp } from '../../../src/output/help-formatter.js';
import { visibleWidth } from '../../../src/ui/textWrap.js';
import { resolveUsageRange } from '../../../src/utils/usage-query.js';

const { ensureAuthenticated } = vi.hoisted(() => ({
  ensureAuthenticated: vi.fn(() => {
    throw new Error('Unexpected authentication');
  }),
}));
vi.mock('../../../src/auth/credentials.js', async (original) => ({
  ...(await original<typeof import('../../../src/auth/credentials.js')>()),
  ensureAuthenticated,
}));

const initialColumns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
const usageCommands = ['summary', 'payg', 'breakdown', 'logs'] as const;
const widthCases = [
  { helpWidth: 60, terminalWidth: 120, expectedWidth: 60 },
  { helpWidth: 120, terminalWidth: 120, expectedWidth: 120 },
  { helpWidth: 120, terminalWidth: 60, expectedWidth: 60 },
];

afterEach(() => {
  vi.unstubAllEnvs();
  if (initialColumns) Object.defineProperty(process.stdout, 'columns', initialColumns);
  else Reflect.deleteProperty(process.stdout, 'columns');
});

function commandAt(path: readonly string[]): Command {
  let command = createProgram({ loadPlugins: false });
  for (const name of path) {
    const child = command.commands.find((entry) => entry.name() === name);
    expect(child, `Missing public command ${path.join(' ')}`).toBeDefined();
    if (!child) throw new Error(`Missing public command ${path.join(' ')}`);
    command = child;
  }
  return command;
}

function renderHelp(
  name: (typeof usageCommands)[number],
  helpWidth = 120,
  terminalWidth = helpWidth,
) {
  return renderCommandHelp(['usage', name], helpWidth, terminalWidth);
}

function renderCommandHelp(path: readonly string[], helpWidth = 120, terminalWidth = helpWidth) {
  Object.defineProperty(process.stdout, 'columns', { value: terminalWidth, configurable: true });
  const command = commandAt(path);
  command.configureHelp({ ...command.configureHelp(), helpWidth });
  let stdout = '';
  let stderr = '';
  command.configureOutput({
    getOutHasColors: () => false,
    writeOut: (value) => {
      stdout += value;
    },
    writeErr: (value) => {
      stderr += value;
    },
  });
  command.outputHelp();
  expect(stderr).toBe('');
  return stdout;
}

function continuousText(output: string) {
  return output.replace(/\s+/g, ' ').trim();
}

describe('workspace and help arguments', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    ensureAuthenticated.mockClear();
  });

  it.each(usageCommands)('%s honors either help flag after --workspace', async (name) => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    for (const flag of ['--help', '-h']) {
      stdout.mockClear();
      const program = createProgram({ loadPlugins: false });
      await expect(
        program.parseAsync(['usage', name, '--workspace', flag], { from: 'user' }),
      ).rejects.toMatchObject({ code: 'commander.helpDisplayed', exitCode: 0 });
      expect(stdout.mock.calls.join('')).toContain(`Usage: qwencloud usage ${name}`);
    }
    expect(stderr).not.toHaveBeenCalled();
    expect(ensureAuthenticated).not.toHaveBeenCalled();
  });

  it.each(usageCommands)('%s rejects an explicit option-like workspace value', async (name) => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const program = createProgram({ loadPlugins: false });
    await expect(
      program.parseAsync(['usage', name, '--workspace=--help'], { from: 'user' }),
    ).rejects.toMatchObject({ code: 'commander.invalidArgument', exitCode: 1 });
    expect(ensureAuthenticated).not.toHaveBeenCalled();
  });
});

describe('public consumption help width', () => {
  for (const name of usageCommands) {
    it.each(widthCases)(
      `${name} fits help width $helpWidth and terminal width $terminalWidth`,
      ({ helpWidth, terminalWidth, expectedWidth }) => {
        const output = renderHelp(name, helpWidth, terminalWidth);
        const text = continuousText(output);
        expect(text).toContain(`Usage: qwencloud usage ${name} [flags]`);
        for (const section of ['Flags:', 'Examples:', 'Allowed values:'])
          expect(output).toContain(section);
        for (const flag of ['--from <date>', '--to <date>', '--period <preset>', '--format <fmt>'])
          expect(text).toContain(flag);
        expect(output).not.toContain(String.fromCharCode(27));
        for (const block of output.split('\n\n')) {
          if (block.startsWith('  Examples:\n')) continue;
          for (const line of block.split('\n'))
            expect(visibleWidth(line)).toBeLessThanOrEqual(expectedWidth);
        }
      },
    );
  }
});

describe('public consumption date guidance', () => {
  it.each(usageCommands)(
    '%s retains date formats and paired flags without an extra section',
    (name) => {
      const text = continuousText(renderHelp(name, 60));
      expect(text).toContain('YYYY-MM-DD in local time or RFC3339');
      expect(text).toContain('Requires --to.');
      expect(text).toContain(
        name === 'logs'
          ? 'Date-only values include that local calendar day.'
          : 'Requires --from. A date includes that local day.',
      );
      expect(text).not.toContain('Date range:');
    },
  );

  it.each([
    {
      now: '2026-03-15T12:00:00-04:00',
      defaultFrom: '2026-03-01T11:00:00-05:00',
      explicitFrom: '2026-03-01T12:00:00-05:00',
    },
    {
      now: '2026-11-08T12:00:00-05:00',
      defaultFrom: '2026-10-25T13:00:00-04:00',
      explicitFrom: '2026-10-25T12:00:00-04:00',
    },
  ])(
    'logs keeps its elapsed default and local-day preset windows across local DST at $now',
    ({ now, defaultFrom, explicitFrom }) => {
      vi.stubEnv('TZ', 'America/New_York');
      const text = continuousText(renderHelp('logs', 60));
      expect(text).toContain('Time range. Maximum range: 14 local days.');
      const defaultRange = resolveUsageRange({}, 'logs', new Date(now));
      const explicitRange = resolveUsageRange({ period: '14d' }, 'logs', new Date(now));
      expect(defaultRange.startTime).toBe(Date.parse(defaultFrom));
      expect(defaultRange.endTime).toBe(Date.parse(now));
      expect(defaultRange.timezone).toBe('America/New_York');
      expect(explicitRange.startTime).toBe(Date.parse(explicitFrom));
      expect(explicitRange.endTime).toBe(Date.parse(now));
      expect(explicitRange.timezone).toBe('America/New_York');
    },
  );

  it.each(['summary', 'logs'] as const)(
    '%s keeps the PAYG-only days flag out of its public options',
    (name) => {
      const command = commandAt(['usage', name]);
      expect(command.options.some((option) => option.long === '--days')).toBe(false);
    },
  );

  it.each(['payg', 'breakdown'] as const)(
    '%s documents its local day window in the days flag',
    (name) => {
      const text = continuousText(renderHelp(name, 60));
      expect(text).toContain('--days <n>');
      expect(text).toContain('Previous N local days, ending now (1..14)');
    },
  );
});

describe('public consumption allowed values', () => {
  it.each(usageCommands)('%s retains the complete period and output-format choices', (name) => {
    const text = continuousText(renderHelp(name, 60));
    const expectedPeriods =
      name === 'logs'
        ? 'today, yesterday, week, 1h, 3h, 6h, 24h, 7d, 14d'
        : '1h, 3h, 6h, 24h, today, yesterday, week';
    expect(text).toContain(`Allowed values: ${expectedPeriods}`);
    expect(text).toContain('Allowed values: json, table, text, auto');
    if (name !== 'logs') expect(text).not.toMatch(/\b(?:7d|14d)\b/);
  });

  it('PAYG lists all sort choices and explains that none omits backend sorting', () => {
    const text = continuousText(renderHelp('payg', 60));
    expect(text).toContain('Allowed values: callCount, callSuccessCount');
    expect(text).toContain('Allowed values: asc, desc, none');
    expect(text).toContain('none omits backend sorting.');
    expect(text).toContain('Models per page. Default: 20. Allowed values: 10, 20, 50');
  });

  it('breakdown lists granularity choices without general quota guidance', () => {
    const text = continuousText(renderHelp('breakdown', 60));
    expect(text).toContain('Allowed values: minute, hour, day');
    expect(text).not.toContain('Current quotas');
    expect(text).not.toContain('benefit free-tier');
  });

  it('logs explains status choices, filter composition and its supported page sizes', () => {
    const text = continuousText(renderHelp('logs', 60));
    for (const choice of [
      '0 (cancelled)',
      '2xx (success)',
      '4xx (client error)',
      '5xx (server error)',
    ])
      expect(text).toContain(choice);
    expect(text).toContain(
      'Exact model ID; repeatable (OR). Combined with time and status filters using AND.',
    );
    expect(text).toContain('Records per page (1..50). Default: 20. Invalid values are rejected.');
    expect(text).toContain('failed requests may still have consumption.');
  });
});

describe('neighboring help keeps its existing formatter', () => {
  const neighbors = [
    ['billing', 'summary'],
    ['benefit', 'free-tier'],
    ['models', 'list'],
    ['config', 'get'],
  ];
  for (const width of [60, 120]) {
    it.each(neighbors.map((path) => ({ path, label: path.join(' ') })))(
      `$label keeps the original formatter at width ${width}`,
      ({ path, label }) => {
        Object.defineProperty(process.stdout, 'columns', { value: width, configurable: true });
        const command = commandAt(path);
        command.configureHelp({ ...command.configureHelp(), helpWidth: width });
        const actual = command.helpInformation();
        expect(actual).toBe(formatHelp(command));
        expect(continuousText(actual)).toContain(`Usage: qwencloud ${label}`);
        expect(actual).not.toContain('Date range:');
        expect(actual).not.toContain(String.fromCharCode(27));
      },
    );
  }
});

async function renderConsumptionHelp(path: readonly string[], width = 120): Promise<string> {
  return renderCommandHelp(path, width);
}

const workspaceRegionNote = 'Workspace usage queries cover only Singapore (ap-southeast-1).';
const paygCharges = 'PAYG charges: qwencloud billing payg-breakdown --granularity month';
const usageDestinations = [
  'Billing overview: qwencloud billing overview',
  paygCharges,
  'Subscription status: qwencloud subscription status',
  'Free quota: qwencloud benefit free-tier',
];

const consumptionHelpContent = [
  {
    name: '',
    noteCount: 9,
    expected: [
      'View consumed usage.',
      ...usageDestinations,
      'Subcommand help: qwencloud usage <subcommand> --help',
      '[Deprecated]',
      'Omitting --workspace does not query all workspaces.',
      'Token Plan usage in summary is not filtered by workspace.',
      workspaceRegionNote,
    ],
  },
  {
    name: 'summary',
    noteCount: 11,
    expected: [
      'Show PAYG and Token Plan consumed usage.',
      'Personal Token Plan history uses the terminal time zone and reports its own period.',
      'Only personal Token Plan historical consumption is supported.',
      'usage summary --period week --format table',
      'Token Plan usage is workspace-independent. Changing or omitting --workspace does not change its scope.',
      ...usageDestinations,
      workspaceRegionNote,
    ],
  },
  {
    name: 'payg',
    noteCount: 9,
    expected: [
      'Show PAYG consumed usage grouped by model (no monetary amounts).',
      'Totals cover all filtered models, not only the current page. Usage is reported separately by metric and unit.',
      'Exact model ID; repeatable (OR). Omit to include all matching models. Filters both rows and totals.',
      'Model-result page number, starting at 1. Default: 1.',
      'Models per page. Default: 20. Allowed values: 10, 20, 50',
      'usage payg --model qwen3.8-max --period week --page 1 --page-size 50 --format json',
      'usage payg --model qwen3.8-max --model wan2.7-t2v --period week --format text',
      'Rows and totals cover the selected workspace, not all workspaces.',
      'Current calendar day: qwencloud usage payg --period today',
      'Last 24 elapsed hours: qwencloud usage payg --period 24h',
      paygCharges,
      workspaceRegionNote,
    ],
  },
  {
    name: 'breakdown',
    noteCount: 11,
    expected: [
      "Show one model's pay-as-you-go (PAYG) consumption by minute, hour or day.",
      'PAYG only; Token Plan usage is not supported.',
      'Exact model ID (required). Accepts one model only.',
      'Input/output splits are shown only when available.',
      'Allowed values: minute, hour, day',
      'usage breakdown --model qwen3.8-max --days 7 --granularity day --format text',
      'usage breakdown --model qwen3.8-max --period 6h --granularity hour --format json',
      paygCharges,
      workspaceRegionNote,
    ],
  },
  {
    name: 'logs',
    noteCount: 6,
    expected: [
      'Browse pay-as-you-go (PAYG) request-level usage and call logs.',
      'PAYG only; Token Plan usage is not supported. Request-ID lookups remain scoped to the selected workspace.',
      'Logs include usage, latency, TTFT and error information when available. Unavailable values are not zero; failed requests may still have consumption. No monetary amounts are included.',
      'Exact model ID; repeatable (OR). Combined with time and status filters using AND.',
      'Look up one exact request ID. Combined with time, model and status filters using AND.',
      '0 (cancelled)',
      'Records per page (1..50). Default: 20. Invalid values are rejected.',
      'usage logs --model qwen3.8-max --period 7d --page-size 50 --format table',
      'usage logs --model qwen3.8-max --period 24h --status 4xx --status 5xx --format json',
      workspaceRegionNote,
    ],
  },
  {
    name: 'free-tier',
    noteCount: 1,
    expected: [
      '[Deprecated] Use benefit free-tier to view current free quotas.',
      'will be removed in a future stable release.',
      'It requires no login and only prints migration guidance.',
      'qwencloud benefit free-tier --format json',
    ],
  },
];

describe('consumption help wording and examples', () => {
  for (const width of [60, 120]) {
    it.each(consumptionHelpContent)(
      `$name retains the complete guidance and examples at width ${width}`,
      async ({ name, expected, noteCount }) => {
        const path = name ? ['usage', name] : ['usage'];
        const output = await renderConsumptionHelp(path, width);
        const text = output.replace(/\s+/g, ' ').trim();
        for (const wording of expected) expect(text).toContain(wording);
        if (!name) {
          expect(text).not.toContain('Use Billing for monetary amounts');
          expect(text).not.toContain('Monetary amounts: qwencloud billing <subcommand>');
          expect(text).not.toContain(
            'Token Plan details: qwencloud subscription tokenplan <subcommand>',
          );
        }
        if (name === 'free-tier') expect(text).not.toContain('workspace list');
        else
          expect(text).toContain(
            'List workspaces for the current account: qwencloud workspace list',
          );
        if (name && name !== 'free-tier') {
          expect(text).toContain('--workspace <workspace-id>');
          expect(text).toContain(
            'Defaults to the workspace marked as default in the business workspace list.',
          );
          expect(text).toContain(
            'An invalid or inaccessible workspace is an error; no fallback is performed.',
          );
          expect(text).toContain(`usage ${name} --workspace "$WORKSPACE_ID"`);
        }
        const exampleIndex = output.indexOf('  Examples:');
        const noteIndex = output.indexOf(noteCount === 1 ? '  Note:' : '  Notes:');
        expect(exampleIndex).toBeGreaterThanOrEqual(0);
        expect(noteIndex).toBeGreaterThan(exampleIndex);
        const exampleLines = output.slice(exampleIndex, noteIndex).trimEnd().split('\n').slice(1);
        expect(exampleLines.length).toBeGreaterThan(0);
        for (const line of exampleLines)
          expect(line).toMatch(/^ {4}qwencloud (?:usage|benefit) \S/);
        expect(output).not.toContain('  Date range:');
        const introduction = output.slice(0, exampleIndex).replace(/\s+/g, ' ');
        expect(introduction).not.toContain(expected[1]);
        const noteLines = output.slice(noteIndex).trimEnd().split('\n');
        if (noteCount === 1) {
          expect(noteLines[0]).toMatch(/^ {2}Note: \S/);
          for (const line of noteLines.slice(1)) expect(line).toMatch(/^ {8}\S/);
        } else {
          expect(noteLines[0]).toBe('  Notes:');
          const items = noteLines.slice(1);
          expect(items[0]).toMatch(/^ {4}- \S/);
          for (const line of items) expect(line).toMatch(/^(?: {4}- | {6})\S/);
          expect(items.filter((line) => line.startsWith('    - '))).toHaveLength(noteCount);
        }
        // Only the linked billing command accepts monthly granularity.
        const usageText = expected.includes(paygCharges) ? text.replace(paygCharges, '') : text;
        expect(usageText).not.toMatch(/--period (?:month|2026-10)|--granularity month/);
        for (const line of [...output.slice(0, exampleIndex).split('\n'), ...noteLines])
          expect(visibleWidth(line)).toBeLessThanOrEqual(Math.min(80, width - 1));
        if (['summary', 'payg', 'breakdown', 'logs'].includes(name)) {
          expect(text).toContain('Default: auto.');
          expect(text).toContain('Maximum range: 14 local days.');
          expect(text).toContain('Cannot combine with --period');
          expect(text).toContain('Start must be within the last 14 local calendar dates.');
          if (name === 'payg' || name === 'breakdown')
            expect(text).toContain('Cannot combine with --period or --from/--to.');
          if (name === 'logs') {
            expect(text).toContain(
              'h/d presets are rolling windows ending now (elapsed hours or local days). Default: last 336 elapsed hours.',
            );
            expect(text).toContain(
              'Allowed values: today, yesterday, week, 1h, 3h, 6h, 24h, 7d, 14d',
            );
            expect(text).toContain(
              'Start time (YYYY-MM-DD in local time or RFC3339). Requires --to. Cannot combine with --period. Range must not exceed 14 local days.',
            );
            expect(text).toContain(
              'End time (YYYY-MM-DD in local time or RFC3339). Requires --from. Cannot combine with --period. Date-only values include that local calendar day.',
            );
            expect(text).not.toContain('Model/status filters');
          }
        }
      },
    );
  }

  it('root usage summary uses the consumed-usage description', async () => {
    const output = await renderConsumptionHelp([]);
    expect(output.replace(/\s+/g, ' ')).toContain('View consumed usage.');
  });

  it('PAYG-only commands have the same introduction in the list and their own help', async () => {
    const parent = await renderConsumptionHelp(['usage']);
    for (const name of ['breakdown', 'logs']) {
      const leaf = await renderConsumptionHelp(['usage', name]);
      const expected = consumptionHelpContent.find((entry) => entry.name === name)?.expected[0];
      expect(expected).toBeDefined();
      expect(parent.replace(/\s+/g, ' ')).toContain(expected);
      expect(leaf.replace(/\s+/g, ' ')).toContain(expected);
    }
  });
  it.each(['', 'summary'])('keeps the %s Notes label bold with color', (name) => {
    const command = commandAt(name ? ['usage', name] : ['usage']);
    expect(command).toBeDefined();
    let output = '';
    command?.configureOutput({
      getOutHasColors: () => true,
      writeOut: (text) => {
        output += text;
      },
    });
    command?.outputHelp();
    expect(output).toContain('\x1b[1mNotes:\x1b[22m');
    if (!name) {
      const freeQuota = output.split('\n').find((line) => line.startsWith('    - Free quota: '));
      expect(freeQuota).toContain('\x1b[1mqwencloud benefit free-tier\x1b[22m');
    }
  });
});
