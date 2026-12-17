import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from 'commander';
import type { ReactElement } from 'react';
import type { ApiClient } from '../../../src/api/client.js';
import { registerUsageCommands } from '../../../src/commands/usage/index.js';
import type {
  ConsumptionMeta,
  ConsumptionMetric,
  UsageConsumptionBreakdownResponse,
  UsageConsumptionSummaryResponse,
  UsagePaygResponse,
} from '../../../src/types/usage-consumption.js';
import { usageOutputLines, type UsageTableOptions } from '../../../src/ui/UsageTable.js';
import { stripAnsi } from '../../../src/ui/textWrap.js';
import { interruptActiveCommand } from '../../../src/utils/command-interrupt.js';
import { makeMockApiClient } from '../../helpers/api-client.js';
import { runCommand } from '../../helpers/run-command.js';
import { withTerminalTty } from '../../helpers/terminal-tty.js';

const holder: { client: ApiClient } = { client: makeMockApiClient() };
const { interactiveSpy, staticSpy, spinnerSpy } = vi.hoisted(() => ({
  interactiveSpy: vi.fn<(element: ReactElement<UsageTableOptions>) => Promise<void>>(),
  staticSpy:
    vi.fn<
      (element: ReactElement<{ children: ReactElement<{ children: string }>[] }>) => Promise<void>
    >(),
  spinnerSpy: vi.fn(async (_label: string, action: () => Promise<unknown>) => action()),
}));
vi.mock('../../../src/api/client.js', () => ({ createClient: async () => holder.client }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: async () => ({}) }));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: spinnerSpy,
  clearSpinnerLine: () => {},
}));
vi.mock('../../../src/ui/render.js', () => ({
  renderInteractive: interactiveSpy,
  renderWithInk: staticSpy,
  renderWithInkSync: interactiveSpy,
}));
const { usagePaygAction } = await import('../../../src/commands/usage/payg.js');
const { usageBreakdownAction } = await import('../../../src/commands/usage/breakdown.js');
const { usageSummaryAction } = await import('../../../src/commands/usage/summary.js');

