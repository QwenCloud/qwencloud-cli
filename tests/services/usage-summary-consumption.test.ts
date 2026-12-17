import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerUsageCommands } from '../../src/commands/usage/index.js';
import { UsageConsumptionSummaryService } from '../../src/services/usage/summary.js';
import { TOKEN_PLAN_INDIVIDUAL_TIERS } from '../../src/types/tokenplan-tiers.js';
import type { ConsumptionMetric, UsageRange } from '../../src/types/usage-consumption.js';
import { resolveIndividualUsageRange, resolveUsageRange } from '../../src/utils/usage-query.js';
import { makeMockApiClient } from '../helpers/api-client.js';
import { runCommand } from '../helpers/run-command.js';
import {
  USAGE_WORKSPACE_LIST_API,
  USAGE_WORKSPACE_TENANT,
  usageWorkspaceList,
} from '../fixtures/usage-workspace.js';

vi.mock('../../src/auth/credentials.js', () => ({ ensureAuthenticated: vi.fn() }));

const CONFIG_API = 'zeldaEasy.bailian-telemetry.platform-model.getModelUsageConfig';
const PAYG_API = 'zeldaEasy.bailian-telemetry.platform-model.getModelStatistic';
const HISTORY_API = 'zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss';
const SUBSCRIPTION_API = 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription';
const DOWNLOAD_URL = 'https://mock-api.test.qwencloud.com/personal-history.json';
const NOW = new Date('2026-11-23T18:30:00+08:00');
const T08 = Date.parse('2026-11-23T08:00:00+08:00');
const T09 = Date.parse('2026-11-23T09:00:00+08:00');
const T10 = Date.parse('2026-11-23T10:00:00+08:00');
const METRICS = [
  'total_tokens',
  'input_tokens',
  'uncached_input_tokens',
  'cached_tokens',
  'output_tokens',
];
const NO_SUBSCRIPTION = { code: 'SUCCESS', success: true };
const ACTIVE_SUBSCRIPTION = {
  code: 'SUCCESS',
  success: true,
  data: {
    status: 'VALID',
    instanceCode: 'fixture-personal',
    specCode: TOKEN_PLAN_INDIVIDUAL_TIERS[0].specCode,
    remainingDays: 10,
    startTime: Date.parse('2026-11-22T18:30:00+08:00'),
    endTime: Date.parse('2026-11-24T18:30:00+08:00'),
    autoRenewFlag: false,
  },
};

type SummaryClient = ConstructorParameters<typeof UsageConsumptionSummaryService>[0];
type EnvelopeInput = Parameters<SummaryClient['callEnvelopeApi']>[0];
type CsDataInput = Parameters<SummaryClient['callCsDataApi']>[0];
type Reader = NonNullable<ConstructorParameters<typeof UsageConsumptionSummaryService>[1]>;
type Summary = Awaited<ReturnType<UsageConsumptionSummaryService['getSummary']>>;

interface ExternalFixtures {
  onPendingConfigAbort?: () => void;
  workspaceError?: Error;
  payg?: unknown;
  history?: unknown;
  subscription?: unknown;
  paygError?: Error;
  historyError?: Error;
  subscriptionError?: Error;
  downloadBody?: string;
  downloadError?: Error;
}

