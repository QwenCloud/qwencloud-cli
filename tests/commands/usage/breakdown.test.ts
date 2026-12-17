import { usageOutputLines } from '../../../src/ui/UsageTable.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runCommand } from '../../helpers/run-command.js';
import { withTerminalTty } from '../../helpers/terminal-tty.js';
import { makeMockApiClient } from '../../helpers/api-client.js';
import type { ApiClient } from '../../../src/api/client.js';
import { renderInkForTest, clearRenderedFrames } from '../../helpers/ink-render-mock.js';

// ── Module mocks (hoisted) ───────────────────────────────────────────
// vi.mock is hoisted to the top of the file. Use a holder pattern so each test
// can swap in a fresh client without re-mocking the module.
const holder: { client: ApiClient } = { client: makeMockApiClient() };

const { renderWithInkSpy } = vi.hoisted(() => ({
  renderWithInkSpy: vi.fn<(el: any) => Promise<void>>(),
}));

vi.mock('../../../src/api/client.js', () => ({
  createClient: async () => holder.client,
}));
vi.mock('../../../src/auth/credentials.js', () => ({
  ensureAuthenticated: () => ({}),
}));
// Stop the spinner from tampering with stdout in non-TTY test runs.
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, fn: () => Promise<unknown>) => fn(),
  clearSpinnerLine: () => {},
}));
vi.mock('../../../src/ui/render.js', () => ({
  renderWithInk: renderWithInkSpy,
  renderInteractive: renderWithInkSpy,
  renderWithInkSync: renderWithInkSpy,
}));

// Import the action only AFTER the mocks above are declared (vi.mock is
// hoisted so this is safe; the explicit await import keeps the dependency
// order obvious to a reader).
const { usageBreakdownAction } = await import('../../../src/commands/usage/breakdown.js');

beforeEach(() => {
  holder.client = makeMockApiClient();
  renderWithInkSpy.mockReset();
  renderWithInkSpy.mockImplementation(renderInkForTest);
  clearRenderedFrames();
});

/** Build a Commander subtree mirroring `qwencloud usage breakdown ...`. */
function buildBreakdown(program: import('commander').Command) {
  const usage = program.command('usage');
  const breakdown = usage
    .command('breakdown')
    .option('--model <id>')
    .option('--granularity <g>')
    .option('--from <date>')
    .option('--to <date>')
    .option('--days <n>')
    .option('--period <preset>')
    .option('--format <fmt>');
  breakdown.action(usageBreakdownAction(breakdown));
}

function sample(
  count = 2,
): import('../../../src/types/usage-consumption.js').UsageConsumptionBreakdownResponse {
  const period = {
    from: '2026-11-23T12:00:00.123+08:00',
    to: '2026-11-23T12:20:00.123+08:00',
    timezone: 'Asia/Shanghai',
  };
  const meta = {
    as_of: null,
    data_status: 'complete' as const,
    collection_status: 'complete' as const,
    warnings: [],
  };
  const scope = { type: 'workspace' as const, id: 'ws-default' };
  const usage = [{ metric: 'tokens', unit: 'tokens', value: '9007199254740993' }];
  return {
    period,
    scope,
    model_id: 'qwen-plus',
    granularity: 'minute',
    stepSeconds: 60,
    rows: Array.from({ length: count }, () => ({
      period: { from: period.from, to: '2026-11-23T12:01:00.123+08:00' },
      displayTime: '2026-11-23T12:00:00.123+08:00',
      usage,
      raw_usage: usage,
    })),
    total: { period, scope, usage, raw_usage: usage, meta },
    meta,
  };
}

