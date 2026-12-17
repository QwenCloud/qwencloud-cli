import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageTelemetryService } from '../../src/services/usage/telemetry.js';
import { resolveUsageRange } from '../../src/utils/usage-query.js';
import {
  USAGE_WORKSPACE_LIST_API,
  USAGE_WORKSPACE_TENANT,
  usageWorkspaceList,
} from '../fixtures/usage-workspace.js';

const CONFIG_API = 'zeldaEasy.bailian-telemetry.platform-model.getModelUsageConfig';
const SERIES_API = 'zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss';
const DOWNLOAD_URL = 'https://mock-api.test.qwencloud.com/usage-data.json';
const NOW = new Date('2026-11-23T18:30:00+08:00');
const T05 = Date.parse('2026-11-23T12:05:00+08:00');
const T10 = Date.parse('2026-11-23T12:10:00+08:00');
const T15 = Date.parse('2026-11-23T12:15:00+08:00');

type TelemetryClient = ConstructorParameters<typeof UsageTelemetryService>[0];
type EnvelopeInput = Parameters<TelemetryClient['callEnvelopeApi']>[0];
type DownloadReader = NonNullable<ConstructorParameters<typeof UsageTelemetryService>[1]>;
type Breakdown = Awaited<ReturnType<UsageTelemetryService['getPaygBreakdown']>>;
type Metric = Breakdown['total']['usage'][number];

interface ExternalFixtures {
  config?: unknown;
  monitor?: unknown;
  configError?: Error;
  monitorError?: Error;
  downloadBody?: string;
  downloadError?: Error;
}

beforeEach(() => {
  vi.stubEnv('TZ', 'Asia/Shanghai');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function createService(fixtures: ExternalFixtures = {}) {
  const callEnvelopeApi = vi.fn<(opts: EnvelopeInput) => Promise<unknown>>();
  callEnvelopeApi.mockImplementation(async (input) => {
    switch (input.api) {
      case USAGE_WORKSPACE_LIST_API:
        return usageWorkspaceList;
      case CONFIG_API:
        if (fixtures.configError) throw fixtures.configError;
        return fixtures.config ?? { usageUnitMapping: {} };
      case SERIES_API:
        if (fixtures.monitorError) throw fixtures.monitorError;
        return fixtures.monitor ?? { originData: [] };
      default:
        throw new Error(`Unexpected read: ${input.api}`);
    }
  });
  const read = vi.fn<DownloadReader['read']>();
  read.mockImplementation(async () => {
    if (fixtures.downloadError) throw fixtures.downloadError;
    return fixtures.downloadBody ?? '[]';
  });
  return {
    service: new UsageTelemetryService(
      { callEnvelopeApi: callEnvelopeApi as TelemetryClient['callEnvelopeApi'] },
      { read },
    ),
    callEnvelopeApi,
    read,
  };
}

function fixedRange() {
  return resolveUsageRange(
    { from: '2026-11-23T12:00:00+08:00', to: '2026-11-23T12:20:00+08:00' },
    'breakdown',
    NOW,
  );
}

function requireMetric(metrics: Metric[], metric: string, unit: string | null): Metric {
  const found = metrics.find((entry) => entry.metric === metric && entry.unit === unit);
  expect(found).toBeDefined();
  if (!found) throw new Error(`Missing measurement: ${metric}/${unit}`);
  return found;
}

function expectRowTime(
  row: Breakdown['rows'][number],
  from: string,
  to: string,
  display: string,
): void {
  expect(Date.parse(row.period.from)).toBe(Date.parse(from));
  expect(Date.parse(row.period.to)).toBe(Date.parse(to));
  expect(Date.parse(row.displayTime)).toBe(Date.parse(display));
}

const SPARSE_SERIES = [
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'total_tokens', unit: 'tokens' },
    points: [
      { timestamp: T15, value: '3' },
      { timestamp: T05, value: '2' },
    ],
    step: 300,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'sum',
    labels: { usage_type: 'characters', unit: 'characters' },
    points: [{ timestamp: T15, value: '4' }],
    step: 300,
  },
  {
    metricName: 'model_usage',
    aggMethod: 'cumsum',
    labels: { usage_type: 'total_tokens', unit: 'tokens' },
    points: [{ timestamp: T10, value: '1000' }],
    step: 300,
  },
];