beforeEach(() => {
  vi.stubEnv('TZ', 'Asia/Shanghai');
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function queryRange(
  from = '2026-11-23T07:15:00+08:00',
  to = '2026-11-23T10:00:00+08:00',
  timezone = 'Asia/Shanghai',
): UsageRange {
  return { from, to, timezone, startTime: Date.parse(from), endTime: Date.parse(to) };
}

function createService(fixtures: ExternalFixtures = {}) {
  const callEnvelopeApi = vi.fn<(opts: EnvelopeInput) => Promise<unknown>>();
  callEnvelopeApi.mockImplementation(async (input) => {
    switch (input.api) {
      case USAGE_WORKSPACE_LIST_API:
        if (fixtures.workspaceError) throw fixtures.workspaceError;
        return usageWorkspaceList;
      case CONFIG_API:
        if (fixtures.onPendingConfigAbort) {
          input.signal?.addEventListener('abort', fixtures.onPendingConfigAbort, { once: true });
          // A stalled transport may not settle even after receiving the signal.
          return new Promise<never>(() => {});
        }
        return { usageUnitMapping: {} };
      case PAYG_API:
        if (fixtures.paygError) throw fixtures.paygError;
        return fixtures.payg ?? { usages: [{ key: 'total_tokens', unit: 'tokens', value: '600' }] };
      case HISTORY_API:
        if (fixtures.historyError) throw fixtures.historyError;
        return fixtures.history ?? { originData: [] };
      default:
        throw new Error(`Unexpected read: ${input.api}`);
    }
  });
  const callCsDataApi = vi.fn<(opts: CsDataInput) => Promise<unknown>>();
  callCsDataApi.mockImplementation(async (input) => {
    if (input.api !== SUBSCRIPTION_API)
      throw new Error(`Unexpected subscription read: ${input.api}`);
    if (fixtures.subscriptionError) throw fixtures.subscriptionError;
    return input.parse(fixtures.subscription ?? ACTIVE_SUBSCRIPTION);
  });
  const read = vi.fn<Reader['read']>();
  read.mockImplementation(async () => {
    if (fixtures.downloadError) throw fixtures.downloadError;
    return fixtures.downloadBody ?? '[]';
  });
  return {
    service: new UsageConsumptionSummaryService(
      {
        callEnvelopeApi: callEnvelopeApi as SummaryClient['callEnvelopeApi'],
        callCsDataApi: callCsDataApi as SummaryClient['callCsDataApi'],
      },
      { read },
    ),
    callEnvelopeApi,
    callCsDataApi,
    read,
  };
}

function requireMetric(metrics: ConsumptionMetric[], metric: string, unit?: string | null) {
  const found = metrics.find(
    (entry) => entry.metric === metric && (unit === undefined || entry.unit === unit),
  );
  expect(found).toBeDefined();
  if (!found) throw new Error(`Missing metric: ${metric}/${unit}`);
  return found;
}

function expectZeroBucket(row: Summary['token_plan_usage']['rows'][number]): void {
  expect(row.usage).toHaveLength(5);
  for (const metric of METRICS) expect(String(requireMetric(row.usage, metric).value)).toBe('0');
}

function expectInterval(period: { from: string; to: string }, from: string, to: string): void {
  expect(Date.parse(period.from)).toBe(Date.parse(from));
  expect(Date.parse(period.to)).toBe(Date.parse(to));
}

const HISTORY = [
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'total_tokens', unit: 'tokens' },
    points: [
      { timestamp: T08, value: '130' },
      { timestamp: T10, value: '20' },
    ],
    step: 3600,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'input_tokens', unit: 'tokens' },
    points: [
      { timestamp: T08, value: '100' },
      { timestamp: T10, value: '10' },
    ],
    step: 3600,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'input_tokens', unit: 'tokens' },
    points: [{ timestamp: T08, value: '10' }],
    step: 3600,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'cached_tokens', unit: 'tokens' },
    points: [{ timestamp: T08, value: '20' }],
    step: 3600,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'output_tokens', unit: 'tokens' },
    points: [
      { timestamp: T08, value: '30' },
      { timestamp: T10, value: '5' },
    ],
    step: 3600,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'uncached_input_tokens', unit: 'tokens' },
    points: [{ timestamp: T08, value: '999' }],
    step: 3600,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'cumsum',
    labels: { usage_type: 'total_tokens', unit: 'tokens' },
    points: [{ timestamp: T09, value: '9999' }],
    step: 3600,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'count', unit: 'tokens' },
    points: [{ timestamp: T08, value: '77' }],
    step: 3600,
  },
];

describe('summary command with independent source reads', () => {
  function runSummary(service: UsageConsumptionSummaryService, args: string[]) {
    const client = makeMockApiClient({
      getUsageConsumptionSummary: (options) => service.getSummary(options),
    });
    return runCommand(
      (program) => registerUsageCommands(program, async () => client),
      ['usage', 'summary', ...args, '--format', 'json'],
    );
  }

  it('rounds a precise start down without expanding a date-only end twice', async () => {
    const { service, callEnvelopeApi } = createService();
    const from = '2026-11-22T19:15:00+08:00';
    const end = '2026-11-23T00:00:00+08:00';
    const result = await runSummary(service, ['--from', from, '--to', '2026-11-22']);
    expect(result.exitCode ?? 0).toBe(0);
    const data = JSON.parse(result.stdout);
    expectInterval(data.pay_as_you_go.period, from, end);
    expectInterval(data.token_plan_usage.period, '2026-11-22T19:00:00+08:00', end);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: HISTORY_API,
        data: expect.objectContaining({
          startTime: Date.parse('2026-11-22T19:00:00+08:00'),
          endTime: Date.parse(end),
          step: 3600,
        }),
      }),
    );
  });

  it('retains completed PAYG data when the 30-second summary deadline cancels history', async () => {
    const { service, read } = createService({ history: { dataDownloadUrl: DOWNLOAD_URL } });
    let abortedAt: number | undefined;
    read.mockImplementationOnce(
      (_url, signal) =>
        new Promise<string>((resolve, reject) => {
          setTimeout(() => resolve('[]'), 30_001);
          signal?.addEventListener('abort', () => {
            abortedAt = Date.now();
            reject(signal.reason);
          });
        }),
    );
    const pending = runSummary(service, ['--period', '6h']);
    await vi.advanceTimersByTimeAsync(30_001);
    const result = await pending;
    expect(abortedAt).toBe(NOW.getTime() + 30_000);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      pay_as_you_go: { data_status: 'complete', usage: [{ metric: 'tokens', value: '600' }] },
      token_plan_usage: { data_status: 'unavailable' },
      meta: { data_status: 'partial', collection_status: 'partial' },
    });
  });
});