const period = {
  from: '2026-11-23T10:00:00+08:00',
  to: '2026-11-23T12:00:00+08:00',
  timezone: 'Asia/Shanghai',
};
const summaryPeriod = { ...period, from: '2026-11-22T15:00:00+08:00' };
const publicScope = { kind: 'workspace' as const, region: 'ap-southeast-1', id: 'ws-default' };
const internalScope = { type: 'workspace' as const, id: 'ws-default' };
const asOf = '2026-11-23T11:59:00+08:00';
const totalValue = '18014398509481986';
const tokenMetrics: ConsumptionMetric[] = [
  { metric: 'total_tokens', unit: 'tokens', value: '9007199254740993' },
  { metric: 'input_tokens', unit: 'tokens', value: '9007199254740983' },
  { metric: 'uncached_input_tokens', unit: 'tokens', value: '9007199254740903' },
  { metric: 'cached_tokens', unit: 'tokens', value: '80.0001' },
  { metric: 'output_tokens', unit: 'tokens', value: '10.0002' },
];
const rawMetrics: ConsumptionMetric[] = [
  { metric: 'provider_unlisted_metric', unit: 'characters', value: '123.4500' },
  { metric: 'total_tokens', unit: 'tokens', value: totalValue },
];
const tokenLabels = [
  'Total tokens',
  'Input tokens',
  'Uncached input tokens',
  'Cached tokens',
  'Output tokens',
];
type DataStatus = 'complete' | 'partial' | 'empty';
function meta(data_status: DataStatus = 'complete'): ConsumptionMeta {
  return { as_of: asOf, data_status, collection_status: 'complete', warnings: [] };
}
function paygFixture(status: DataStatus = 'complete', page = 1): UsagePaygResponse {
  const resultMeta = meta(status);
  const empty = status === 'empty';
  return {
    period,
    filters: { models: ['qwen-plus'], sortField: 'callCount', sortOrder: 'desc' },
    models: empty
      ? []
      : [{ model_id: page > 1 ? 'qwen-next' : 'qwen-plus', usage: tokenMetrics, request_count: 0 }],
    total: {
      period,
      scope: internalScope,
      usage: empty ? [] : [{ metric: 'tokens', unit: 'tokens', value: totalValue }],
      raw_usage: empty ? [] : rawMetrics,
      meta: resultMeta,
    },
    totalCount: empty ? 0 : 21,
    page,
    pageSize: 10,
    hasMore: !empty && page < 3,
    maxResults: 10,
    meta: resultMeta,
  };
}
function seriesRows(queryPeriod = period, stepSeconds = 60) {
  return Array.from({ length: 21 }, (_, index) => ({
    period: {
      from: new Date(Date.parse(queryPeriod.from) + index * stepSeconds * 1000).toISOString(),
      to: new Date(Date.parse(queryPeriod.from) + (index + 1) * stepSeconds * 1000).toISOString(),
    },
    displayTime: new Date(Date.parse(queryPeriod.from) + index * stepSeconds * 1000).toISOString(),
    usage: tokenMetrics,
    raw_usage: rawMetrics,
  }));
}
function breakdownFixture(status: DataStatus = 'complete'): UsageConsumptionBreakdownResponse {
  const resultMeta = meta(status);
  const empty = status === 'empty';
  return {
    period,
    scope: internalScope,
    model_id: 'qwen-plus',
    granularity: 'minute',
    stepSeconds: 60,
    rows: empty ? [] : seriesRows(),
    total: {
      period,
      scope: internalScope,
      usage: empty ? [] : [{ metric: 'tokens', unit: 'tokens', value: totalValue }],
      raw_usage: empty ? [] : rawMetrics,
      meta: resultMeta,
    },
    meta: resultMeta,
  };
}
function summaryFixture(): UsageConsumptionSummaryResponse {
  const resultMeta = meta();
  return {
    period: summaryPeriod,
    pay_as_you_go: {
      ...resultMeta,
      period: summaryPeriod,
      scope: publicScope,
      usage: [{ metric: 'tokens', unit: 'tokens', value: totalValue }],
      raw_usage: rawMetrics,
    },
    token_plan_usage: {
      ...resultMeta,
      period: summaryPeriod,
      scope: { kind: 'individual', region: 'ap-southeast-1', id: null },
      granularity: 'hour',
      stepSeconds: 3600,
      rows: seriesRows(summaryPeriod, 3600).map(({ period: rowPeriod, usage }) => ({
        period: rowPeriod,
        usage,
      })),
    },
    meta: resultMeta,
    note: 'For free quota use qwencloud benefit free-tier.',
  };
}
function build(program: Command) {
  const usage = program.command('usage');
  const payg = usage.command('payg');
  const breakdown = usage.command('breakdown').option('--model <id>').option('--granularity <g>');
  const summary = usage.command('summary');
  for (const cmd of [payg, breakdown, summary])
    cmd.option('--from <date>').option('--to <date>').option('--period <preset>');
  payg
    .option('--model <id>')
    .option('--page <n>')
    .option('--page-size <n>')
    .option('--sort-field <field>')
    .option('--sort-order <order>');
  payg.action(usagePaygAction(payg));
  breakdown.action(usageBreakdownAction(breakdown));
  summary.action(usageSummaryAction(summary));
}
const commands = [
  { name: 'payg', args: [] },
  { name: 'breakdown', args: ['--model', 'qwen-plus'] },
  { name: 'summary', args: [] },
];

beforeEach(() => {
  interactiveSpy.mockReset().mockResolvedValue(undefined);
  staticSpy.mockReset().mockResolvedValue(undefined);
  spinnerSpy.mockClear();
  holder.client = makeMockApiClient({
    getUsagePayg: async (options) => paygFixture('complete', options.page),
    getUsageConsumptionBreakdown: async () => breakdownFixture(),
    getUsageConsumptionSummary: async () => summaryFixture(),
  });
});