describe('PAYG series query contracts', () => {
  it.each([
    ['2026-11-10T01:00:00Z', 'minute', 60],
    ['2026-11-10T01:00:01Z', 'minute', 60],
    ['2026-11-10T05:59:59Z', 'minute', 60],
    ['2026-11-10T06:00:00Z', 'hour', 3600],
    ['2026-11-11T00:00:00Z', 'hour', 3600],
    ['2026-11-11T00:00:01Z', 'day', 86400],
    ['2026-11-17T00:00:00Z', 'day', 86400],
    ['2026-11-17T00:00:01Z', 'day', 86400],
  ] as const)('uses the default granularity through %s', async (to, granularity, stepSeconds) => {
    const { service, callEnvelopeApi } = createService();
    const range = resolveUsageRange({ from: '2026-11-10T00:00:00Z', to }, 'breakdown', NOW);
    const result = await service.getPaygBreakdown({ range, model: 'qwen-plus' });
    expect(result.granularity).toBe(granularity);
    expect(result.stepSeconds).toBe(stepSeconds);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: SERIES_API,
        data: expect.objectContaining({ step: stepSeconds }),
      }),
    );
  });

  it.each([
    ['2026-11-10T01:00:01Z', 'hour', 3600],
    ['2026-11-10T06:00:00Z', 'minute', 60],
    ['2026-11-11T00:00:00Z', 'minute', 60],
    ['2026-11-11T00:00:01Z', 'hour', 3600],
    ['2026-11-17T00:00:00Z', 'hour', 3600],
  ] as const)('allows explicit %s / %s', async (to, granularity, stepSeconds) => {
    const { service, callEnvelopeApi } = createService();
    const range = resolveUsageRange({ from: '2026-11-10T00:00:00Z', to }, 'breakdown', NOW);
    const result = await service.getPaygBreakdown({ range, model: 'qwen-plus', granularity });
    expect(result.granularity).toBe(granularity);
    expect(result.stepSeconds).toBe(stepSeconds);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: SERIES_API,
        data: expect.objectContaining({ step: stepSeconds }),
      }),
    );
  });

  it.each([
    ['2026-11-10T01:00:00Z', 'hour'],
    ['2026-11-10T05:59:59Z', 'day'],
    ['2026-11-10T06:00:00Z', 'day'],
    ['2026-11-11T00:00:00Z', 'day'],
    ['2026-11-11T00:00:01Z', 'minute'],
    ['2026-11-17T00:00:01Z', 'hour'],
  ] as const)('rejects unavailable %s / %s before reads', async (to, granularity) => {
    const { service, callEnvelopeApi, read } = createService();
    const range = resolveUsageRange({ from: '2026-11-10T00:00:00Z', to }, 'breakdown', NOW);
    await expect(
      service.getPaygBreakdown({ range, model: 'qwen-plus', granularity }),
    ).rejects.toThrow();
    expect(callEnvelopeApi).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ['2026-03-06T00:00:00-05:00', '2026-03-13T00:00:00-04:00', '2026-03-15T12:00:00-04:00', true],
    ['2026-10-30T00:00:00-04:00', '2026-11-06T00:00:00-05:00', '2026-11-08T12:00:00-05:00', false],
  ] as const)(
    'uses actual hours across a clock change at %s',
    async (from, to, now, allowsHour) => {
      vi.stubEnv('TZ', 'America/New_York');
      const { service, callEnvelopeApi } = createService();
      const range = resolveUsageRange({ from, to }, 'breakdown', new Date(now));
      if (allowsHour) {
        const result = await service.getPaygBreakdown({
          range,
          model: 'qwen-plus',
          granularity: 'hour',
        });
        expect(result.stepSeconds).toBe(3600);
      } else {
        await expect(
          service.getPaygBreakdown({ range, model: 'qwen-plus', granularity: 'hour' }),
        ).rejects.toThrow();
        expect(callEnvelopeApi).not.toHaveBeenCalled();
      }
    },
  );

  it('passes one exact model, millisecond instants and the measurement filter', async () => {
    const { service, callEnvelopeApi, read } = createService();
    const range = fixedRange();
    const result = await service.getPaygBreakdown({ range, model: 'qwen-plus' });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: SERIES_API,
        responseMode: 'telemetry',
        data: expect.objectContaining({
          startTime: Date.parse('2026-11-23T12:00:00+08:00'),
          endTime: Date.parse('2026-11-23T12:20:00+08:00'),
          models: ['qwen-plus'],
          step: 60,
          metricFilters: [
            {
              metricName: 'model_usage',
              aggMethod: 'sum',
              handlers: ['ModelUsageGroupByUsageUnit'],
            },
          ],
        }),
      }),
    );
    expect(result.model_id).toBe('qwen-plus');
    expect(result.scope).toEqual({ type: 'workspace', id: 'ws-default', source: 'default' });
    expect(result.period).toMatchObject({
      from: range.from,
      to: range.to,
      timezone: range.timezone,
    });
    expect(result.meta.as_of).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects an empty required model before external reads', async () => {
    const { service, callEnvelopeApi, read } = createService();
    await expect(service.getPaygBreakdown({ range: fixedRange(), model: '' })).rejects.toThrow();
    expect(callEnvelopeApi).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('returns an unknown exact model as a successful empty collection without directory reads', async () => {
    const { service, callEnvelopeApi, read } = createService();
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'unknown-model' });
    expect(result.model_id).toBe('unknown-model');
    expect(result.rows).toEqual([]);
    expect(result.total.usage).toEqual([]);
    expect(result.total.raw_usage).toEqual([]);
    expect(result.meta).toMatchObject({
      data_status: 'empty',
      collection_status: 'complete',
      warnings: [],
    });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: SERIES_API,
        data: expect.objectContaining({ models: ['unknown-model'] }),
      }),
    );
    for (const [request] of callEnvelopeApi.mock.calls) {
      if (request.api === USAGE_WORKSPACE_LIST_API) continue;
      expect([CONFIG_API, SERIES_API]).toContain(request.api);
      expect(request.responseMode).toBe('telemetry');
      expect(request.switchAgent).toBe(USAGE_WORKSPACE_TENANT);
    }
    expect(read).not.toHaveBeenCalled();
  });
});

