import { afterEach, describe, expect, it, vi } from 'vitest';
import { UsageTelemetryService } from '../../src/services/usage/telemetry.js';
import { resolveUsageWorkspace } from '../../src/services/usage/workspace.js';
import { HttpResponseError, RequestTimeoutError } from '../../src/api/base-client.js';
import { GatewayBusinessError } from '../../src/api/request-adapter.js';
import { resolveUsageRange } from '../../src/utils/usage-query.js';
import {
  USAGE_WORKSPACE_LIST_API,
  USAGE_WORKSPACE_TENANT,
  usageWorkspaceList,
} from '../fixtures/usage-workspace.js';

const CONFIG_API = 'zeldaEasy.bailian-telemetry.platform-model.getModelUsageConfig';
const TOTAL_API = 'zeldaEasy.bailian-telemetry.platform-model.getModelStatistic';
const LIST_API = 'zeldaEasy.bailian-telemetry.platform-model.listModelStatisticData';
const NOW = new Date('2026-11-23T18:30:00+08:00');

type TelemetryClient = ConstructorParameters<typeof UsageTelemetryService>[0];
type CallEnvelopeApiOptions = Parameters<TelemetryClient['callEnvelopeApi']>[0];
type ConsumptionResult = Awaited<ReturnType<UsageTelemetryService['getPaygTotal']>>;

interface ExternalFixtures {
  config?: unknown;
  total?: unknown;
  list?: unknown;
  configError?: Error;
  totalError?: Error;
  listError?: Error;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

function createService(fixtures: ExternalFixtures = {}) {
  const callEnvelopeApi = vi.fn<(input: CallEnvelopeApiOptions) => Promise<unknown>>();
  callEnvelopeApi.mockImplementation(async (input) => {
    switch (input.api) {
      case USAGE_WORKSPACE_LIST_API:
        return usageWorkspaceList;
      case CONFIG_API:
        if (fixtures.configError) throw fixtures.configError;
        return fixtures.config ?? { usageUnitMapping: {} };
      case TOTAL_API:
        if (fixtures.totalError) throw fixtures.totalError;
        return fixtures.total ?? { usages: [] };
      case LIST_API:
        if (fixtures.listError) throw fixtures.listError;
        return fixtures.list ?? { list: [], totalCount: 0 };
      default:
        throw new Error(`Unexpected read: ${input.api}`);
    }
  });
  return {
    service: new UsageTelemetryService({
      callEnvelopeApi: callEnvelopeApi as TelemetryClient['callEnvelopeApi'],
    }),
    callEnvelopeApi,
  };
}

function fixedRange() {
  vi.stubEnv('TZ', 'Asia/Shanghai');
  return resolveUsageRange(
    { from: '2026-11-23T12:00:00+08:00', to: '2026-11-23T18:00:00+08:00' },
    'payg',
    NOW,
  );
}

function requireMetric(
  result: Pick<ConsumptionResult, 'usage'>,
  metric: string,
  unit: string | null,
) {
  const value = result.usage.find((entry) => entry.metric === metric && entry.unit === unit);
  expect(value).toBeDefined();
  if (!value) throw new Error(`Missing metric: ${metric}/${unit}`);
  return value;
}

function requestsFor(
  callEnvelopeApi: ReturnType<typeof createService>['callEnvelopeApi'],
  api: string,
) {
  return callEnvelopeApi.mock.calls
    .filter(([request]) => request.api === api)
    .map(([request]) => request);
}

describe('Usage workspace lookup failures', () => {
  it.each([
    [
      'authentication',
      new GatewayBusinessError('BailianGateway.Login.NotLogined', 'Login required'),
    ],
    ['timeout', new RequestTimeoutError(30_000, 'https://api.test.qwencloud.com')],
    ['network', new Error('Network request failed: ECONNRESET')],
    ['rate limit', new HttpResponseError(429, 'HTTP 429: Too Many Requests')],
    ['server failure', new HttpResponseError(503, 'HTTP 503: Service Unavailable')],
    ['business permission', new GatewayBusinessError('403', 'Workspace access denied')],
  ])('preserves the original %s error for the command error handler', async (_label, error) => {
    const callEnvelopeApi = vi.fn(async () => {
      throw error;
    });

    await expect(resolveUsageWorkspace({ callEnvelopeApi })).rejects.toBe(error);
    expect(callEnvelopeApi).toHaveBeenCalledTimes(1);
  });

  it('preserves cancellation during the workspace lookup', async () => {
    const controller = new AbortController();
    const error = new DOMException('Canceled', 'AbortError');
    const callEnvelopeApi = vi.fn(async () => {
      controller.abort(error);
      throw error;
    });

    await expect(
      resolveUsageWorkspace({ callEnvelopeApi }, undefined, controller.signal),
    ).rejects.toBe(error);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal }),
    );
  });

  it.each([
    {
      issue: 'an empty second page before the declared total',
      first: {
        data: [usageWorkspaceList.data.find((item) => item.workspaceId === 'ws-default')!],
        totalCount: 2,
      },
      pages: 2,
    },
    { issue: 'a non-array data field', first: { data: {} }, pages: 1 },
  ])('reports a workspace list failure for $issue', async ({ first, pages }) => {
    const callEnvelopeApi = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ data: [], totalCount: 2 });
    await expect(resolveUsageWorkspace({ callEnvelopeApi })).rejects.toMatchObject({
      code: 'WORKSPACE_LIST_FAILED',
      exitCode: 1,
      message: 'Could not load the workspace list. Check your connection and sign-in, then retry.',
    });
    expect(callEnvelopeApi).toHaveBeenCalledTimes(pages);
    expect(callEnvelopeApi).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ pageNo: pages }) }),
    );
  });

  it('reports an unavailable default workspace when the accessible directory is empty', async () => {
    await expect(
      resolveUsageWorkspace({ callEnvelopeApi: async <T>() => ({ data: [] }) as T }),
    ).rejects.toMatchObject({ code: 'DEFAULT_WORKSPACE_UNAVAILABLE', exitCode: 1 });
  });

  it.each(['ws-missing', 'ws-other-region'])(
    'reports an unavailable explicit workspace for %s',
    async (workspaceId) => {
      await expect(
        resolveUsageWorkspace(
          { callEnvelopeApi: async <T>() => usageWorkspaceList as T },
          workspaceId,
        ),
      ).rejects.toMatchObject({ code: 'WORKSPACE_UNAVAILABLE', exitCode: 1 });
    },
  );

  it('keeps a workspace access denial distinct from an authentication failure', async () => {
    const { service } = createService({
      totalError: new HttpResponseError(403, 'HTTP 403: Forbidden'),
    });

    await expect(service.getPaygTotal(fixedRange())).rejects.toMatchObject({
      code: 'WORKSPACE_UNAVAILABLE',
      exitCode: 1,
    });
  });
});