describe('individual history interval selection', () => {
  it.each([
    [
      '2026-11-23T07:15:00.123+08:00',
      '2026-11-23T10:00:00.456+08:00',
      '2026-11-23T07:00:00+08:00',
      '2026-11-23T11:00:00+08:00',
      'hour',
      3600,
    ],
    [
      '2026-11-23T07:00:00+08:00',
      '2026-11-23T10:00:00+08:00',
      '2026-11-23T07:00:00+08:00',
      '2026-11-23T11:00:00+08:00',
      'hour',
      3600,
    ],
    [
      '2026-11-22T18:30:00+08:00',
      '2026-11-23T17:30:00+08:00',
      '2026-11-22T18:00:00+08:00',
      '2026-11-23T18:00:00+08:00',
      'hour',
      3600,
    ],
    [
      '2026-11-22T18:30:00+08:00',
      '2026-11-23T18:00:00+08:00',
      '2026-11-22T00:00:00+08:00',
      '2026-11-24T00:00:00+08:00',
      'day',
      86400,
    ],
    [
      '2026-11-22T23:15:00+08:00',
      '2026-11-22T23:59:00+08:00',
      '2026-11-22T23:00:00+08:00',
      '2026-11-23T00:00:00+08:00',
      'hour',
      3600,
    ],
  ] as const)(
    'expands precise selection %s / %s',
    (from, to, expectedFrom, expectedTo, granularity, stepSeconds) => {
      const actual = resolveIndividualUsageRange(queryRange(from, to));
      expectInterval(actual, expectedFrom, expectedTo);
      expect(actual.startTime).toBe(Date.parse(expectedFrom));
      expect(actual.endTime).toBe(Date.parse(expectedTo));
      expect(actual.granularity).toBe(granularity);
      expect(actual.stepSeconds).toBe(stepSeconds);
    },
  );

  it('uses the explicit calendar marker instead of inferring origin from midnight', () => {
    const range = queryRange('2026-11-22T00:00:00Z', '2026-11-23T00:00:00Z', 'UTC');
    const calendar = resolveIndividualUsageRange(range, true);
    expect(calendar).toMatchObject({ from: range.from, to: range.to, timezone: 'UTC' });
    expect(calendar.granularity).toBe('day');
    const precise = resolveIndividualUsageRange(range, false);
    expect(precise).toMatchObject({
      from: range.from,
      to: '2026-11-24T00:00:00Z',
      timezone: 'UTC',
    });
    expect(precise.granularity).toBe('day');
  });

  it('preserves a multi-day right-open calendar selection', () => {
    const range = queryRange('2026-11-21T00:00:00+08:00', '2026-11-24T00:00:00+08:00');
    const actual = resolveIndividualUsageRange(range, true);
    expectInterval(actual, range.from, range.to);
    expect(actual.granularity).toBe('day');
    expect(actual.stepSeconds).toBe(86400);
  });

  it('accepts fourteen UTC calendar days without expanding their right-open end', () => {
    const range = queryRange('2026-11-10T00:00:00Z', '2026-11-24T00:00:00Z', 'UTC');
    expectInterval(resolveIndividualUsageRange(range, true), range.from, range.to);
    expect(() => resolveIndividualUsageRange(range, false)).toThrow();
  });

  it.each([
    ['2026-03-08T00:00:00-05:00', '2026-03-09T00:00:00-04:00', 'day', 86400],
    ['2026-11-01T00:00:00-04:00', '2026-11-02T00:00:00-05:00', 'day', 86400],
  ] as const)(
    'keeps day granularity for calendar range %s across the clock change',
    (from, to, granularity, stepSeconds) => {
      vi.stubEnv('TZ', 'America/New_York');
      const actual = resolveIndividualUsageRange(queryRange(from, to, 'America/New_York'), true);
      expectInterval(actual, from, to);
      expect(actual.granularity).toBe(granularity);
      expect(actual.stepSeconds).toBe(stepSeconds);
    },
  );

  it('rejects an excessive expanded range before any source is read', async () => {
    const { service, callEnvelopeApi, callCsDataApi, read } = createService();
    const range = queryRange('2026-11-10T00:00:00+08:00', '2026-11-24T00:00:00+08:00');
    await expect(service.getSummary({ range, calendarRange: false })).rejects.toThrow();
    expect(callEnvelopeApi).not.toHaveBeenCalled();
    expect(callCsDataApi).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('personal history across a repeated half hour', () => {
  const from = '2026-04-05T01:05:00+11:00';
  const to = '2026-04-05T01:45:00+10:30';
  const start = '2026-04-05T01:00:00+11:00';
  const split = '2026-04-05T01:30:00+10:30';
  const end = '2026-04-05T02:00:00+10:30';

  beforeEach(() => {
    vi.stubEnv('TZ', 'Australia/Lord_Howe');
    vi.setSystemTime(new Date('2026-04-05T12:00:00+10:30'));
  });

  it('groups three half-hour readings into one hour and a final half hour', async () => {
    const range = resolveUsageRange({ from, to }, 'summary', new Date());
    const points = [
      { timestamp: Date.parse('2026-04-05T01:30:00+11:00'), value: 1 },
      { timestamp: Date.parse(split), value: 2 },
      { timestamp: Date.parse(end), value: 3 },
    ];
    const { service, callEnvelopeApi } = createService({
      history: { originData: [{ ...HISTORY[0], step: 1800, points }] },
    });

    const result = await service.getSummary({ range });
    expectInterval(result.pay_as_you_go.period, from, to);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: HISTORY_API,
        data: expect.objectContaining({
          startTime: Date.parse(start),
          endTime: Date.parse(end),
          step: 1800,
        }),
      }),
    );
    const personal = result.token_plan_usage;
    expectInterval(personal.period, start, end);
    expect(personal).toMatchObject({
      granularity: 'hour',
      stepSeconds: 3600,
      data_status: 'complete',
    });
    expect(personal.rows).toHaveLength(2);
    expectInterval(personal.rows[0]!.period, start, split);
    expectInterval(personal.rows[1]!.period, split, end);
    for (const row of personal.rows) {
      expect(requireMetric(row.usage, 'total_tokens', 'tokens').value).toBe(3);
    }
  });

  it('keeps PAYG when a single reading spans two rows and cannot be split', async () => {
    const range = resolveUsageRange({ from, to }, 'summary', new Date());
    const points = [{ timestamp: Date.parse(end), value: 7 }];
    const { service } = createService({
      history: { originData: [{ ...HISTORY[0], step: 3600, points }] },
    });

    const result = await service.getSummary({ range });
    expect(result.pay_as_you_go.data_status).toBe('complete');
    expect(result.token_plan_usage).toMatchObject({ data_status: 'unavailable', rows: [] });
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'partial' });
  });
});