describe('usage breakdown consumption', () => {
  it('returns one JSON document with actual intervals and separate labels', async () => {
    const response = sample();
    holder.client = makeMockApiClient({ getUsageConsumptionBreakdown: async () => response });
    const r = await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'qwen-plus',
      '--period',
      '6h',
      '--granularity',
      'minute',
      '--format',
      'json',
    ]);
    const data = JSON.parse(r.stdout);
    expect(r.exitCode).toBeUndefined();
    expect(r.stderr).toBe('');
    expect(data.granularity).toBe('minute');
    expect(data.stepSeconds).toBe(60);
    expect(data.period).toEqual(response.period);
    expect(data.rows).toEqual(response.rows);
    expect(r.stdout).not.toMatch(/cost|currency/);
  });
  it('unknown exact model is queried without a directory lookup and can return empty', async () => {
    const directory = vi.spyOn(holder.client, 'listModels');
    const query = vi.spyOn(holder.client, 'getUsageConsumptionBreakdown');
    const r = await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'unknown-model',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBeUndefined();
    expect(JSON.parse(r.stdout).rows).toEqual([]);
    expect(directory).not.toHaveBeenCalled();
    expect(query.mock.calls[0][0].model).toBe('unknown-model');
  });
  it.each([
    ['1h', 'minute'],
    ['6h', 'hour'],
    ['week', 'day'],
  ])('default %s granularity is %s', async (period, granularity) => {
    const query = vi.spyOn(holder.client, 'getUsageConsumptionBreakdown');
    await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'qwen-plus',
      '--period',
      period,
      '--format',
      'json',
    ]);
    expect(query.mock.calls[0][0].granularity).toBe(granularity);
  });
  it.each(['month', 'quarter', 'day'])(
    'rejects %s for 1h before business requests',
    async (granularity) => {
      const query = vi.spyOn(holder.client, 'getUsageConsumptionBreakdown');
      const r = await runCommand(buildBreakdown, [
        'usage',
        'breakdown',
        '--model',
        'qwen-plus',
        '--period',
        '1h',
        '--granularity',
        granularity,
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
      expect(query).not.toHaveBeenCalled();
    },
  );
  it('requires a model before querying', async () => {
    const query = vi.spyOn(holder.client, 'getUsageConsumptionBreakdown');
    const r = await runCommand(buildBreakdown, ['usage', 'breakdown', '--format', 'json']);
    expect(r.exitCode).toBe(4);
    expect(query).not.toHaveBeenCalled();
  });
  it('text shows only the actual ranges, with compact dates and precise times', async () => {
    const data = sample();
    data.rows[1]!.period = { from: '2026-11-23T04:01:00Z', to: '2026-11-23T04:02:00Z' };
    data.rows.push({
      ...data.rows[0]!,
      period: { from: '2026-11-23T15:59:12Z', to: '2026-11-23T16:00:12.0000Z' },
    });
    holder.client = makeMockApiClient({ getUsageConsumptionBreakdown: async () => data });
    const r = await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'qwen-plus',
      '--format',
      'text',
    ]);
    expect(r.stdout).toContain('9007199254740993');
    expect(r.stdout).toContain('Granularity: minute');
    expect(r.stdout).toContain('2026-11-23 12:00:00.123 → 12:01:00.123');
    expect(r.stdout).toContain('2026-11-23 12:01 → 12:02');
    expect(r.stdout).toContain('2026-11-23 23:59:12 → 2026-11-24 00:00:12.0000');
    expect(r.stdout).not.toContain('Time label:');
    expect(r.stdout).toContain('Total');
    expect(r.stdout).not.toContain('\u001b');
  });
  it('table pages the complete series and retains full Total', async () => {
    holder.client = makeMockApiClient({ getUsageConsumptionBreakdown: async () => sample(21) });
    await withTerminalTty(true, true, () =>
      runCommand(buildBreakdown, [
        'usage',
        'breakdown',
        '--model',
        'qwen-plus',
        '--format',
        'table',
      ]),
    );
    const props = renderWithInkSpy.mock.calls[0][0].props;
    expect(props.compact).toBe(true);
    expect(props.perPage).toBe(10);
    expect(props.totalItems).toBe(21);
    const pageContent = usageOutputLines(props, props.initial, 1, 180).join('\n');
    expect(pageContent).toContain('2026-11-23 12:00:00.123 → 12:01:00.123');
    expect(pageContent).not.toContain('Time label:');
    expect(pageContent).toContain('Total');
    expect(pageContent).toContain('9007199254740993');
    expect((await props.loadPage(3)).rows).toHaveLength(1);
  });
  it('partial precision data is retained with exit 1', async () => {
    const data = sample();
    data.meta = { ...data.meta, data_status: 'partial', warnings: ['Precision lost.'] };
    holder.client = makeMockApiClient({ getUsageConsumptionBreakdown: async () => data });
    const r = await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'qwen-plus',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.stdout).rows).toHaveLength(2);
    const text = await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'qwen-plus',
      '--format',
      'text',
    ]);
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain('Usage data may be incomplete.');
    expect(text.stderr).toContain('Warning: Precision lost.');
  });
  it('cancellation does not print a successful empty result', async () => {
    holder.client = makeMockApiClient({
      getUsageConsumptionBreakdown: async () => {
        throw new DOMException('Canceled', 'AbortError');
      },
    });
    const r = await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'qwen-plus',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBe(130);
    expect(r.stdout).toBe('');
  });
  it('API or download failure does not become a successful empty result', async () => {
    holder.client = makeMockApiClient({
      getUsageConsumptionBreakdown: async () => {
        throw new Error('download failed');
      },
    });
    const r = await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'qwen-plus',
      '--format',
      'json',
    ]);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('download failed');
  });
  it('text retains all collected records beyond the interactive page size', async () => {
    const data = sample(21);
    data.rows[20]!.usage = [
      { metric: 'last_record', unit: 'tokens', value: '12345678901234567890' },
    ];
    holder.client = makeMockApiClient({ getUsageConsumptionBreakdown: async () => data });
    const result = await runCommand(buildBreakdown, [
      'usage',
      'breakdown',
      '--model',
      'qwen-plus',
      '--format',
      'text',
    ]);
    expect(result.exitCode ?? 0).toBe(0);
    expect(result.stdout).toContain('last_record: 12345678901234567890');
    expect(result.stdout).toContain('Showing 21 of 21');
    expect(result.stdout).toContain('Page 1/1');
    expect(result.stdout).not.toContain(String.fromCharCode(27));
  });
});