describe('PAYG original measurements and categories', () => {
  it('keeps original token metrics and counts only total tokens in the token category', async () => {
    const { service } = createService({
      total: {
        usages: [
          { key: 'input_tokens', unit: 'tokens', value: '100' },
          { key: 'output_tokens', unit: 'tokens', value: '50' },
          { key: 'total_tokens', unit: 'tokens', value: '150' },
        ],
      },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'tokens', 'tokens').value)).toBe('150');
    expect(result.raw_usage).toEqual([
      { metric: 'input_tokens', unit: 'tokens', value: '100' },
      { metric: 'output_tokens', unit: 'tokens', value: '50' },
      { metric: 'total_tokens', unit: 'tokens', value: '150' },
    ]);
  });

  it('classifies by metric key rather than by its unit', async () => {
    const { service } = createService({
      total: {
        usages: [
          { key: 'total_tokens', unit: 'seconds', value: 7 },
          { key: 'unmapped_measurement', unit: 'tokens', value: 99 },
        ],
      },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(result.usage).toHaveLength(1);
    expect(String(requireMetric(result, 'tokens', 'seconds').value)).toBe('7');
    expect(result.raw_usage).toEqual([
      { metric: 'total_tokens', unit: 'seconds', value: 7 },
      { metric: 'unmapped_measurement', unit: 'tokens', value: 99 },
    ]);
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('uses dynamic metric keys and maps the times category to API calls', async () => {
    const { service } = createService({
      config: {
        usageUnitMapping: {
          tokens: ['custom_tokens'],
          times: ['custom_calls'],
          seconds: ['custom_duration'],
        },
      },
      total: {
        usages: [
          { key: 'custom_tokens', unit: 'tokens', value: '8' },
          { key: 'custom_calls', unit: 'requests', value: 2 },
          { key: 'custom_duration', unit: 'seconds', value: '0.5' },
        ],
      },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'tokens', 'tokens').value)).toBe('8');
    expect(String(requireMetric(result, 'apiCalls', 'requests').value)).toBe('2');
    expect(String(requireMetric(result, 'seconds', 'seconds').value)).toBe('0.5');
    expect(result.usage).toHaveLength(3);
  });

  it('keeps different units in separate entries within one category', async () => {
    const { service } = createService({
      config: { usageUnitMapping: { tokens: ['total_tokens', 'custom_tokens'] } },
      total: {
        usages: [
          { key: 'total_tokens', unit: 'tokens', value: 3 },
          { key: 'custom_tokens', unit: 'kilotokens', value: 2 },
        ],
      },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'tokens', 'tokens').value)).toBe('3');
    expect(String(requireMetric(result, 'tokens', 'kilotokens').value)).toBe('2');
    expect(result.usage).toHaveLength(2);
  });

  it('retains distinct image, audio and video count units', async () => {
    const { service } = createService({
      total: {
        usages: [
          { key: 'image_count', unit: 'images', value: 2 },
          { key: 'audio_count', unit: 'audio files', value: 3 },
          { key: 'video_count', unit: 'videos', value: 4 },
        ],
      },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'count', 'images').value)).toBe('2');
    expect(String(requireMetric(result, 'count', 'audio files').value)).toBe('3');
    expect(String(requireMetric(result, 'count', 'videos').value)).toBe('4');
    expect(result.usage).toHaveLength(3);
  });

  it('aggregates decimal measurements without binary rounding residue', async () => {
    const { service } = createService({
      total: {
        usages: [
          { key: 'duration', unit: 'seconds', value: '0.1' },
          { key: 'seconds', unit: 'seconds', value: '0.2' },
        ],
      },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'seconds', 'seconds').value)).toBe('0.3');
    expect(result.raw_usage).toEqual([
      { metric: 'duration', unit: 'seconds', value: '0.1' },
      { metric: 'seconds', unit: 'seconds', value: '0.2' },
    ]);
  });

  it('preserves an exact integer string above the safe integer limit', async () => {
    const { service } = createService({
      total: { usages: [{ key: 'total_tokens', unit: 'tokens', value: '9007199254740993' }] },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'tokens', 'tokens').value)).toBe('9007199254740993');
    expect(result.raw_usage).toEqual([
      { metric: 'total_tokens', unit: 'tokens', value: '9007199254740993' },
    ]);
  });

  it('adds same-unit large integer strings without losing digits', async () => {
    const { service } = createService({
      config: { usageUnitMapping: { tokens: ['total_tokens', 'custom_tokens'] } },
      total: {
        usages: [
          { key: 'total_tokens', unit: 'tokens', value: '9007199254740993' },
          { key: 'custom_tokens', unit: 'tokens', value: '9007199254740995' },
        ],
      },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'tokens', 'tokens').value)).toBe('18014398509481988');
    expect(result.usage).toHaveLength(1);
    expect(result.raw_usage).toEqual([
      { metric: 'total_tokens', unit: 'tokens', value: '9007199254740993' },
      { metric: 'custom_tokens', unit: 'tokens', value: '9007199254740995' },
    ]);
  });

  it('adds decimal strings with more than twelve fractional digits exactly', async () => {
    const { service } = createService({
      total: {
        usages: [
          { key: 'duration', unit: 'seconds', value: '0.1234567890123456789012345' },
          { key: 'seconds', unit: 'seconds', value: '0.0000000000000000000000006' },
        ],
      },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'seconds', 'seconds').value)).toBe(
      '0.1234567890123456789012351',
    );
    expect(result.raw_usage).toEqual([
      { metric: 'duration', unit: 'seconds', value: '0.1234567890123456789012345' },
      { metric: 'seconds', unit: 'seconds', value: '0.0000000000000000000000006' },
    ]);
  });

  it('marks an unsafe numeric integer as unknown rather than reconstructing its digits', async () => {
    const { service } = createService({
      total: { usages: [{ key: 'total_tokens', unit: 'tokens', value: 9007199254740992 }] },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(requireMetric(result, 'tokens', 'tokens').value).toBeNull();
    expect(result.raw_usage).toEqual([
      expect.objectContaining({ metric: 'total_tokens', unit: 'tokens', value: null }),
    ]);
    expect(result.meta).toMatchObject({
      data_status: 'partial',
      collection_status: 'complete',
    });
    expect(Array.isArray(result.meta.warnings)).toBe(true);
    for (const warning of result.meta.warnings) {
      expect(typeof warning).toBe('string');
    }
  });

  it('fills an ordinary null with category zero while keeping its original value', async () => {
    const { service } = createService({
      total: { usages: [{ key: 'total_tokens', unit: 'tokens', value: null }] },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'tokens', 'tokens').value)).toBe('0');
    expect(result.raw_usage).toEqual([{ metric: 'total_tokens', unit: 'tokens', value: null }]);
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('does not create zero categories that are wholly absent', async () => {
    const { service } = createService({
      total: { usages: [{ key: 'characters', unit: 'characters', value: 3 }] },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(result.usage).toHaveLength(1);
    expect(String(requireMetric(result, 'characters', 'characters').value)).toBe('3');
  });

  it('retains a genuinely zero measurement and an unknown unit', async () => {
    const { service } = createService({
      total: { usages: [{ key: 'total_tokens', unit: null, value: 0 }] },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(result.usage).toHaveLength(1);
    expect(String(requireMetric(result, 'tokens', null).value)).toBe('0');
    expect(result.raw_usage).toEqual([{ metric: 'total_tokens', unit: null, value: 0 }]);
  });

  it('uses the static mapping when the optional configuration read fails', async () => {
    const { service, callEnvelopeApi } = createService({
      configError: new Error('configuration unavailable'),
      total: { callCount: null, usages: [{ key: 'count', unit: 'requests', value: 4 }] },
    });
    const result = await service.getPaygTotal(fixedRange());
    expect(String(requireMetric(result, 'apiCalls', 'requests').value)).toBe('4');
    expect(result).not.toHaveProperty('request_count');
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({ api: TOTAL_API, responseMode: 'telemetry' }),
    );
  });

  it('propagates a failed consumption read rather than replacing it with zero', async () => {
    const error = new Error('statistics unavailable');
    const { service } = createService({ totalError: error });
    await expect(service.getPaygTotal(fixedRange())).rejects.toThrow('statistics unavailable');
  });

  it.each([0, 45])(
    'keeps request count %i separate from an empty consumption collection',
    async (callCount) => {
      const { service } = createService({
        total: { callCount, usages: [] },
        list: { list: [{ model: 'qwen-plus', callCount, usages: [] }], totalCount: 1 },
      });
      const result = await service.getPaygUsage({ range: fixedRange() });
      expect(result.meta).toMatchObject({ as_of: null, data_status: 'complete' });
      expect(result.total).toMatchObject({
        request_count: callCount,
        usage: [],
        raw_usage: [],
        meta: { data_status: 'empty', collection_status: 'complete', warnings: [] },
      });
      expect(result.models).toEqual([
        { model_id: 'qwen-plus', request_count: callCount, usage: [] },
      ]);
      expect(result.total.period).toBeDefined();
      expect(result.total.scope).toBeDefined();
    },
  );

  it.each([null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 'invalid'])(
    'omits invalid request count %j without changing consumption',
    async (callCount) => {
      const usages = [{ key: 'count', unit: 'requests', value: 9 }];
      const { service } = createService({
        total: { callCount, usages },
        list: { list: [{ model: 'qwen-plus', callCount, usages }], totalCount: 1 },
      });
      const result = await service.getPaygUsage({ range: fixedRange() });
      expect(result.total).not.toHaveProperty('request_count');
      expect(String(requireMetric(result.total, 'apiCalls', 'requests').value)).toBe('9');
      expect(result.models).toEqual([
        { model_id: 'qwen-plus', usage: [{ metric: 'count', unit: 'requests', value: 9 }] },
      ]);
      expect(result.meta).toMatchObject({ data_status: 'complete', warnings: [] });
    },
  );

  it('reports a successful empty measurement collection without warnings', async () => {
    const { service } = createService({ total: { usages: [] } });
    const result = await service.getPaygTotal(fixedRange());
    expect(result).not.toHaveProperty('request_count');
    expect(result.usage).toEqual([]);
    expect(result.raw_usage).toEqual([]);
    expect(result.meta).toMatchObject({
      data_status: 'empty',
      collection_status: 'complete',
      warnings: [],
    });
  });
});

describe('PAYG model pages and independent totals', () => {
  it('deduplicates repeated exact models for both external sources', async () => {
    const { service, callEnvelopeApi } = createService();
    await service.getPaygUsage({
      range: fixedRange(),
      models: ['qwen-plus', 'qwen-turbo', 'qwen-plus'],
    });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: TOTAL_API,
        data: expect.objectContaining({ models: ['qwen-plus', 'qwen-turbo'] }),
      }),
    );
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: LIST_API,
        data: expect.objectContaining({ models: ['qwen-plus', 'qwen-turbo'] }),
      }),
    );
  });

  it('applies the same workspace, models and actual time range to the list and its full total', async () => {
    const { service, callEnvelopeApi } = createService({
      total: {
        callCount: 45,
        usages: [
          { key: 'total_tokens', unit: 'tokens', value: 12 },
          { key: 'count', unit: 'requests', value: 9 },
        ],
      },
      list: {
        list: [
          {
            model: 'qwen-plus',
            usages: [
              { key: 'total_tokens', unit: 'tokens', value: 3 },
              { key: 'count', unit: 'requests', value: 9 },
              { key: 'duration', unit: 'seconds', value: '0.123456789123456789' },
            ],
            callCount: 45,
            callSuccessCount: 1,
          },
        ],
        totalCount: 3,
      },
    });
    const range = fixedRange();
    const result = await service.getPaygUsage({
      range,
      workspaceId: 'ws-custom',
      models: ['qwen-plus', 'qwen-turbo'],
      page: 2,
      pageSize: 2,
    });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: TOTAL_API,
        responseMode: 'telemetry',
        switchAgent: 345,
        data: expect.objectContaining({
          models: ['qwen-plus', 'qwen-turbo'],
          startTime: Date.parse('2026-11-23T12:00:00+08:00'),
          endTime: Date.parse('2026-11-23T18:00:00+08:00'),
          usageMetricFilters: [{ aggMethod: 'sum' }],
        }),
      }),
    );
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: LIST_API,
        responseMode: 'telemetry',
        switchAgent: 345,
        data: expect.objectContaining({
          models: ['qwen-plus', 'qwen-turbo'],
          startTime: Date.parse('2026-11-23T12:00:00+08:00'),
          endTime: Date.parse('2026-11-23T18:00:00+08:00'),
          usageMetricFilters: [{ aggMethod: 'sum' }],
          skip: 2,
          maxResults: 2,
          sortField: 'callCount',
          sortOrder: 'DESC',
        }),
      }),
    );
    expect(result.models).toHaveLength(1);
    expect(result.total.scope).toEqual({ type: 'workspace', id: 'ws-custom', source: 'explicit' });
    expect(result.models).toMatchObject([
      {
        model_id: 'qwen-plus',
        request_count: 45,
        usage: [
          { metric: 'total_tokens', unit: 'tokens', value: 3 },
          { metric: 'count', unit: 'requests', value: 9 },
          { metric: 'duration', unit: 'seconds', value: '0.123456789123456789' },
        ],
      },
    ]);
    expect(String(requireMetric(result.total, 'tokens', 'tokens').value)).toBe('12');
    expect(result.total).toHaveProperty('request_count', 45);
    expect(result.total.usage.filter(({ metric }) => metric === 'apiCalls')).toEqual([
      { metric: 'apiCalls', unit: 'requests', value: 9 },
    ]);
    expect(result.total.raw_usage).toEqual([
      { metric: 'total_tokens', unit: 'tokens', value: 12 },
      { metric: 'count', unit: 'requests', value: 9 },
    ]);
    expect(result.totalCount).toBe(3);
    expect(result.page).toBe(2);
    expect(result.pageSize).toBe(2);
    expect(result.hasMore).toBe(false);
    expect(result.period).toMatchObject({
      from: range.from,
      to: range.to,
      timezone: range.timezone,
    });
  });

  it('passes the default first page and twenty-result limit to the API', async () => {
    const { service, callEnvelopeApi } = createService();
    const result = await service.getPaygUsage({ range: fixedRange() });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: LIST_API,
        data: expect.objectContaining({ skip: 0, maxResults: 20 }),
      }),
    );
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(20);
  });

  it('accepts fifty results without silently capping the API request', async () => {
    const { service, callEnvelopeApi } = createService();
    await service.getPaygUsage({ range: fixedRange(), pageSize: 50 });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: LIST_API,
        data: expect.objectContaining({ skip: 0, maxResults: 50 }),
      }),
    );
  });

  it.each([{ pageSize: 0 }, { pageSize: 51 }, { pageSize: 100 }, { page: 0 }, { page: 1.5 }])(
    'rejects an invalid page before external reads: %j',
    async (pagination) => {
      const { service, callEnvelopeApi } = createService();
      await expect(service.getPaygUsage({ range: fixedRange(), ...pagination })).rejects.toThrow();
      expect(callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it('uses successful-call ascending order when explicitly requested', async () => {
    const { service, callEnvelopeApi } = createService();
    await service.getPaygUsage({
      range: fixedRange(),
      sortField: 'callSuccessCount',
      sortOrder: 'asc',
    });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: LIST_API,
        data: expect.objectContaining({ sortField: 'callSuccessCount', sortOrder: 'ASC' }),
      }),
    );
  });

  it('omits both API sorting fields when no sorting is requested', async () => {
    const { service, callEnvelopeApi } = createService();
    await service.getPaygUsage({ range: fixedRange(), sortField: 'callCount', sortOrder: 'none' });
    const listRequest = callEnvelopeApi.mock.calls.find(
      ([request]) => request.api === LIST_API,
    )?.[0];
    expect(listRequest).toBeDefined();
    expect(listRequest?.data).not.toHaveProperty('sortField');
    expect(listRequest?.data).not.toHaveProperty('sortOrder');
  });

  it.each([
    [3, []],
    [4, []],
    [2, ['first-returned']],
  ])(
    'bounds page %s using the actual total when the API returns extra rows',
    async (page, models) => {
      const { service } = createService({
        total: { usages: [{ key: 'total_tokens', unit: 'tokens', value: 12 }] },
        list: { list: [{ model: 'first-returned' }, { model: 'extra' }], totalCount: 3 },
      });
      const result = await service.getPaygUsage({ range: fixedRange(), page, pageSize: 2 });
      expect(result.models.map(({ model_id }) => model_id)).toEqual(models);
      expect(result.totalCount).toBe(3);
      expect(result.page).toBe(page);
      expect(result.hasMore).toBe(false);
      expect(String(requireMetric(result.total, 'tokens', 'tokens').value)).toBe('12');
    },
  );

  it.each([true, false])(
    'keeps an already paged last-page row without slicing it again (count present: %s)',
    async (hasCount) => {
      const { service } = createService({
        total: { usages: [{ key: 'total_tokens', unit: 'tokens', value: 12 }] },
        list: {
          ...(hasCount ? { totalCount: 3 } : {}),
          list: [
            {
              model: 'last-page-model',
              usages: [{ key: 'total_tokens', unit: 'tokens', value: 4 }],
            },
          ],
        },
      });

      const result = await service.getPaygUsage({ range: fixedRange(), page: 3, pageSize: 1 });

      expect(result.models).toHaveLength(1);
      expect(result.models[0]).toMatchObject({ model_id: 'last-page-model' });
      expect(result.page).toBe(3);
      expect(result.pageSize).toBe(1);
      expect(String(requireMetric(result.total, 'tokens', 'tokens').value)).toBe('12');
      expect(result.hasMore).toBe(false);
      expect(result.totalCount).toBe(hasCount ? 3 : 1);
      expect(result.meta.collection_status).toBe(hasCount ? 'complete' : 'partial');
      expect(result.totalCountUnavailable).toBe(hasCount ? undefined : true);
    },
  );

  it('reads consecutive pages and sorting changes against one fixed full-total snapshot', async () => {
    const fixtures: ExternalFixtures = {
      total: { callCount: 45, usages: [{ key: 'total_tokens', unit: 'tokens', value: 15 }] },
      list: {
        list: [
          {
            model: 'model-a',
            usages: [{ key: 'total_tokens', unit: 'tokens', value: 5 }],
            callCount: 5,
            callSuccessCount: 5,
          },
          {
            model: 'model-b',
            usages: [{ key: 'total_tokens', unit: 'tokens', value: 4 }],
            callCount: 4,
            callSuccessCount: 4,
          },
        ],
        totalCount: 5,
      },
    };
    const { service, callEnvelopeApi } = createService(fixtures);
    const range = fixedRange();
    const first = await service.getPaygUsage({ range, page: 1, pageSize: 2 });
    expect(first.models).toHaveLength(2);
    expect(first.models).toMatchObject([
      { model_id: 'model-a', request_count: 5 },
      { model_id: 'model-b', request_count: 4 },
    ]);
    expect(first.total).toHaveProperty('request_count', 45);
    expect(first.hasMore).toBe(true);
    expect(String(requireMetric(first.total, 'tokens', 'tokens').value)).toBe('15');

    fixtures.total = {
      callCount: 99,
      usages: [{ key: 'total_tokens', unit: 'tokens', value: 999 }],
    };
    fixtures.list = {
      list: [
        {
          model: 'model-c',
          usages: [{ key: 'total_tokens', unit: 'tokens', value: 3 }],
          callCount: 3,
          callSuccessCount: 3,
        },
        {
          model: 'model-d',
          usages: [{ key: 'total_tokens', unit: 'tokens', value: 2 }],
          callCount: 2,
          callSuccessCount: 2,
        },
      ],
      totalCount: 5,
    };
    const second = await service.getPaygUsage({ range: { ...range }, page: 2, pageSize: 2 });
    expect(second.models).toHaveLength(2);
    expect(second.models).toMatchObject([
      { model_id: 'model-c', request_count: 3 },
      { model_id: 'model-d', request_count: 2 },
    ]);
    expect(second.total).toHaveProperty('request_count', 45);
    expect(second.hasMore).toBe(true);
    expect(String(requireMetric(second.total, 'tokens', 'tokens').value)).toBe('15');

    fixtures.list = {
      list: [
        {
          model: 'model-e',
          usages: [{ key: 'total_tokens', unit: 'tokens', value: 1 }],
          callCount: 1,
          callSuccessCount: 1,
        },
      ],
      totalCount: 5,
    };
    const third = await service.getPaygUsage({ range, page: 3, pageSize: 2 });
    expect(third.models).toHaveLength(1);
    expect(third.models).toMatchObject([{ model_id: 'model-e', request_count: 1 }]);
    expect(third.total).toHaveProperty('request_count', 45);
    expect(third.hasMore).toBe(false);
    expect(String(requireMetric(third.total, 'tokens', 'tokens').value)).toBe('15');

    fixtures.list = {
      list: [
        {
          model: 'model-a',
          usages: [{ key: 'total_tokens', unit: 'tokens', value: 5 }],
          callCount: 5,
          callSuccessCount: 5,
        },
      ],
      totalCount: 5,
    };
    const sorted = await service.getPaygUsage({
      range,
      page: 3,
      pageSize: 2,
      sortField: 'callSuccessCount',
      sortOrder: 'asc',
    });
    expect(sorted.models).toMatchObject([{ model_id: 'model-a', request_count: 5 }]);
    expect(sorted.total).toHaveProperty('request_count', 45);
    expect(sorted.hasMore).toBe(false);
    expect(String(requireMetric(sorted.total, 'tokens', 'tokens').value)).toBe('15');

    const totalRequests = requestsFor(callEnvelopeApi, TOTAL_API);
    expect(totalRequests).toHaveLength(1);
    expect(totalRequests[0]?.data).not.toHaveProperty('skip');
    expect(totalRequests[0]?.data).not.toHaveProperty('maxResults');
    expect(requestsFor(callEnvelopeApi, LIST_API)).toMatchObject([
      { data: { skip: 0, maxResults: 2, sortField: 'callCount', sortOrder: 'DESC' } },
      { data: { skip: 2, maxResults: 2, sortField: 'callCount', sortOrder: 'DESC' } },
      { data: { skip: 4, maxResults: 2, sortField: 'callCount', sortOrder: 'DESC' } },
      { data: { skip: 4, maxResults: 2, sortField: 'callSuccessCount', sortOrder: 'ASC' } },
    ]);
  });

  it('uses a different total snapshot when the model filter changes', async () => {
    const fixtures: ExternalFixtures = {
      total: { usages: [{ key: 'total_tokens', unit: 'tokens', value: 12 }] },
    };
    const { service, callEnvelopeApi } = createService(fixtures);
    const range = fixedRange();
    const first = await service.getPaygUsage({ range, models: ['qwen-plus'] });
    expect(String(requireMetric(first.total, 'tokens', 'tokens').value)).toBe('12');
    fixtures.total = { usages: [{ key: 'total_tokens', unit: 'tokens', value: 24 }] };
    const second = await service.getPaygUsage({ range, models: ['qwen-turbo'] });
    expect(String(requireMetric(second.total, 'tokens', 'tokens').value)).toBe('24');
    expect(requestsFor(callEnvelopeApi, TOTAL_API)).toMatchObject([
      { data: { models: ['qwen-plus'] } },
      { data: { models: ['qwen-turbo'] } },
    ]);
  });

  it('uses a different total snapshot when the interval changes by one millisecond', async () => {
    const fixtures: ExternalFixtures = {
      total: { usages: [{ key: 'total_tokens', unit: 'tokens', value: 12 }] },
    };
    const { service, callEnvelopeApi } = createService(fixtures);
    const first = await service.getPaygUsage({ range: fixedRange(), models: ['qwen-plus'] });
    expect(String(requireMetric(first.total, 'tokens', 'tokens').value)).toBe('12');
    fixtures.total = { usages: [{ key: 'total_tokens', unit: 'tokens', value: 11 }] };
    const changedRange = resolveUsageRange(
      { from: '2026-11-23T12:00:00.001+08:00', to: '2026-11-23T18:00:00+08:00' },
      'payg',
      NOW,
    );
    const second = await service.getPaygUsage({ range: changedRange, models: ['qwen-plus'] });
    expect(String(requireMetric(second.total, 'tokens', 'tokens').value)).toBe('11');
    expect(requestsFor(callEnvelopeApi, TOTAL_API)).toMatchObject([
      { data: { startTime: Date.parse('2026-11-23T12:00:00+08:00') } },
      { data: { startTime: Date.parse('2026-11-23T12:00:00.001+08:00') } },
    ]);
  });

  it('keeps a successful total when the list fails and reuses that snapshot after recovery', async () => {
    const fixtures: ExternalFixtures = {
      total: { usages: [{ key: 'total_tokens', unit: 'tokens', value: 12 }] },
      listError: new Error('model list unavailable'),
    };
    const { service, callEnvelopeApi } = createService(fixtures);
    const range = fixedRange();
    const failedList = await service.getPaygUsage({ range });
    expect(failedList.models).toEqual([]);
    expect(String(requireMetric(failedList.total, 'tokens', 'tokens').value)).toBe('12');
    expect(failedList.total.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
    });
    expect(failedList.meta).toMatchObject({ data_status: 'partial', collection_status: 'partial' });
    expect(failedList.meta.warnings.length).toBeGreaterThan(0);

    delete fixtures.listError;
    fixtures.total = { usages: [{ key: 'total_tokens', unit: 'tokens', value: 999 }] };
    fixtures.list = {
      list: [{ model: 'qwen-plus', usages: [{ key: 'total_tokens', unit: 'tokens', value: 12 }] }],
      totalCount: 1,
    };
    const recovered = await service.getPaygUsage({ range });
    expect(recovered.models).toMatchObject([{ model_id: 'qwen-plus' }]);
    expect(String(requireMetric(recovered.total, 'tokens', 'tokens').value)).toBe('12');
    expect(recovered.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
    });
    expect(requestsFor(callEnvelopeApi, TOTAL_API)).toHaveLength(1);
    expect(requestsFor(callEnvelopeApi, LIST_API)).toHaveLength(2);
  });

  it('keeps a successful list when the total fails and caches only the later successful total', async () => {
    const fixtures: ExternalFixtures = {
      totalError: new Error('statistics unavailable'),
      list: {
        list: [{ model: 'qwen-plus', usages: [{ key: 'total_tokens', unit: 'tokens', value: 3 }] }],
        totalCount: 3,
      },
    };
    const { service, callEnvelopeApi } = createService(fixtures);
    const range = fixedRange();
    const failedTotal = await service.getPaygUsage({ range, page: 1, pageSize: 1 });
    expect(failedTotal.models).toMatchObject([
      { model_id: 'qwen-plus', usage: [{ metric: 'total_tokens', unit: 'tokens', value: 3 }] },
    ]);
    expect(failedTotal.total).not.toHaveProperty('request_count');
    expect(failedTotal.total.usage).toEqual([]);
    expect(failedTotal.total.raw_usage).toEqual([]);
    expect(failedTotal.total.meta).toMatchObject({
      data_status: 'unavailable',
      collection_status: 'unavailable',
    });
    expect(failedTotal.meta).toMatchObject({
      data_status: 'partial',
      collection_status: 'partial',
    });
    expect(failedTotal.meta.warnings.length).toBeGreaterThan(0);

    delete fixtures.totalError;
    fixtures.total = { usages: [{ key: 'total_tokens', unit: 'tokens', value: 12 }] };
    fixtures.list = {
      list: [{ model: 'qwen-turbo', usages: [{ key: 'total_tokens', unit: 'tokens', value: 4 }] }],
      totalCount: 3,
    };
    const recovered = await service.getPaygUsage({ range, page: 2, pageSize: 1 });
    expect(recovered.models).toMatchObject([{ model_id: 'qwen-turbo' }]);
    expect(String(requireMetric(recovered.total, 'tokens', 'tokens').value)).toBe('12');
    expect(recovered.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
    });

    fixtures.total = { usages: [{ key: 'total_tokens', unit: 'tokens', value: 999 }] };
    fixtures.list = {
      list: [{ model: 'qwen-max', usages: [{ key: 'total_tokens', unit: 'tokens', value: 5 }] }],
      totalCount: 3,
    };
    const third = await service.getPaygUsage({ range, page: 3, pageSize: 1 });
    expect(third.models).toMatchObject([{ model_id: 'qwen-max' }]);
    expect(third.hasMore).toBe(false);
    expect(String(requireMetric(third.total, 'tokens', 'tokens').value)).toBe('12');
    expect(requestsFor(callEnvelopeApi, TOTAL_API)).toHaveLength(2);
    expect(requestsFor(callEnvelopeApi, LIST_API)).toHaveLength(3);
  });

  it('retries an imprecise total on the same page and caches the recovered value', async () => {
    const fixtures: ExternalFixtures = {
      total: {
        usages: [{ key: 'total_tokens', unit: 'tokens', value: Number.MAX_SAFE_INTEGER + 1 }],
      },
      list: { list: [{ model: 'qwen-plus', callCount: 1 }], totalCount: 1 },
    };
    const { service, callEnvelopeApi } = createService(fixtures);
    const range = fixedRange();
    const first = await service.getPaygUsage({ range, page: 1 });
    expect(first.total.meta.data_status).toBe('partial');
    expect(requireMetric(first.total, 'tokens', 'tokens').value).toBeNull();
    expect(requestsFor(callEnvelopeApi, TOTAL_API)).toHaveLength(1);

    fixtures.total = { usages: [{ key: 'total_tokens', unit: 'tokens', value: 12 }] };
    const recovered = await service.getPaygUsage({ range, page: 1 });
    expect(requestsFor(callEnvelopeApi, TOTAL_API)).toHaveLength(2);
    expect(recovered.meta.data_status).toBe('complete');
    expect(requireMetric(recovered.total, 'tokens', 'tokens').value).toBe(12);

    fixtures.total = { usages: [{ key: 'total_tokens', unit: 'tokens', value: 999 }] };
    const cached = await service.getPaygUsage({ range, page: 1 });
    expect(requireMetric(cached.total, 'tokens', 'tokens').value).toBe(12);
    expect(requestsFor(callEnvelopeApi, TOTAL_API)).toHaveLength(2);
    expect(requestsFor(callEnvelopeApi, LIST_API)).toHaveLength(3);
  });

  it('rejects when both the model list and its total fail', async () => {
    const { service } = createService({
      totalError: new Error('statistics unavailable'),
      listError: new Error('model list unavailable'),
    });
    await expect(service.getPaygUsage({ range: fixedRange() })).rejects.toThrow();
  });

  it('returns a successful empty result for an unknown exact model without a directory lookup', async () => {
    const { service, callEnvelopeApi } = createService();
    const result = await service.getPaygUsage({ range: fixedRange(), models: ['unknown-model'] });
    expect(result.models).toEqual([]);
    expect(result.total.usage).toEqual([]);
    expect(result.total.raw_usage).toEqual([]);
    expect(result.totalCount).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.meta).toMatchObject({
      data_status: 'empty',
      collection_status: 'complete',
      warnings: [],
    });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: TOTAL_API,
        data: expect.objectContaining({ models: ['unknown-model'] }),
      }),
    );
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: LIST_API,
        data: expect.objectContaining({ models: ['unknown-model'] }),
      }),
    );
    for (const [request] of callEnvelopeApi.mock.calls) {
      if (request.api === USAGE_WORKSPACE_LIST_API) {
        expect(request.switchAgent).toBeUndefined();
        continue;
      }
      expect([CONFIG_API, TOTAL_API, LIST_API]).toContain(request.api);
      expect(request.responseMode).toBe('telemetry');
      expect(request.switchAgent).toBe(USAGE_WORKSPACE_TENANT);
    }
    expect(requestsFor(callEnvelopeApi, USAGE_WORKSPACE_LIST_API)).toHaveLength(1);
    expect(result.total.scope).toEqual({ type: 'workspace', id: 'ws-default', source: 'default' });
  });
});