describe('consumption summary independent sources', () => {
  it('queries PAYG at the requested range and personal history at its separate expanded range', async () => {
    const { service, callEnvelopeApi, callCsDataApi } = createService({
      payg: {
        callCount: 45,
        usages: [
          { key: 'total_tokens', unit: 'tokens', value: '600' },
          { key: 'count', unit: 'requests', value: 9 },
        ],
      },
      history: { originData: HISTORY },
      subscription: ACTIVE_SUBSCRIPTION,
    });
    const range = queryRange();
    const result = await service.getSummary({ range });
    expectInterval(result.period, range.from, range.to);
    expectInterval(result.pay_as_you_go.period, range.from, range.to);
    expectInterval(
      result.token_plan_usage.period,
      '2026-11-23T07:00:00+08:00',
      '2026-11-23T11:00:00+08:00',
    );
    expect(result.pay_as_you_go.scope).toEqual({
      kind: 'workspace',
      region: 'ap-southeast-1',
      id: 'ws-default',
      source: 'default',
    });
    expect(result.token_plan_usage.scope).toEqual({
      kind: 'individual',
      region: 'ap-southeast-1',
      id: 'fixture-personal',
    });
    expect(result.pay_as_you_go.as_of).toBeNull();
    expect(result.token_plan_usage.as_of).toBeNull();
    expect(result.pay_as_you_go).toHaveProperty('request_count', 45);
    expect(result.token_plan_usage).not.toHaveProperty('request_count');
    expect(String(requireMetric(result.pay_as_you_go.usage, 'tokens', 'tokens').value)).toBe('600');
    expect(requireMetric(result.pay_as_you_go.usage, 'apiCalls', 'requests').value).toBe(9);
    expect(result.pay_as_you_go.raw_usage).toEqual([
      { metric: 'total_tokens', unit: 'tokens', value: '600' },
      { metric: 'count', unit: 'requests', value: 9 },
    ]);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: PAYG_API,
        switchAgent: USAGE_WORKSPACE_TENANT,
        data: expect.objectContaining({
          startTime: Date.parse(range.from),
          endTime: Date.parse(range.to),
        }),
      }),
    );
    const historyIndex = callEnvelopeApi.mock.calls.findIndex(
      ([input]) => input.api === HISTORY_API,
    );
    const historyRequest = callEnvelopeApi.mock.calls[historyIndex]?.[0];
    expect(historyRequest?.responseMode).toBe('telemetry');
    expect(historyRequest?.data).toEqual({
      productMode: 'TokenPlanPersonal',
      startTime: Date.parse('2026-11-23T07:00:00+08:00'),
      endTime: Date.parse('2026-11-23T11:00:00+08:00'),
      step: 3600,
      metricFilters: [{ aggMethod: 'sum', metricName: 'model_usage' }],
    });
    expect(historyRequest).not.toHaveProperty('switchAgent');
    expect(historyRequest?.cornerstoneParam ?? {}).not.toHaveProperty('switchAgent');
    expect(callCsDataApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: SUBSCRIPTION_API,
        data: { commodityCode: 'sfm_tokenplansolo_public_intl' },
        parse: expect.any(Function),
      }),
    );
    expect(callCsDataApi).toHaveBeenCalledTimes(1);
    expect(callCsDataApi.mock.invocationCallOrder[0]).toBeLessThan(
      callEnvelopeApi.mock.invocationCallOrder[historyIndex],
    );
    for (const [input] of callEnvelopeApi.mock.calls)
      expect([USAGE_WORKSPACE_LIST_API, CONFIG_API, PAYG_API, HISTORY_API]).toContain(input.api);
    expect(result).not.toHaveProperty('usage');
    expect(result).not.toHaveProperty('balance');
    expect(result).not.toHaveProperty('team');
    expect(result).not.toHaveProperty('credits');
  });

  it('fills the hourly grid and retains additional metrics and their original units', async () => {
    const additional = [
      { metric: 'image_tokens', unit: 'tokens', value: 3 },
      { metric: 'characters', unit: '字符数', value: 22 },
      { metric: 'duration', unit: '秒', value: '0.1234567890123456789' },
      { metric: 'output_image_count', unit: '个数', value: 2 },
      { metric: 'video_count', unit: '个数', value: 0 },
    ];
    const { service } = createService({
      history: {
        originData: [
          ...HISTORY,
          ...additional.map(({ metric, unit, value }) => ({
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: metric, unit },
            points: [{ timestamp: T08, value }],
            step: 3600,
          })),
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    const rows = result.token_plan_usage.rows;
    expect(rows).toHaveLength(4);
    expectInterval(rows[0]!.period, '2026-11-23T07:00:00+08:00', '2026-11-23T08:00:00+08:00');
    expectInterval(rows[1]!.period, '2026-11-23T08:00:00+08:00', '2026-11-23T09:00:00+08:00');
    expectInterval(rows[2]!.period, '2026-11-23T09:00:00+08:00', '2026-11-23T10:00:00+08:00');
    expectInterval(rows[3]!.period, '2026-11-23T10:00:00+08:00', '2026-11-23T11:00:00+08:00');
    const first = rows[0]!;
    expect(first.usage).toHaveLength(10);
    expect(first.usage.slice(5)).toEqual(
      additional.map(({ metric, unit, value }) => ({ metric, unit, value })),
    );
    expect(String(requireMetric(first.usage, 'total_tokens', 'tokens').value)).toBe('130');
    expect(String(requireMetric(first.usage, 'input_tokens', 'tokens').value)).toBe('110');
    expect(String(requireMetric(first.usage, 'uncached_input_tokens', 'tokens').value)).toBe('90');
    expect(String(requireMetric(first.usage, 'cached_tokens', 'tokens').value)).toBe('20');
    expect(String(requireMetric(first.usage, 'output_tokens', 'tokens').value)).toBe('30');
    expectZeroBucket(rows[1]!);
    expectZeroBucket(rows[3]!);
    expect(String(requireMetric(rows[2]!.usage, 'uncached_input_tokens', 'tokens').value)).toBe(
      '10',
    );
    expect(result.token_plan_usage.data_status).toBe('complete');
    expect(result.token_plan_usage.collection_status).toBe('complete');
    expect(result.token_plan_usage.warnings).toEqual([]);
  });

  it('uses returned step only to locate a value on the fixed request grid', async () => {
    const { service } = createService({
      history: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [{ timestamp: T09, value: '7' }],
            step: 7200,
          },
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    expectInterval(
      result.token_plan_usage.rows[0]!.period,
      '2026-11-23T07:00:00+08:00',
      '2026-11-23T08:00:00+08:00',
    );
    expect(
      String(requireMetric(result.token_plan_usage.rows[0]!.usage, 'total_tokens', 'tokens').value),
    ).toBe('7');
    expectZeroBucket(result.token_plan_usage.rows[1]!);
  });

  it.each([{ invalid: true }, { ...NO_SUBSCRIPTION, data: null }])(
    'keeps nonempty history when subscription evidence is inconclusive %j',
    async (subscription) => {
      const { service, callEnvelopeApi } = createService({
        subscription,
        history: { originData: HISTORY },
      });
      const result = await service.getSummary({ range: queryRange() });
      expect(result.token_plan_usage.scope.id).toBeNull();
      expect(result.token_plan_usage.data_status).toBe('complete');
      expect(result.token_plan_usage.collection_status).toBe('complete');
      expect(result.token_plan_usage.warnings).toEqual([]);
      expect(
        String(
          requireMetric(result.token_plan_usage.rows[0]!.usage, 'total_tokens', 'tokens').value,
        ),
      ).toBe('130');
      expect(callEnvelopeApi).toHaveBeenCalledWith(expect.objectContaining({ api: HISTORY_API }));
    },
  );

  it('does not let failed auxiliary subscription evidence spoil a successful history', async () => {
    const { service } = createService({
      subscriptionError: new Error('subscription unavailable'),
      history: { originData: HISTORY },
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(result.token_plan_usage.scope.id).toBeNull();
    expect(result.token_plan_usage.data_status).toBe('complete');
    expect(result.token_plan_usage.warnings).toEqual([]);
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('keeps an empty history empty while generating its complete zero grid', async () => {
    const { service } = createService({
      subscriptionError: new Error('subscription unavailable'),
      history: { originData: [] },
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(result.token_plan_usage.rows).toHaveLength(4);
    for (const row of result.token_plan_usage.rows) expectZeroBucket(row);
    expect(result.token_plan_usage.scope.id).toBeNull();
    expect(result.token_plan_usage.data_status).toBe('empty');
    expect(result.token_plan_usage.collection_status).toBe('complete');
    expect(result.token_plan_usage.warnings).toEqual([]);
  });

  it('keeps full daily right-open ranges without adding an extra day', async () => {
    const points = [{ timestamp: Date.parse('2026-11-23T00:00:00+08:00'), value: 7 }];
    const { service, callEnvelopeApi } = createService({
      history: { originData: [{ ...HISTORY[0], step: 86400, points }] },
    });
    const range = queryRange('2026-11-21T00:00:00+08:00', '2026-11-24T00:00:00+08:00');
    const result = await service.getSummary({ range, calendarRange: true });
    expectInterval(result.token_plan_usage.period, range.from, range.to);
    expect(result.token_plan_usage.granularity).toBe('day');
    expect(result.token_plan_usage.rows).toHaveLength(3);
    const middle = result.token_plan_usage.rows[1]!;
    expectInterval(middle.period, '2026-11-22T00:00:00+08:00', '2026-11-23T00:00:00+08:00');
    expect(requireMetric(middle.usage, 'total_tokens', 'tokens').value).toBe(7);
    expectZeroBucket(result.token_plan_usage.rows[2]!);
    expectInterval(
      result.token_plan_usage.rows[2]!.period,
      '2026-11-23T00:00:00+08:00',
      '2026-11-24T00:00:00+08:00',
    );
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: HISTORY_API,
        data: expect.objectContaining({ step: 86400, endTime: Date.parse(range.to) }),
      }),
    );
  });
});

describe('personal historical metric precision and units', () => {
  it('clips uncached input to zero when cached input exceeds total input', async () => {
    const { service } = createService({
      history: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: 5 }],
            step: 3600,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'cached_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: 8 }],
            step: 3600,
          },
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(
      String(
        requireMetric(result.token_plan_usage.rows[0]!.usage, 'uncached_input_tokens', 'tokens')
          .value,
      ),
    ).toBe('0');
    expect(result.token_plan_usage.warnings).toEqual([]);
  });

  it.each([
    ['9007199254740993', '9007199254740995', '18014398509481988'],
    ['0.1234567890123456789012345', '0.0000000000000000000000006', '0.1234567890123456789012351'],
  ])('adds same-unit input series exactly: %s plus %s', async (first, second, expected) => {
    const { service } = createService({
      history: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: first }],
            step: 3600,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: second }],
            step: 3600,
          },
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    const row = result.token_plan_usage.rows[0]!;
    expect(String(requireMetric(row.usage, 'input_tokens', 'tokens').value)).toBe(expected);
    expect(String(requireMetric(row.usage, 'uncached_input_tokens', 'tokens').value)).toBe(
      expected,
    );
  });

  it('fills ordinary null values without warning or a precision-loss state', async () => {
    const { service } = createService({
      history: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: null }],
            step: 3600,
          },
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    expectZeroBucket(result.token_plan_usage.rows[0]!);
    expect(result.token_plan_usage.data_status).toBe('complete');
    expect(result.token_plan_usage.collection_status).toBe('complete');
    expect(result.token_plan_usage.warnings).toEqual([]);
  });

  it('propagates lost input precision into uncached input and the source status', async () => {
    const { service } = createService({
      history: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: 9007199254740992 }],
            step: 3600,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'cached_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: 5 }],
            step: 3600,
          },
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    const row = result.token_plan_usage.rows[0]!;
    expect(requireMetric(row.usage, 'input_tokens', 'tokens')).toMatchObject({
      value: null,
      value_status: 'precision_lost',
    });
    expect(requireMetric(row.usage, 'uncached_input_tokens', 'tokens')).toMatchObject({
      value: null,
      value_status: 'precision_lost',
    });
    expect(result.token_plan_usage.data_status).toBe('partial');
    expect(result.token_plan_usage.collection_status).toBe('complete');
    expect(result.token_plan_usage.warnings.length).toBeGreaterThan(0);
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'complete' });
  });

  it.each([
    ['9007199254740995', '9007199254740993', '2'],
    ['0.1234567890123456789012351', '0.0000000000000000000000006', '0.1234567890123456789012345'],
  ])('subtracts nonzero cached input exactly: %s minus %s', async (input, cached, expected) => {
    const { service } = createService({
      history: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: input }],
            step: 3600,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'cached_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: cached }],
            step: 3600,
          },
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    const row = result.token_plan_usage.rows[0]!;
    expect(String(requireMetric(row.usage, 'input_tokens', 'tokens').value)).toBe(input);
    expect(String(requireMetric(row.usage, 'cached_tokens', 'tokens').value)).toBe(cached);
    expect(String(requireMetric(row.usage, 'uncached_input_tokens', 'tokens').value)).toBe(
      expected,
    );
    expect(result.token_plan_usage.data_status).toBe('complete');
    expect(result.token_plan_usage.warnings).toEqual([]);
  });

  it('propagates lost cached precision into uncached input without discarding exact input', async () => {
    const { service } = createService({
      history: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: '9007199254740995' }],
            step: 3600,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'cached_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: 9007199254740992 }],
            step: 3600,
          },
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    const row = result.token_plan_usage.rows[0]!;
    expect(String(requireMetric(row.usage, 'input_tokens', 'tokens').value)).toBe(
      '9007199254740995',
    );
    expect(requireMetric(row.usage, 'cached_tokens', 'tokens')).toMatchObject({
      value: null,
      value_status: 'precision_lost',
    });
    expect(requireMetric(row.usage, 'uncached_input_tokens', 'tokens')).toMatchObject({
      value: null,
      value_status: 'precision_lost',
    });
    expect(result.token_plan_usage.data_status).toBe('partial');
    expect(result.token_plan_usage.collection_status).toBe('complete');
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'complete' });
  });

  it('does not subtract cached input across different measurement units', async () => {
    const { service } = createService({
      history: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T08, value: 10 }],
            step: 3600,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'cached_tokens', unit: 'characters' },
            points: [{ timestamp: T08, value: 3 }],
            step: 3600,
          },
        ],
      },
    });
    const result = await service.getSummary({ range: queryRange() });
    const row = result.token_plan_usage.rows[0]!;
    expect(String(requireMetric(row.usage, 'uncached_input_tokens', 'tokens').value)).toBe('10');
    expect(String(requireMetric(row.usage, 'uncached_input_tokens', 'characters').value)).toBe('0');
    expect(String(requireMetric(row.usage, 'cached_tokens', 'characters').value)).toBe('3');
  });
});