describe('public consumption command contracts', () => {
  it.each(['payg', 'logs', 'breakdown'])(
    '%s cancels its initial request and discards a late success on interrupt',
    async (name) => {
      let requestSignal: AbortSignal | undefined;
      let interruptHandled = false;
      function interruptBeforeResponse<T>(signal: AbortSignal | undefined, response: Promise<T>) {
        requestSignal = signal;
        interruptHandled = interruptActiveCommand();
        return response;
      }
      const client = makeMockApiClient({
        getUsagePayg: (options) =>
          interruptBeforeResponse(options.signal, holder.client.getUsagePayg(options)),
        getUsageConsumptionLogs: (options) =>
          interruptBeforeResponse(options.signal, holder.client.getUsageConsumptionLogs(options)),
        getUsageConsumptionBreakdown: (options) =>
          interruptBeforeResponse(
            options.signal,
            holder.client.getUsageConsumptionBreakdown(options),
          ),
      });
      const result = await withTerminalTty(true, true, () =>
        runCommand(
          (program) => registerUsageCommands(program, async () => client),
          ['usage', name, '--model', 'qwen-plus', '--format', 'table'],
        ),
      );
      expect(requestSignal).toBeInstanceOf(AbortSignal);
      expect(interruptHandled).toBe(true);
      expect(requestSignal?.aborted).toBe(true);
      expect(result.exitCode).toBe(130);
      expect(result.stdout).toBe('');
      expect(interactiveSpy).not.toHaveBeenCalled();
      expect(staticSpy).not.toHaveBeenCalled();
      expect(interruptActiveCommand()).toBe(false);
    },
  );

  it.each([
    { status: 'complete', requests: { request_count: 45 } },
    { status: 'partial', requests: {} },
    { status: 'empty', requests: { request_count: 0 } },
  ] as const)(
    'serializes PAYG $status into its public envelope without leaking the internal Total DTO',
    async ({ status, requests }) => {
      const fixture = paygFixture(status);
      Object.assign(fixture.total, requests);
      holder.client = makeMockApiClient({ getUsagePayg: async () => fixture });
      const result = await runCommand(build, ['usage', 'payg', '--format', 'json']);
      expect(result.exitCode ?? 0).toBe(status === 'partial' ? 1 : 0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual({
        period,
        scope: publicScope,
        filters: fixture.filters,
        pay_as_you_go: {
          models: fixture.models,
          total: {
            usage: fixture.total.usage,
            data_status: status,
            raw_usage: fixture.total.raw_usage,
            ...requests,
          },
          totalCount: fixture.totalCount,
          page: fixture.page,
          pageSize: fixture.pageSize,
          hasMore: fixture.hasMore,
          maxResults: fixture.maxResults,
        },
        meta: fixture.meta,
      });
      expect(fixture.total.scope).toEqual(internalScope);
      expect(fixture).toHaveProperty('models');
      expect(result.stdout).not.toContain(String.fromCharCode(27));
    },
  );
  it.each(['complete', 'partial', 'empty'] as const)(
    'serializes breakdown %s with the public scope and compact Total',
    async (status) => {
      const fixture = breakdownFixture(status);
      holder.client = makeMockApiClient({ getUsageConsumptionBreakdown: async () => fixture });
      const result = await runCommand(build, [
        'usage',
        'breakdown',
        '--model',
        'qwen-plus',
        '--format',
        'json',
      ]);
      expect(result.exitCode ?? 0).toBe(status === 'partial' ? 1 : 0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual({
        period,
        scope: publicScope,
        model_id: fixture.model_id,
        granularity: fixture.granularity,
        stepSeconds: fixture.stepSeconds,
        rows: fixture.rows,
        total: {
          usage: fixture.total.usage,
          data_status: status,
          raw_usage: fixture.total.raw_usage,
        },
        meta: fixture.meta,
      });
      expect(fixture.scope).toEqual(internalScope);
      expect(fixture.total.scope).toEqual(internalScope);
      expect(result.stdout).not.toContain(String.fromCharCode(27));
    },
  );
  it.each(commands)(
    '$name text remains complete and does not start a spinner on a TTY',
    async ({ name, args }) => {
      const result = await withTerminalTty(true, true, () =>
        runCommand(build, ['usage', name, ...args, '--format', 'text']),
      );
      expect(result.exitCode ?? 0).toBe(0);
      expect(spinnerSpy).not.toHaveBeenCalled();
      expect(interactiveSpy).not.toHaveBeenCalled();
      expect(result.stdout).not.toContain(String.fromCharCode(27));
      expect(result.stdout).toContain(totalValue);
      expect(result.stdout).not.toMatch(/; collection:|Usage data may be incomplete\./);
      expect(result.stdout).toContain('Updated: 2026-11-23 11:59:00');
      expect(result.stdout).not.toMatch(/as of:|; step:|request ID=all/i);
      for (const metric of tokenMetrics) expect(result.stdout).toContain(String(metric.value));
    },
  );
  it.each([
    { mode: 'date', status: 'complete', exitCode: 0 },
    { mode: 'RFC3339', status: 'partial', exitCode: 1 },
  ] as const)(
    'prints all summary rows once for an explicit $mode range with $status data',
    async ({ mode, status, exitCode }) => {
      const data = summaryFixture();
      if (status === 'partial') {
        data.token_plan_usage.collection_status = status;
        data.token_plan_usage.data_status = status;
        data.meta.collection_status = status;
        data.meta.data_status = status;
      }
      const query = vi.fn(async () => data);
      holder.client = makeMockApiClient({ getUsageConsumptionSummary: query });
      const now = Date.now();
      const stamp = (days: number) => {
        const value = new Date(now - days * 86_400_000).toISOString();
        return mode === 'date' ? value.slice(0, 10) : value;
      };
      const result = await withTerminalTty(true, true, () =>
        runCommand(build, [
          'usage',
          'summary',
          '--from',
          stamp(3),
          '--to',
          stamp(2),
          '--format',
          'table',
        ]),
      );
      expect(result.exitCode ?? 0).toBe(exitCode);
      expect(query).toHaveBeenCalledTimes(1);
      expect(interactiveSpy).not.toHaveBeenCalled();
      expect(staticSpy).toHaveBeenCalledTimes(1);
      const output = stripAnsi(
        staticSpy.mock.calls[0]![0].props.children.map((line) => line.props.children).join('\n'),
      );
      expect(output.match(/9007199254740993/g)).toHaveLength(21);
      expect(output).toContain('PAYG consumption');
      expect(output).toContain(totalValue);
      expect(output).not.toMatch(/Page \d+\/\d+|Page size|Has more:/);
      if (status === 'partial') expect(output).toContain('Usage data may be incomplete.');
    },
  );
  it.each(commands)(
    '$name exposes complete adaptive page content and metadata',
    async ({ name, args }) => {
      const personalPeriod = {
        ...summaryPeriod,
        from: '2026-11-22T14:00:00+08:00',
        to: '2026-11-23T13:00:00+08:00',
      };
      const personalAsOf = '2026-11-23T11:45:00+08:00';
      const distinctSummary = name === 'summary' ? summaryFixture() : undefined;
      if (distinctSummary) {
        distinctSummary.token_plan_usage.period = personalPeriod;
        distinctSummary.token_plan_usage.as_of = personalAsOf;
        distinctSummary.token_plan_usage.data_status = 'partial';
        distinctSummary.token_plan_usage.collection_status = 'partial';
        distinctSummary.token_plan_usage.rows = seriesRows(personalPeriod, 3600).map(
          ({ period: rowPeriod, usage }) => ({ period: rowPeriod, usage }),
        );
        distinctSummary.meta.data_status = 'partial';
        distinctSummary.meta.collection_status = 'partial';
        holder.client = makeMockApiClient({
          getUsageConsumptionSummary: async () => distinctSummary,
        });
      }
      const result = await withTerminalTty(true, true, () =>
        runCommand(build, ['usage', name, ...args, '--format', 'table']),
      );
      expect(result.exitCode ?? 0).toBe(distinctSummary ? 1 : 0);
      expect(interactiveSpy).toHaveBeenCalledTimes(1);
      const props = interactiveSpy.mock.calls[0]![0].props;
      expect(typeof props.loadPage).toBe('function');
      expect(props.totalItems).toBe(21);
      expect(props.perPage).toBe(10);
      const expectedPeriod = name === 'summary' ? summaryPeriod : period;
      const firstPage = props.initial;
      for (const width of [300, 20, 300]) {
        const output = stripAnsi(usageOutputLines(props, firstPage, 1, width).join('\n'));
        const completePage = output.replace(/\s/g, '');
        expect(completePage).not.toContain(';collection:');
        expect(completePage).not.toMatch(/asof:|;step:|requestID=all/i);
        const compact = (value: string) =>
          value.replace('T', ' ').replace('+08:00', '').replace(/\s/g, '');
        for (const value of [
          expectedPeriod.from,
          expectedPeriod.to,
          expectedPeriod.timezone,
          'Updated: 2026-11-23 11:59:00',
          'ap-southeast-1',
          'Workspace: ws-default',
        ])
          expect(completePage).toContain(compact(value));
        if (distinctSummary) {
          expect(completePage).toContain('PersonalTokenPlanconsumption');
          if (width === 20) {
            expect(completePage).toContain('Consumed:');
            for (const [index, metric] of tokenMetrics.entries())
              expect(completePage).toContain(
                compact(tokenLabels[index] + ': ' + metric.value + ' ' + metric.unit),
              );
          }
          const [personalSection, paygSection] = completePage
            .split('PersonalTokenPlanconsumption')[1]!
            .split('PAYGconsumption');
          for (const value of [
            summaryPeriod.from,
            summaryPeriod.to,
            'Updated: 2026-11-23 11:59:00',
            'Workspace: ws-default / ap-southeast-1',
          ])
            expect(paygSection).toContain(compact(value));
          expect(paygSection).not.toContain('Usagedatamaybeincomplete.');
          for (const value of [
            personalPeriod.from,
            personalPeriod.to,
            `Updated: ${personalAsOf}`,
            'Scope: individual / ap-southeast-1',
            'Usage data may be incomplete.',
          ])
            expect(personalSection).toContain(compact(value));
          expect(completePage).toContain(compact(distinctSummary.note));
          expect(completePage).toContain('qwencloudbenefitfree-tier');
        }
        if (name === 'summary') expect(completePage).toContain('Granularity:hour');
        if (name === 'breakdown') expect(completePage).toContain('Granularity:minute');
        if (name === 'payg') {
          expect(completePage).toContain('qwen-plus');
          expect(completePage).toContain('Sort:Totalrequests(hightolow)');
          expect(completePage).not.toContain('callCount');
        }
        for (const metric of tokenMetrics) expect(output).toContain(String(metric.value));
        for (const label of tokenLabels)
          expect(output.toLowerCase().replace(/[_\s]/g, '')).toContain(
            label.toLowerCase().replace(/\s/g, ''),
          );
        expect(completePage).toContain(totalValue);
      }
      const lastPage = await props.loadPage(3);
      expect(lastPage.rows).toHaveLength(1);
      for (const metric of tokenMetrics)
        expect(Object.values(lastPage.rows[0]!).join('\n')).toContain(String(metric.value));
    },
  );
  it('keeps the later PAYG page refresh metadata separate and restores the initial page metadata', async () => {
    const first = paygFixture();
    const later = paygFixture('partial', 3);
    const laterAsOf = '2026-11-23T12:05:00+08:00';
    later.meta.as_of = laterAsOf;
    later.total.meta = { ...first.total.meta };
    const query = vi.fn(
      async (options: import('../../../src/types/usage-consumption.js').UsagePaygOptions) =>
        options.page === 3 ? later : first,
    );
    holder.client = makeMockApiClient({ getUsagePayg: query });
    interactiveSpy.mockImplementation(async (element) => {
      const props = element.props;
      const initial = props.initial;
      const firstOutput = stripAnsi(usageOutputLines(props, initial, 1, 300).join('\n'));
      expect(firstOutput).toContain('Page 1/3');
      expect(firstOutput).toContain('Updated: 2026-11-23 11:59:00');
      expect(firstOutput).not.toContain('Page updated:');
      expect(firstOutput).not.toMatch(/; collection:|Usage data may be incomplete\./);
      const thirdPage = await props.loadPage(3);
      const thirdOutput = stripAnsi(usageOutputLines(props, thirdPage, 3, 300).join('\n'));
      expect(thirdOutput).toContain('Page 3/3');
      expect(thirdOutput).toContain('Page updated: 2026-11-23 12:05:00');
      expect(thirdOutput).toContain('Usage data may be incomplete.');
      expect(thirdOutput).toContain('Updated: 2026-11-23 11:59:00');
      expect(thirdOutput).not.toContain('; collection:');
      expect(thirdOutput).toContain(totalValue);
      const restoredOutput = stripAnsi(usageOutputLines(props, initial, 1, 300).join('\n'));
      expect(restoredOutput).toEqual(firstOutput);
      expect(restoredOutput).not.toContain(laterAsOf);
    });
    const result = await withTerminalTty(true, true, () =>
      runCommand(build, ['usage', 'payg', '--format', 'table']),
    );
    expect(result.exitCode).toBe(1);
    expect(query.mock.calls.map(([options]) => options.page)).toEqual([1, 3]);
  });
  it.each(commands)(
    '$name maps the interactive interrupt callback to exit 130',
    async ({ name, args }) => {
      interactiveSpy.mockImplementation(async (element) => element.props.onInterrupt?.());
      const result = await withTerminalTty(true, true, () =>
        runCommand(build, ['usage', name, ...args, '--format', 'table']),
      );
      expect(interactiveSpy).toHaveBeenCalledTimes(1);
      expect(typeof interactiveSpy.mock.calls[0]![0].props.onInterrupt).toBe('function');
      expect(result.exitCode).toBe(130);
      expect(result.stdout).toBe('');
    },
  );
});