describe('PAYG original bucket intervals and sparse series', () => {
  it('fills missing components at existing times and excludes cumulative-only timestamps', async () => {
    const { service } = createService({ monitor: { originData: SPARSE_SERIES } });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    expect(result.rows).toHaveLength(2);
    const first = result.rows[0];
    const second = result.rows[1];
    if (!first || !second) throw new Error('Missing expected buckets');
    expectRowTime(
      first,
      '2026-11-23T12:00:00+08:00',
      '2026-11-23T12:05:00+08:00',
      '2026-11-23T12:04:00+08:00',
    );
    expectRowTime(
      second,
      '2026-11-23T12:10:00+08:00',
      '2026-11-23T12:15:00+08:00',
      '2026-11-23T12:14:00+08:00',
    );
    expect(String(requireMetric(first.usage, 'tokens', 'tokens').value)).toBe('2');
    expect(String(requireMetric(first.usage, 'characters', 'characters').value)).toBe('0');
    expect(String(requireMetric(first.raw_usage, 'characters', 'characters').value)).toBe('0');
    expect(first.raw_usage).toContainEqual({ metric: 'total_tokens', unit: 'tokens', value: '2' });
    expect(second.raw_usage).toContainEqual({ metric: 'total_tokens', unit: 'tokens', value: '3' });
    expect(String(requireMetric(result.total.usage, 'tokens', 'tokens').value)).toBe('5');
    expect(String(requireMetric(result.total.usage, 'characters', 'characters').value)).toBe('4');
    expect(String(requireMetric(result.total.raw_usage, 'total_tokens', 'tokens').value)).toBe('5');
    expect(String(requireMetric(result.total.raw_usage, 'characters', 'characters').value)).toBe(
      '4',
    );
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('uses the returned step for the actual bucket interval', async () => {
    const { service, callEnvelopeApi } = createService({
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [{ timestamp: T15, value: 1 }],
            step: 600,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({
      range: fixedRange(),
      model: 'qwen-plus',
      granularity: 'minute',
    });
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0];
    if (!row) throw new Error('Missing expected bucket');
    expectRowTime(
      row,
      '2026-11-23T12:05:00+08:00',
      '2026-11-23T12:15:00+08:00',
      '2026-11-23T12:14:00+08:00',
    );
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({ api: SERIES_API, data: expect.objectContaining({ step: 60 }) }),
    );
  });

  it('retains milliseconds in actual bucket boundaries and the minute display time', async () => {
    const { service } = createService({
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [{ timestamp: Date.parse('2026-11-23T12:05:00.123+08:00'), value: 1 }],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    const row = result.rows[0];
    if (!row) throw new Error('Missing expected bucket');
    expectRowTime(
      row,
      '2026-11-23T04:00:00.123Z',
      '2026-11-23T04:05:00.123Z',
      '2026-11-23T04:04:00.123Z',
    );
    expect(row).toMatchObject({
      period: { from: '2026-11-23T04:00:00.123Z', to: '2026-11-23T04:05:00.123Z' },
      displayTime: '2026-11-23T04:04:00.123Z',
    });
  });

  it.each([
    [
      'hour',
      '2026-11-23T12:00:00+08:00',
      '2026-11-23T18:00:00+08:00',
      '2026-11-23T18:00:00+08:00',
      '2026-11-23T17:00:00+08:00',
      3600,
    ],
    [
      'day',
      '2026-11-20T00:00:00+08:00',
      '2026-11-22T00:00:00+08:00',
      '2026-11-21T00:00:00+08:00',
      '2026-11-20T00:00:00+08:00',
      86400,
    ],
  ] as const)(
    'adjusts %s labels by their interval',
    async (granularity, from, to, timestamp, bucketFrom, step) => {
      const { service } = createService({
        monitor: {
          originData: [
            {
              metricName: 'model_usage',
              aggMethod: 'sum',
              labels: { usage_type: 'total_tokens', unit: 'tokens' },
              points: [{ timestamp: Date.parse(timestamp), value: 1 }],
              step,
            },
          ],
        },
      });
      const range = resolveUsageRange({ from, to }, 'breakdown', NOW);
      const result = await service.getPaygBreakdown({ range, model: 'qwen-plus', granularity });
      const row = result.rows[0];
      if (!row) throw new Error('Missing expected bucket');
      expectRowTime(row, bucketFrom, timestamp, bucketFrom);
    },
  );

  it('returns only cumulative series as an empty collection', async () => {
    const { service } = createService({
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'cumsum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [{ timestamp: T05, value: 999 }],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    expect(result.rows).toEqual([]);
    expect(result.total.usage).toEqual([]);
    expect(result.total.raw_usage).toEqual([]);
    expect(result.meta).toMatchObject({
      data_status: 'empty',
      collection_status: 'complete',
      warnings: [],
    });
  });
});

describe('PAYG series units and exact accumulation', () => {
  it('keeps provided units and unknown units separate within the same category', async () => {
    const { service } = createService({
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [{ timestamp: T05, value: '2' }],
            step: 300,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', usage_unit: 'kilotokens' },
            points: [{ timestamp: T05, value: '3' }],
            step: 300,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens' },
            points: [{ timestamp: T05, value: '4' }],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    const row = result.rows[0];
    if (!row) throw new Error('Missing expected bucket');
    expect(row.usage).toHaveLength(3);
    expect(String(requireMetric(row.usage, 'tokens', 'tokens').value)).toBe('2');
    expect(String(requireMetric(row.usage, 'tokens', 'kilotokens').value)).toBe('3');
    expect(String(requireMetric(row.usage, 'tokens', null).value)).toBe('4');
    expect(result.total.raw_usage).toHaveLength(3);
    expect(String(requireMetric(result.total.raw_usage, 'total_tokens', 'tokens').value)).toBe('2');
    expect(String(requireMetric(result.total.raw_usage, 'total_tokens', 'kilotokens').value)).toBe(
      '3',
    );
    expect(String(requireMetric(result.total.raw_usage, 'total_tokens', null).value)).toBe('4');
  });

  it('retains original token components without adding them to total tokens again', async () => {
    const { service } = createService({
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'input_tokens', unit: 'tokens' },
            points: [{ timestamp: T05, value: '100' }],
            step: 300,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'output_tokens', unit: 'tokens' },
            points: [{ timestamp: T05, value: '50' }],
            step: 300,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [{ timestamp: T05, value: '150' }],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    const row = result.rows[0];
    if (!row) throw new Error('Missing expected bucket');
    expect(row.raw_usage).toEqual(
      expect.arrayContaining([
        { metric: 'input_tokens', unit: 'tokens', value: '100' },
        { metric: 'output_tokens', unit: 'tokens', value: '50' },
        { metric: 'total_tokens', unit: 'tokens', value: '150' },
      ]),
    );
    expect(String(requireMetric(row.usage, 'tokens', 'tokens').value)).toBe('150');
    expect(String(requireMetric(result.total.usage, 'tokens', 'tokens').value)).toBe('150');
    expect(String(requireMetric(result.total.raw_usage, 'input_tokens', 'tokens').value)).toBe(
      '100',
    );
    expect(String(requireMetric(result.total.raw_usage, 'output_tokens', 'tokens').value)).toBe(
      '50',
    );
  });

  it.each([
    [
      'total_tokens',
      'tokens',
      'tokens',
      '9007199254740993',
      '9007199254740995',
      '18014398509481988',
    ],
    [
      'duration',
      'seconds',
      'seconds',
      '0.1234567890123456789012345',
      '0.0000000000000000000000006',
      '0.1234567890123456789012351',
    ],
  ])(
    'accumulates exact %s values across source points',
    async (metric, unit, category, first, second, total) => {
      const { service } = createService({
        monitor: {
          originData: [
            {
              metricName: 'model_usage',
              aggMethod: 'sum',
              labels: { usage_type: metric, unit },
              points: [
                { timestamp: T05, value: first },
                { timestamp: T10, value: second },
              ],
              step: 300,
            },
          ],
        },
      });
      const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0]?.raw_usage).toContainEqual({ metric, unit, value: first });
      expect(result.rows[1]?.raw_usage).toContainEqual({ metric, unit, value: second });
      expect(String(requireMetric(result.total.usage, category, unit).value)).toBe(total);
      expect(String(requireMetric(result.total.raw_usage, metric, unit).value)).toBe(total);
    },
  );

  it('preserves explicit null and fills only its category while summing ordinary null as zero', async () => {
    const { service } = createService({
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [
              { timestamp: T05, value: null },
              { timestamp: T10, value: '3' },
            ],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    const row = result.rows[0];
    if (!row) throw new Error('Missing expected bucket');
    expect(row.raw_usage).toContainEqual({ metric: 'total_tokens', unit: 'tokens', value: null });
    expect(String(requireMetric(row.usage, 'tokens', 'tokens').value)).toBe('0');
    expect(String(requireMetric(result.total.raw_usage, 'total_tokens', 'tokens').value)).toBe('3');
    expect(String(requireMetric(result.total.usage, 'tokens', 'tokens').value)).toBe('3');
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('propagates an unsafe numeric value to unknown totals rather than adding it as zero', async () => {
    const { service } = createService({
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [
              { timestamp: T05, value: 9007199254740992 },
              { timestamp: T10, value: 3 },
            ],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    const row = result.rows[0];
    if (!row) throw new Error('Missing expected bucket');
    expect(requireMetric(row.raw_usage, 'total_tokens', 'tokens').value).toBeNull();
    expect(requireMetric(row.usage, 'tokens', 'tokens').value).toBeNull();
    expect(requireMetric(result.total.raw_usage, 'total_tokens', 'tokens').value).toBeNull();
    expect(requireMetric(result.total.usage, 'tokens', 'tokens').value).toBeNull();
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'complete' });
    expect(result.total.meta).toMatchObject({
      data_status: 'partial',
      collection_status: 'complete',
    });
  });

  it('uses dynamic category mapping and translates times to API calls', async () => {
    const { service } = createService({
      config: { usageUnitMapping: { times: ['custom_calls'] } },
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'custom_calls', unit: 'requests' },
            points: [{ timestamp: T05, value: '2' }],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    expect(String(requireMetric(result.total.usage, 'apiCalls', 'requests').value)).toBe('2');
    expect(String(requireMetric(result.total.raw_usage, 'custom_calls', 'requests').value)).toBe(
      '2',
    );
  });

  it('keeps unrecognized keys as original measurements without classifying them by unit', async () => {
    const { service } = createService({
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [{ timestamp: T05, value: 2 }],
            step: 300,
          },
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'unmapped_measurement', unit: 'tokens' },
            points: [{ timestamp: T05, value: 99 }],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    expect(result.total.usage).toHaveLength(1);
    expect(String(requireMetric(result.total.usage, 'tokens', 'tokens').value)).toBe('2');
    expect(
      String(requireMetric(result.total.raw_usage, 'unmapped_measurement', 'tokens').value),
    ).toBe('99');
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('uses the static category mapping when the optional configuration source fails', async () => {
    const { service } = createService({
      configError: new Error('configuration unavailable'),
      monitor: {
        originData: [
          {
            metricName: 'model_usage',
            aggMethod: 'sum',
            labels: { usage_type: 'total_tokens', unit: 'tokens' },
            points: [{ timestamp: T05, value: '2' }],
            step: 300,
          },
        ],
      },
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    expect(String(requireMetric(result.total.usage, 'tokens', 'tokens').value)).toBe('2');
    expect(result.meta.collection_status).toBe('complete');
  });
});

describe('PAYG downloaded series and failure boundaries', () => {
  it('normalizes downloaded and inline copies of the same series consistently', async () => {
    const inline = createService({ monitor: { originData: SPARSE_SERIES } });
    const downloaded = createService({
      monitor: { dataDownloadUrl: DOWNLOAD_URL },
      downloadBody: JSON.stringify(SPARSE_SERIES),
    });
    const range = fixedRange();
    const inlineResult = await inline.service.getPaygBreakdown({ range, model: 'qwen-plus' });
    const downloadedResult = await downloaded.service.getPaygBreakdown({
      range,
      model: 'qwen-plus',
    });
    expect(downloadedResult.rows).toEqual(inlineResult.rows);
    expect(downloadedResult.total.usage).toEqual(inlineResult.total.usage);
    expect(downloadedResult.total.raw_usage).toEqual(inlineResult.total.raw_usage);
    expect(downloadedResult.period).toEqual(inlineResult.period);
    expect(downloadedResult.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
    expect(inline.read).not.toHaveBeenCalled();
    expect(downloaded.read).toHaveBeenCalledTimes(1);
    expect(downloaded.read.mock.calls[0]?.[0]).toBe(DOWNLOAD_URL);
    expect(downloaded.read.mock.calls[0]?.[1]).toBeUndefined();
  });

  it('prefers the download URL over a different inline series and forwards the signal', async () => {
    const controller = new AbortController();
    const { service, callEnvelopeApi, read } = createService({
      monitor: { originData: SPARSE_SERIES, dataDownloadUrl: DOWNLOAD_URL },
      downloadBody: JSON.stringify([
        {
          metricName: 'model_usage',
          aggMethod: 'sum',
          labels: { usage_type: 'total_tokens', unit: 'tokens' },
          points: [{ timestamp: T05, value: '7' }],
          step: 300,
        },
      ]),
    });
    const result = await service.getPaygBreakdown({
      range: fixedRange(),
      model: 'qwen-plus',
      signal: controller.signal,
    });
    expect(String(requireMetric(result.total.usage, 'tokens', 'tokens').value)).toBe('7');
    expect(read).toHaveBeenCalledWith(DOWNLOAD_URL, controller.signal);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({ api: SERIES_API, signal: controller.signal }),
    );
  });

  it.each(['not-json', '{}', '', 'null', '[1]', '[null]'])(
    'rejects invalid downloaded content %j without inline fallback',
    async (downloadBody) => {
      const { service } = createService({
        monitor: { originData: SPARSE_SERIES, dataDownloadUrl: DOWNLOAD_URL },
        downloadBody,
      });
      await expect(
        service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' }),
      ).rejects.toThrow();
    },
  );

  it('returns a downloaded empty array as a successful empty collection', async () => {
    const { service } = createService({
      monitor: { dataDownloadUrl: DOWNLOAD_URL },
      downloadBody: '[]',
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    expect(result.rows).toEqual([]);
    expect(result.total.raw_usage).toEqual([]);
    expect(result.total.usage).toEqual([]);
    expect(result.meta).toMatchObject({
      data_status: 'empty',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('preserves exact integer strings from the downloaded JSON array', async () => {
    const { service } = createService({
      monitor: { dataDownloadUrl: DOWNLOAD_URL },
      downloadBody: JSON.stringify([
        {
          metricName: 'model_usage',
          aggMethod: 'sum',
          labels: { usage_type: 'total_tokens', unit: 'tokens' },
          points: [
            { timestamp: T05, value: '9007199254740993' },
            { timestamp: T10, value: '9007199254740995' },
          ],
          step: 300,
        },
      ]),
    });
    const result = await service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' });
    expect(result.rows[0]?.raw_usage).toContainEqual({
      metric: 'total_tokens',
      unit: 'tokens',
      value: '9007199254740993',
    });
    expect(String(requireMetric(result.total.raw_usage, 'total_tokens', 'tokens').value)).toBe(
      '18014398509481988',
    );
    expect(String(requireMetric(result.total.usage, 'tokens', 'tokens').value)).toBe(
      '18014398509481988',
    );
  });

  it('propagates a failed statistics source without starting a download', async () => {
    const { service, read } = createService({ monitorError: new Error('statistics unavailable') });
    await expect(
      service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' }),
    ).rejects.toThrow('statistics unavailable');
    expect(read).not.toHaveBeenCalled();
  });

  it('propagates a failed download without falling back to inline data', async () => {
    const { service } = createService({
      monitor: { originData: SPARSE_SERIES, dataDownloadUrl: DOWNLOAD_URL },
      downloadError: new Error('download unavailable'),
    });
    await expect(
      service.getPaygBreakdown({ range: fixedRange(), model: 'qwen-plus' }),
    ).rejects.toThrow('download unavailable');
  });

  it('propagates cancellation from the statistics source', async () => {
    const controller = new AbortController();
    const error = new Error('statistics canceled');
    error.name = 'AbortError';
    const { service, callEnvelopeApi, read } = createService({ monitorError: error });
    await expect(
      service.getPaygBreakdown({
        range: fixedRange(),
        model: 'qwen-plus',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({ api: SERIES_API, signal: controller.signal }),
    );
    expect(read).not.toHaveBeenCalled();
  });

  it('propagates cancellation from the download reader', async () => {
    const controller = new AbortController();
    const error = new Error('download canceled');
    error.name = 'AbortError';
    const { service, read } = createService({
      monitor: { dataDownloadUrl: DOWNLOAD_URL },
      downloadError: error,
    });
    await expect(
      service.getPaygBreakdown({
        range: fixedRange(),
        model: 'qwen-plus',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).toHaveBeenCalledWith(DOWNLOAD_URL, controller.signal);
  });

  it('rejects an already canceled operation before external reads', async () => {
    const controller = new AbortController();
    controller.abort();
    const { service, callEnvelopeApi, read } = createService();
    await expect(
      service.getPaygBreakdown({
        range: fixedRange(),
        model: 'qwen-plus',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(callEnvelopeApi).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});
