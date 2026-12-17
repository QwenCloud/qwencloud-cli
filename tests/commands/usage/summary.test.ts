import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Command } from 'commander';
import type { ApiClient } from '../../../src/api/client.js';
import type { UsageConsumptionSummaryResponse } from '../../../src/types/usage-consumption.js';
import { runCommand } from '../../helpers/run-command.js';
import { makeMockApiClient } from '../../helpers/api-client.js';
import { CliError } from '../../../src/utils/errors.js';
const holder: { client: ApiClient } = { client: makeMockApiClient() };
const { authSpy, interactiveSpy } = vi.hoisted(() => ({
  authSpy: vi.fn(),
  interactiveSpy: vi.fn(),
}));
vi.mock('../../../src/api/client.js', () => ({ createClient: async () => holder.client }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: authSpy }));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, fn: () => Promise<unknown>) => fn(),
  clearSpinnerLine: () => {},
}));
vi.mock('../../../src/ui/render.js', () => ({ renderInteractive: interactiveSpy }));
const { usageSummaryAction } = await import('../../../src/commands/usage/summary.js');
function build(program: Command) {
  const cmd = program
    .command('usage')
    .command('summary')
    .option('--from <date>')
    .option('--to <date>')
    .option('--period <preset>');
  cmd.action(usageSummaryAction(cmd));
}
beforeEach(() => {
  holder.client = makeMockApiClient();
  authSpy.mockReset().mockResolvedValue(undefined);
  interactiveSpy.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-23T12:30:00+08:00'));
});
afterEach(() => vi.useRealTimers());
async function sample(): Promise<UsageConsumptionSummaryResponse> {
  const value = await makeMockApiClient().getUsageConsumptionSummary({
    range: {
      from: '2026-11-22T00:00:00+08:00',
      to: '2026-11-23T00:00:00+08:00',
      timezone: 'Asia/Shanghai',
      startTime: 0,
      endTime: 1,
    },
  });
  value.pay_as_you_go.usage = [
    { metric: 'tokens', unit: 'tokens', value: '9007199254740993' },
    { metric: 'count', unit: '个数', value: 8 },
    { metric: 'apiCalls', unit: 'count', value: 12 },
    { metric: 'images', unit: null, value: null },
    { metric: 'calls', unit: 'call', value: 0 },
  ];
  value.token_plan_usage.rows = [
    {
      period: { from: value.period.from, to: value.period.to },
      usage: [
        { metric: 'total_tokens', unit: 'tokens', value: 30000 },
        { metric: 'uncached_input_tokens', unit: 'tokens', value: 5000 },
      ],
    },
  ];
  value.pay_as_you_go.data_status = 'complete';
  value.token_plan_usage.data_status = 'complete';
  value.meta.data_status = 'complete';
  return value;
}
describe('consumption summary command', () => {
  it('returns one JSON document containing only the two consumed-quantity sources', async () => {
    const data = await sample();
    data.pay_as_you_go.request_count = 45;
    holder.client = makeMockApiClient({ getUsageConsumptionSummary: async () => data });
    const r = await runCommand(build, ['usage', 'summary', '--format', 'json']);
    expect(r.exitCode ?? 0).toBe(0);
    const output = JSON.parse(r.stdout);
    expect(output).toEqual({
      ...data,
      token_plan_usage: {
        ...data.token_plan_usage,
        note: 'Not filtered by workspace; changing or omitting --workspace does not affect this data.',
      },
    });
    expect(r.stderr).toBe('');
    expect(output).not.toHaveProperty('token_plan_usage.request_count');
    for (const key of ['free_tier', 'coding_plan', 'token_plan', 'balance', 'models'])
      expect(output).not.toHaveProperty(key);
  });
  it.each(['month', 'last-month', '14d'])(
    'rejects unsupported period %s before authentication',
    async (period) => {
      const query = vi.spyOn(holder.client, 'getUsageConsumptionSummary');
      const r = await runCommand(build, [
        'usage',
        'summary',
        '--period',
        period,
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
      expect(authSpy).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    },
  );
  it.each(
    [
      ['--from', '2026-11-22'],
      ['--from', '2026-11-22', '--to', '2026-11-23', '--period', 'week'],
      ['--from', '2026-11-23T10:00:00+08:00', '--to', '2026-11-23T10:00:00+08:00'],
    ].map((args) => ({ args })),
  )('rejects invalid time selection before authentication $args', async ({ args }) => {
    const r = await runCommand(build, ['usage', 'summary', ...args, '--format', 'json']);
    expect(r.exitCode).toBe(4);
    expect(authSpy).not.toHaveBeenCalled();
  });
  it.each(
    [
      ['--period', 'today'],
      ['--period', 'yesterday'],
      ['--from', '2026-11-22', '--to', '2026-11-22'],
    ].map((args) => ({ args })),
  )('preserves calendar selector provenance $args', async ({ args }) => {
    const query = vi.spyOn(holder.client, 'getUsageConsumptionSummary');
    await runCommand(build, ['usage', 'summary', ...args, '--format', 'json']);
    expect(query.mock.calls[0][0].calendarRange).toBe(true);
  });
  it('does not treat explicit midnight timestamps as a calendar selector', async () => {
    const query = vi.spyOn(holder.client, 'getUsageConsumptionSummary');
    await runCommand(build, [
      'usage',
      'summary',
      '--from',
      '2026-11-22T00:00:00+08:00',
      '--to',
      '2026-11-23T00:00:00+08:00',
      '--format',
      'json',
    ]);
    expect(query.mock.calls[0][0].calendarRange).toBe(false);
  });
  it.each(['pay_as_you_go', 'token_plan_usage'] as const)(
    'preserves the other source when %s is unavailable and exits 1',
    async (source) => {
      const data = await sample();
      data[source].data_status = 'unavailable';
      data[source].collection_status = 'unavailable';
      data.meta.data_status = 'partial';
      data.meta.collection_status = 'partial';
      holder.client = makeMockApiClient({ getUsageConsumptionSummary: async () => data });
      const r = await runCommand(build, ['usage', 'summary', '--format', 'json']);
      expect(r.exitCode).toBe(1);
      expect(JSON.parse(r.stdout)).toEqual({
        ...data,
        token_plan_usage: {
          ...data.token_plan_usage,
          note: 'Not filtered by workspace; changing or omitting --workspace does not affect this data.',
        },
      });
      const text = await runCommand(build, ['usage', 'summary', '--format', 'text']);
      expect(text.exitCode).toBe(1);
      expect(text.stdout.match(/Usage data is unavailable\./g)).toHaveLength(1);
      expect(text.stdout).not.toContain('Overall status:');
    },
  );
  it('renders full values and source-specific scope/range in text', async () => {
    const data = await sample();
    data.token_plan_usage.period = { ...data.token_plan_usage.period, timezone: 'Asia/Shanghai' };
    data.token_plan_usage.as_of = null;
    data.pay_as_you_go.as_of = null;
    holder.client = makeMockApiClient({ getUsageConsumptionSummary: async () => data });
    const r = await runCommand(build, ['usage', 'summary', '--format', 'text']);
    expect(r.stdout).toContain('9007199254740993');
    expect(r.stdout).toContain('Metric');
    expect(r.stdout).toContain('Unit');
    expect(r.stdout).toContain('Consumed');
    expect(r.stdout).toMatch(/Total tokens\s+│\s+tokens\s+│\s+30000/);
    expect(r.stdout).toMatch(/Uncached input tokens\s+│\s+tokens\s+│\s+5000/);
    expect(r.stdout).toMatch(/Tokens\s+│\s+tokens\s+│\s+9007199254740993/);
    expect(r.stdout).toMatch(/Media count\s+│\s+items\s+│\s+8/);
    expect(r.stdout).toMatch(/API calls\s+│\s+calls\s+│\s+12/);
    expect(r.stdout).toMatch(/images\s+│\s+-\s+│\s+N\/A/);
    expect(r.stdout).toMatch(/calls\s+│\s+call\s+│\s+0/);
    expect(r.stdout).toMatch(
      /^Usage consumption summary =+\nPersonal Token Plan consumption ─+\n\d{4}-/,
    );
    expect(r.stdout).toMatch(/\n\nPAYG consumption ─+\n\d{4}-/);
    const [personalText, paygText] = r.stdout.split('\n\nPAYG consumption');
    expect(r.stdout.match(/Times: Asia\/Shanghai \(UTC\+8\)\./g)).toHaveLength(1);
    expect(paygText).toMatch(/Notes?:[\s\S]*Times: Asia\/Shanghai/);
    expect(personalText).not.toContain('Updated:');
    expect(paygText).toContain('Updated: N/A');
    expect(r.stdout).toContain('Workspace: ws-default / ap-southeast-1');
    expect(r.stdout).toContain('Scope: individual / ap-southeast-1');
    expect(r.stdout).toContain('benefit free-tier');
    expect(r.stdout).not.toMatch(/Cost|Credits|Balance/);
    expect(r.stdout).not.toContain(String.fromCharCode(27));
  });
  it('does not output a successful result when both sources fail', async () => {
    holder.client = makeMockApiClient({
      getUsageConsumptionSummary: async () => {
        throw new CliError({ code: 'AUTH_REQUIRED', message: 'Not authenticated.', exitCode: 2 });
      },
    });
    const r = await runCommand(build, ['usage', 'summary', '--format', 'json']);
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toBe('');
    expect(JSON.parse(r.stderr).error.code).toBe('AUTH_REQUIRED');
  });
  it('maps cancellation to 130 with no success JSON', async () => {
    holder.client = makeMockApiClient({
      getUsageConsumptionSummary: async () => {
        throw new DOMException('Canceled', 'AbortError');
      },
    });
    const r = await runCommand(build, ['usage', 'summary', '--format', 'json']);
    expect(r.exitCode).toBe(130);
    expect(r.stdout).toBe('');
  });
  it('text retains every collected personal record beyond the interactive page size', async () => {
    const data = await sample();
    const initial = data.token_plan_usage.rows[0]!;
    data.token_plan_usage.rows = Array.from({ length: 21 }, () => ({ ...initial }));
    data.token_plan_usage.rows[20] = {
      ...initial,
      usage: [{ metric: 'last_record', unit: 'tokens', value: '12345678901234567890' }],
    };
    holder.client = makeMockApiClient({ getUsageConsumptionSummary: async () => data });
    const result = await runCommand(build, ['usage', 'summary', '--format', 'text']);
    expect(result.exitCode ?? 0).toBe(0);
    expect(result.stdout).toMatch(/last_record\s+│\s+tokens\s+│\s+12345678901234567890/);
    expect(result.stdout).toContain('Showing 21 of 21');
    expect(result.stdout).toContain('Page 1/1');
    expect(result.stdout).not.toContain(String.fromCharCode(27));
  });
});