describe('summary source failures and downloaded history', () => {
  it('keeps statistics at the deadline even if the optional mapping ignores cancellation', async () => {
    const aborted = vi.fn();
    const { service } = createService({
      onPendingConfigAbort: aborted,
      payg: {
        callCount: 17,
        usages: [
          { key: 'total_tokens', unit: 'tokens', value: '600' },
          { key: 'custom_tokens', unit: 'tokens', value: '7' },
        ],
      },
    });
    const pending = service.getSummary({ range: queryRange() });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(aborted).toHaveBeenCalledOnce();
    const result = await pending;
    expect(result.meta.collection_status).toBe('complete');
    expect(result.pay_as_you_go).toMatchObject({
      request_count: 17,
      data_status: 'complete',
      usage: [{ metric: 'tokens', value: '600' }],
      raw_usage: [
        { metric: 'total_tokens', value: '600' },
        { metric: 'custom_tokens', value: '7' },
      ],
    });
  });

  it('cancels the mapping on statistics failure without interrupting personal history', async () => {
    const aborted = vi.fn();
    const { service, read } = createService({
      onPendingConfigAbort: aborted,
      paygError: new Error('Statistics unavailable'),
      history: { dataDownloadUrl: DOWNLOAD_URL },
    });
    read.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve('[]'), 1000)),
    );
    const pending = service.getSummary({ range: queryRange() });
    await vi.advanceTimersByTimeAsync(0);
    expect(aborted).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toMatchObject({
      pay_as_you_go: { data_status: 'unavailable' },
      token_plan_usage: { collection_status: 'complete' },
      meta: { collection_status: 'partial' },
    });
  });

  it('keeps normal history when PAYG precision is lost and marks data partial only', async () => {
    const { service } = createService({
      payg: { usages: [{ key: 'total_tokens', unit: 'tokens', value: 9007199254740992 }] },
      history: { originData: HISTORY },
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(requireMetric(result.pay_as_you_go.usage, 'tokens', 'tokens').value).toBeNull();
    expect(result.pay_as_you_go.data_status).toBe('partial');
    expect(result.pay_as_you_go.collection_status).toBe('complete');
    expect(result.token_plan_usage.data_status).toBe('complete');
    expect(result.token_plan_usage.collection_status).toBe('complete');
    expect(
      String(requireMetric(result.token_plan_usage.rows[0]!.usage, 'total_tokens', 'tokens').value),
    ).toBe('130');
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'complete' });
    expect(result.meta.warnings.length).toBeGreaterThan(0);
  });

  it('reports no subscription and skips personal history when the account has no plan', async () => {
    const { service, callEnvelopeApi } = createService({
      payg: { callCount: 0, usages: [] },
      history: { originData: HISTORY },
      subscription: NO_SUBSCRIPTION,
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(result.pay_as_you_go).toHaveProperty('request_count', 0);
    expect(result.pay_as_you_go.usage).toEqual([]);
    expect(result.pay_as_you_go.raw_usage).toEqual([]);
    expect(result.pay_as_you_go.data_status).toBe('empty');
    expect(result.pay_as_you_go.collection_status).toBe('complete');
    expect(callEnvelopeApi).not.toHaveBeenCalledWith(expect.objectContaining({ api: HISTORY_API }));
    expect(result.token_plan_usage.rows).toEqual([]);
    expect(result.token_plan_usage.data_status).toBe('not_subscribed');
    expect(result.token_plan_usage.collection_status).toBe('complete');
    expect(result.meta).toMatchObject({
      data_status: 'empty',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('keeps personal history and a safe workspace hint when the directory request fails', async () => {
    const { service, callEnvelopeApi } = createService({
      workspaceError: new Error('Network request failed: ECONNRESET'),
      history: { originData: HISTORY },
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(callEnvelopeApi).not.toHaveBeenCalledWith(expect.objectContaining({ api: PAYG_API }));
    expect(result.pay_as_you_go.data_status).toBe('unavailable');
    expect(result.token_plan_usage.data_status).toBe('complete');
    const first = result.token_plan_usage.rows[0]!;
    expect(String(requireMetric(first.usage, 'total_tokens', 'tokens').value)).toBe('130');
    expect(result.meta).toMatchObject({
      data_status: 'partial',
      collection_status: 'partial',
      warnings: [
        'PAYG: Could not load the workspace list. Check your connection and sign-in, then retry.',
      ],
    });
  });

  it('preserves successful history when PAYG fails', async () => {
    const { service } = createService({
      paygError: new Error('PAYG unavailable'),
      history: { originData: HISTORY },
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(result.pay_as_you_go).not.toHaveProperty('request_count');
    expect(result.pay_as_you_go.data_status).toBe('unavailable');
    expect(result.pay_as_you_go.collection_status).toBe('unavailable');
    expect(
      String(requireMetric(result.token_plan_usage.rows[0]!.usage, 'total_tokens', 'tokens').value),
    ).toBe('130');
    expect(result.token_plan_usage.data_status).toBe('complete');
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'partial' });
  });

  it('preserves successful PAYG when personal history fails', async () => {
    const { service } = createService({ historyError: new Error('history unavailable') });
    const result = await service.getSummary({ range: queryRange() });
    expect(String(requireMetric(result.pay_as_you_go.usage, 'tokens', 'tokens').value)).toBe('600');
    expect(result.pay_as_you_go.data_status).toBe('complete');
    expect(result.token_plan_usage.data_status).toBe('unavailable');
    expect(result.token_plan_usage.collection_status).toBe('unavailable');
    expect(result.token_plan_usage.rows).toEqual([]);
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'partial' });
  });

  it('throws an original main-source error when both main sources fail', async () => {
    const paygError = new Error('PAYG unavailable');
    const historyError = new Error('history unavailable');
    const { service } = createService({
      paygError,
      historyError,
      subscriptionError: new Error('auxiliary unavailable'),
    });
    let caught: unknown;
    try {
      await service.getSummary({ range: queryRange() });
    } catch (error: unknown) {
      caught = error;
    }
    expect([paygError, historyError]).toContain(caught);
  });

  it.each([
    { originData: HISTORY },
    { data: { originData: HISTORY } },
    { data: { data: { originData: HISTORY } } },
  ])('normalizes supported history business wrapping', async (history) => {
    const { service } = createService({ history });
    const result = await service.getSummary({ range: queryRange() });
    expect(
      String(requireMetric(result.token_plan_usage.rows[0]!.usage, 'total_tokens', 'tokens').value),
    ).toBe('130');
    expect(result.token_plan_usage.data_status).toBe('complete');
  });

  it('prefers downloaded history over inline history', async () => {
    const { service, read } = createService({
      history: { data: { originData: HISTORY, dataDownloadUrl: DOWNLOAD_URL } },
      downloadBody: JSON.stringify([
        {
          metricName: 'model_usage',
          aggMethod: 'sum',
          labels: { usage_type: 'total_tokens', unit: 'tokens' },
          points: [{ timestamp: T08, value: '7' }],
          step: 3600,
        },
      ]),
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(
      String(requireMetric(result.token_plan_usage.rows[0]!.usage, 'total_tokens', 'tokens').value),
    ).toBe('7');
    expect(read.mock.calls[0]?.[0]).toBe(DOWNLOAD_URL);
  });

  it.each(['not-json', '{}'])(
    'keeps PAYG while classifying invalid downloaded history %j as unavailable',
    async (downloadBody) => {
      const { service } = createService({
        history: { dataDownloadUrl: DOWNLOAD_URL },
        downloadBody,
      });
      const result = await service.getSummary({ range: queryRange() });
      expect(result.token_plan_usage.data_status).toBe('unavailable');
      expect(result.token_plan_usage.rows).toEqual([]);
      expect(String(requireMetric(result.pay_as_you_go.usage, 'tokens', 'tokens').value)).toBe(
        '600',
      );
      expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'partial' });
    },
  );

  it('keeps PAYG while classifying a failed download as unavailable', async () => {
    const { service } = createService({
      history: { dataDownloadUrl: DOWNLOAD_URL },
      downloadError: new Error('download unavailable'),
    });
    const result = await service.getSummary({ range: queryRange() });
    expect(result.token_plan_usage.data_status).toBe('unavailable');
    expect(result.token_plan_usage.warnings.length).toBeGreaterThan(0);
    expect(result.pay_as_you_go.data_status).toBe('complete');
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'partial' });
  });

  it.each(['payg', 'history', 'subscription', 'download'] as const)(
    'propagates cancellation from %s instead of returning partial success',
    async (source) => {
      const error = new Error('operation canceled');
      error.name = 'AbortError';
      const fixtures: ExternalFixtures = {};
      if (source === 'payg') fixtures.paygError = error;
      if (source === 'history') fixtures.historyError = error;
      if (source === 'subscription') fixtures.subscriptionError = error;
      if (source === 'download') {
        fixtures.history = { dataDownloadUrl: DOWNLOAD_URL };
        fixtures.downloadError = error;
      }
      const { service } = createService(fixtures);
      const controller = new AbortController();
      await expect(
        service.getSummary({ range: queryRange(), signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    },
  );

  it('rejects an already canceled summary before external reads', async () => {
    const { service, callEnvelopeApi, callCsDataApi, read } = createService();
    const controller = new AbortController();
    controller.abort();
    await expect(
      service.getSummary({ range: queryRange(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(callEnvelopeApi).not.toHaveBeenCalled();
    expect(callCsDataApi).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});
