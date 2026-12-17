import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageConsumptionLogsService } from '../../src/services/usage/logs.js';
import type { ConsumptionLogStatusType, UsageRange } from '../../src/types/usage-consumption.js';
import { resolveUsageRange } from '../../src/utils/usage-query.js';
import {
  USAGE_WORKSPACE_LIST_API,
  USAGE_WORKSPACE_TENANT,
  usageWorkspaceList,
} from '../fixtures/usage-workspace.js';

const LOGS_API = 'zeldaEasy.bailian-telemetry.platform-model.listModelLogs';
const NOW = new Date('2026-11-23T12:30:00+08:00');
const CREATED = Date.parse('2026-11-23T11:45:00+08:00');
type LogsClient = ConstructorParameters<typeof UsageConsumptionLogsService>[0];
type EnvelopeInput = Parameters<LogsClient['callEnvelopeApi']>[0];

beforeEach(() => {
  vi.stubEnv('TZ', 'Asia/Shanghai');
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function range(): UsageRange {
  return {
    from: '2026-11-23T11:30:00+08:00',
    to: '2026-11-23T12:30:00+08:00',
    timezone: 'Asia/Shanghai',
    startTime: Date.parse('2026-11-23T11:30:00+08:00'),
    endTime: Date.parse('2026-11-23T12:30:00+08:00'),
  };
}

function rawLog(origin: Record<string, unknown> = {}, formattedUsages?: unknown) {
  return {
    originLog: {
      request_id: 'req-one',
      model: 'qwen-plus',
      status_code: '200',
      start_unix_timestamp: String(CREATED),
      start_time: '2001-01-01T01:00:00+08:00',
      duration: '1500',
      first_output_duration: '50',
      error_code: '',
      usage: '{"input_tokens":7}',
      ...origin,
    },
    formattedUsages,
  };
}

function createService(body: unknown = { list: [], totalCount: 0 }, error?: Error) {
  const callEnvelopeApi = vi.fn<(opts: EnvelopeInput) => Promise<unknown>>();
  callEnvelopeApi.mockImplementation(async (input) => {
    if (input.api === USAGE_WORKSPACE_LIST_API) return usageWorkspaceList;
    if (input.api !== LOGS_API) throw new Error(`Unexpected read: ${input.api}`);
    if (error) throw error;
    return body;
  });
  return {
    service: new UsageConsumptionLogsService({
      callEnvelopeApi: callEnvelopeApi as LogsClient['callEnvelopeApi'],
    }),
    callEnvelopeApi,
  };
}

describe('request log query boundaries', () => {
  it('defaults to one page of twenty results without optional wire filters', async () => {
    const { service, callEnvelopeApi } = createService();
    const query = range();
    const result = await service.getLogs({ range: query });
    expect(callEnvelopeApi).toHaveBeenCalledTimes(2);
    expect(callEnvelopeApi).toHaveBeenCalledWith({
      api: LOGS_API,
      responseMode: 'telemetry',
      switchAgent: USAGE_WORKSPACE_TENANT,
      data: {
        startTime: query.startTime,
        endTime: query.endTime,
        maxResults: 20,
        skip: 0,
      },
    });
    expect(result.period).toEqual({ from: query.from, to: query.to, timezone: query.timezone });
    expect(result.scope).toEqual({
      kind: 'workspace',
      region: 'ap-southeast-1',
      id: 'ws-default',
      source: 'default',
    });
    expect(result.filters).toEqual({ models: [], statusCodeTypes: [], requestId: null });
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(20);
    expect(result.meta).toMatchObject({
      as_of: null,
      data_status: 'empty',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('deduplicates model and status dimensions while retaining the exact request ID', async () => {
    const { service, callEnvelopeApi } = createService();
    const result = await service.getLogs({
      range: range(),
      models: ['qwen-plus', 'qwen-max', 'qwen-plus', 'Qwen-Plus'],
      statusCodeTypes: ['SUCCESS', 'CLIENT_ERROR', 'SUCCESS', 'CANCEL', 'SERVER_ERROR'],
      requestId: 'req-exact',
      page: 2,
      pageSize: 20,
    });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        api: LOGS_API,
        data: expect.objectContaining({
          models: ['qwen-plus', 'qwen-max', 'Qwen-Plus'],
          statusCodeTypes: ['SUCCESS', 'CLIENT_ERROR', 'CANCEL', 'SERVER_ERROR'],
          modelRequestId: 'req-exact',
          maxResults: 20,
          skip: 20,
        }),
      }),
    );
    expect(result.filters).toEqual({
      models: ['qwen-plus', 'qwen-max', 'Qwen-Plus'],
      statusCodeTypes: ['2xx', '4xx', '0', '5xx'],
      requestId: 'req-exact',
    });
  });

  it('preserves all returned records and the server total instead of filtering the current page', async () => {
    const { service } = createService({
      list: [
        rawLog({ request_id: 'req-exact' }),
        rawLog({ request_id: 'req-other', model: 'model-other', status_code: '500' }),
      ],
      totalCount: 123,
    });
    const result = await service.getLogs({
      range: range(),
      models: ['qwen-plus'],
      statusCodeTypes: ['SUCCESS'],
      requestId: 'req-exact',
    });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.requestId).toBe('req-exact');
    expect(result.items[1]?.requestId).toBe('req-other');
    expect(result.totalCount).toBe(123);
    expect(result.hasMore).toBe(true);
  });

  it.each([1, 12, 50])('passes supported page size %s unchanged', async (pageSize) => {
    const { service, callEnvelopeApi } = createService();
    const result = await service.getLogs({ range: range(), page: 3, pageSize });
    expect(result.pageSize).toBe(pageSize);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ maxResults: pageSize, skip: pageSize * 2 }),
      }),
    );
  });

  it.each([0, -1, 51, 100, 20.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects unsupported page size %s before reading',
    async (pageSize) => {
      const { service, callEnvelopeApi } = createService();
      await expect(service.getLogs({ range: range(), pageSize })).rejects.toThrow();
      expect(callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid page %s before reading',
    async (page) => {
      const { service, callEnvelopeApi } = createService();
      await expect(service.getLogs({ range: range(), page })).rejects.toThrow();
      expect(callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it.each(['unknown', 'constructor', '__proto__', 'toString'])(
    'rejects non-enumerated status %s before reading',
    async (status) => {
      const { service, callEnvelopeApi } = createService();
      await expect(
        service.getLogs({ range: range(), statusCodeTypes: [status as ConsumptionLogStatusType] }),
      ).rejects.toThrow();
      expect(callEnvelopeApi).not.toHaveBeenCalled();
    },
  );

  it('uses the server total for full, last and beyond-last page metadata', async () => {
    const first = createService({ list: [rawLog()], totalCount: 25 });
    const last = createService({ list: [rawLog()], totalCount: 25 });
    const beyond = createService({ list: [], totalCount: 25 });
    expect((await first.service.getLogs({ range: range(), page: 1, pageSize: 10 })).hasMore).toBe(
      true,
    );
    expect((await last.service.getLogs({ range: range(), page: 3, pageSize: 10 })).hasMore).toBe(
      false,
    );
    const result = await beyond.service.getLogs({ range: range(), page: 9, pageSize: 10 });
    expect(result.items).toEqual([]);
    expect(result.totalCount).toBe(25);
    expect(result.hasMore).toBe(false);
  });

  it('forwards the exact inclusive end and retains an event at that instant', async () => {
    const query = range();
    const { service, callEnvelopeApi } = createService({
      list: [rawLog({ start_unix_timestamp: String(query.endTime) })],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: query });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ startTime: query.startTime, endTime: query.endTime }),
      }),
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.createdAt).toBe('2026-11-23T04:30:00Z');
  });

  it.each([
    ['2026-03-15T12:00:00-04:00', '2026-03-01T16:00:00Z', '2026-03-01T17:00:00Z'],
    ['2026-11-08T12:00:00-05:00', '2026-10-25T17:00:00Z', '2026-10-25T16:00:00Z'],
  ])(
    'forwards the rolling default and local fourteen-day preset across the clock change at %s',
    async (now, defaultFrom, presetFrom) => {
      vi.stubEnv('TZ', 'America/New_York');
      const implicit = createService();
      const explicit = createService();
      await implicit.service.getLogs({ range: resolveUsageRange({}, 'logs', new Date(now)) });
      await explicit.service.getLogs({
        range: resolveUsageRange({ period: '14d' }, 'logs', new Date(now)),
      });
      expect(implicit.callEnvelopeApi).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            startTime: Date.parse(defaultFrom),
            endTime: Date.parse(now),
          }),
        }),
      );
      expect(explicit.callEnvelopeApi).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            startTime: Date.parse(presetFrom),
            endTime: Date.parse(now),
          }),
        }),
      );
    },
  );
});

describe('request log original consumption metrics', () => {
  it('prefers a nonempty structured list over contradictory legacy values', async () => {
    const { service } = createService({
      list: [
        rawLog({ usage: '{"input_tokens":999}' }, [
          { key: 'input_tokens', unit: 'tokens', value: '7' },
        ]),
      ],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.usage).toEqual([
      { metric: 'input_tokens', unit: 'tokens', value: '7' },
    ]);
  });

  it('does not fall back when structured values are all zero', async () => {
    const { service } = createService({
      list: [
        rawLog({ usage: '{"input_tokens":999}' }, [
          { key: 'input_tokens', unit: 'tokens', value: '0' },
        ]),
      ],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.usage).toEqual([
      { metric: 'input_tokens', unit: 'tokens', value: '0' },
    ]);
  });

  it.each([undefined, [], null])(
    'falls back to legacy usage when structured usage is absent or empty: %j',
    async (formattedUsages) => {
      const { service } = createService({
        list: [rawLog({ usage: '{"input_tokens":7}' }, formattedUsages)],
        totalCount: 1,
      });
      const result = await service.getLogs({ range: range() });
      expect(result.items[0]!.usage).toEqual([{ metric: 'input_tokens', unit: null, value: 7 }]);
    },
  );

  it('takes only numeric legacy values and keeps their original keys', async () => {
    const { service } = createService({
      list: [
        rawLog({
          usage:
            '{"input_tokens":7,"output_tokens":"8","total_tokens":{"value":9},"cached_tokens":false,"other":null,"custom_counter":1.25}',
        }),
      ],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.usage).toEqual([
      { metric: 'input_tokens', unit: null, value: 7 },
      { metric: 'custom_counter', unit: null, value: 1.25 },
    ]);
    expect(result.meta.warnings).toEqual([]);
  });

  it('keeps a valid request record when its embedded legacy JSON is malformed', async () => {
    const { service } = createService({ list: [rawLog({ usage: '{bad-json' })], totalCount: 1 });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.requestId).toBe('req-one');
    expect(result.items[0]!.usage).toEqual([]);
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('preserves numeric string spelling, original metric keys and only supplied units', async () => {
    const { service } = createService({
      list: [
        rawLog({}, [
          { key: 'cache_creation_input_tokens', value: '0.00', unit: 'tokens' },
          { key: 'video_duration', value: '1.2300', unit: 'seconds' },
          { key: 'total_tokens', value: '9007199254740993' },
          { key: 'unknown_measurement', value: '2.00', unit: 'custom-unit' },
        ]),
      ],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.usage).toEqual([
      { metric: 'cache_creation_input_tokens', unit: 'tokens', value: '0.00' },
      { metric: 'video_duration', unit: 'seconds', value: '1.2300' },
      { metric: 'total_tokens', unit: null, value: '9007199254740993' },
      { metric: 'unknown_measurement', unit: 'custom-unit', value: '2.00' },
    ]);
    expect(result.meta.warnings).toEqual([]);
  });

  it('retains the same metric in distinct units as separate raw usage lines', async () => {
    const { service } = createService({
      list: [
        rawLog({}, [
          { key: 'input_tokens', unit: 'tokens', value: '7.00' },
          { key: 'input_tokens', unit: 'characters', value: '9.000' },
        ]),
      ],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.usage).toEqual([
      { metric: 'input_tokens', unit: 'tokens', value: '7.00' },
      { metric: 'input_tokens', unit: 'characters', value: '9.000' },
    ]);
    expect(result.meta.warnings).toEqual([]);
  });

  it('retains a precision-lost structured metric and other valid records', async () => {
    const { service } = createService({
      list: [
        rawLog({}, [{ key: 'total_tokens', unit: 'tokens', value: 9007199254740992 }]),
        rawLog({ request_id: 'req-safe' }, [{ key: 'input_tokens', unit: 'tokens', value: '5' }]),
      ],
      totalCount: 25,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]!.usage[0]).toMatchObject({
      metric: 'total_tokens',
      unit: 'tokens',
      value: null,
      value_status: 'precision_lost',
    });
    expect(result.items[1]!.usage).toEqual([
      { metric: 'input_tokens', unit: 'tokens', value: '5' },
    ]);
    expect(result.totalCount).toBe(25);
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'complete' });
    expect(result.meta.warnings.length).toBeGreaterThan(0);
  });

  it('marks an unsafe legacy JSON number unknown while ignoring a quoted numeric value', async () => {
    const { service } = createService({
      list: [
        rawLog({ usage: '{"total_tokens":9007199254740993,"input_tokens":"9007199254740993"}' }),
      ],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.usage).toHaveLength(1);
    expect(result.items[0]!.usage[0]).toMatchObject({
      metric: 'total_tokens',
      unit: null,
      value: null,
      value_status: 'precision_lost',
    });
    expect(result.meta).toMatchObject({ data_status: 'partial', collection_status: 'complete' });
  });
});

describe('request log field mapping', () => {
  it('reads model, timestamp, durations and errors from their actual origin fields', async () => {
    const { service } = createService({
      list: [
        rawLog(
          {
            request_id: 'req-fields',
            model: 'model-fields',
            status_code: '500',
            error_code: 'DOWNSTREAM_TIMEOUT',
          },
          [{ key: 'duration', unit: 'seconds', value: '5' }],
        ),
      ],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    const item = result.items[0]!;
    expect(item.requestId).toBe('req-fields');
    expect(item.model).toBe('model-fields');
    expect(Date.parse(item.createdAt)).toBe(CREATED);
    expect(item.durationMs).toBe(1500);
    expect(item.firstOutputDurationMs).toBe(50);
    expect(item.statusCode).toBe(500);
    expect(item.errorCode).toBe('DOWNSTREAM_TIMEOUT');
    expect(item.usage).toEqual([{ metric: 'duration', unit: 'seconds', value: '5' }]);
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it.each([
    [null, 0],
    ['', 0],
    [undefined, null],
    [-1, null],
    ['invalid', null],
    ['Infinity', null],
    ['1500', 1500],
    [0, 0],
    ['0', 0],
    ['1e3', 1000],
  ])('normalizes duration and TTFT %j to %j without warnings', async (raw, expected) => {
    const { service } = createService({
      list: [rawLog({ duration: raw, first_output_duration: raw })],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.durationMs).toBe(expected);
    expect(result.items[0]!.firstOutputDurationMs).toBe(expected);
    expect(result.meta.warnings).toEqual([]);
  });

  it.each([
    [undefined, 0],
    [null, 0],
    ['', 0],
    ['not-status', 0],
    ['0', 0],
    ['200', 200],
    ['201', 201],
    ['500', 500],
    [-1, -1],
  ])('normalizes status %j using its actual numeric value %s', async (status_code, expected) => {
    const { service } = createService({ list: [rawLog({ status_code })], totalCount: 1 });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.statusCode).toBe(expected);
    expect(result.meta.collection_status).toBe('complete');
  });

  it.each(['0', '200', '500'])('keeps an error code on recorded status %s', async (status_code) => {
    const { service } = createService({
      list: [rawLog({ status_code, error_code: 'RETAINED_ERROR' })],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.errorCode).toBe('RETAINED_ERROR');
  });

  it.each([undefined, null, '', 'invalid'])(
    'maps missing or invalid timestamp %j to the UTC epoch without start_time fallback',
    async (start_unix_timestamp) => {
      const { service } = createService({
        list: [rawLog({ start_unix_timestamp })],
        totalCount: 1,
      });
      const result = await service.getLogs({ range: range() });
      expect(result.items[0]!.createdAt).toBe('1970-01-01T00:00:00Z');
      expect(result.meta.warnings).toEqual([]);
    },
  );

  it('keeps an out-of-Date-range timestamp empty without ordinary warnings', async () => {
    const { service } = createService({
      list: [rawLog({ start_unix_timestamp: '9000000000000000' })],
      totalCount: 1,
    });
    const result = await service.getLogs({ range: range() });
    expect(result.items[0]!.createdAt).toBe('');
    expect(result.meta.warnings).toEqual([]);
  });
});

describe('request log collection validity and cancellation', () => {
  it('accepts absent list and count as successful empty data', async () => {
    const { service } = createService({});
    const result = await service.getLogs({ range: range() });
    expect(result.items).toEqual([]);
    expect(result.totalCount).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.meta).toMatchObject({
      data_status: 'empty',
      collection_status: 'complete',
      warnings: [],
    });
  });

  it('keeps records with a missing count without rebuilding the count from the page', async () => {
    const { service } = createService({ list: [rawLog()] });
    const result = await service.getLogs({ range: range() });
    expect(result.items).toHaveLength(1);
    expect(result.totalCount).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.totalCountUnavailable).toBe(true);
    expect(result.meta).toMatchObject({
      data_status: 'complete',
      collection_status: 'partial',
      warnings: [expect.stringContaining('Total count unavailable')],
    });
  });

  it.each([-1, 1.5, '25', NaN, Infinity, 9007199254740992])(
    'rejects an explicit invalid total count %s instead of reporting successful empty data',
    async (totalCount) => {
      const { service } = createService({ list: [], totalCount });
      await expect(service.getLogs({ range: range() })).rejects.toThrow();
    },
  );

  it.each([null, {}, 'not-a-list', 1])('rejects explicit non-array list %j', async (list) => {
    const { service } = createService({ list, totalCount: 0 });
    await expect(service.getLogs({ range: range() })).rejects.toThrow();
  });

  it.each([undefined, null])('rejects missing or null originLog %j', async (originLog) => {
    const { service } = createService({
      list: [{ originLog, formattedUsages: [] }],
      totalCount: 1,
    });
    await expect(service.getLogs({ range: range() })).rejects.toThrow();
  });

  it('propagates a failed API instead of returning an empty result', async () => {
    const { service } = createService({}, new Error('log read failed'));
    await expect(service.getLogs({ range: range() })).rejects.toThrow('log read failed');
  });

  it('passes the supplied signal and propagates an API abort', async () => {
    const controller = new AbortController();
    const error = new Error('canceled');
    error.name = 'AbortError';
    const { service, callEnvelopeApi } = createService({}, error);
    await expect(
      service.getLogs({ range: range(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal }),
    );
  });

  it('rejects cancellation after the API returns a valid log page', async () => {
    const controller = new AbortController();
    const { service, callEnvelopeApi } = createService();
    callEnvelopeApi.mockImplementation(async (input) => {
      if (input.api === USAGE_WORKSPACE_LIST_API) return usageWorkspaceList;
      controller.abort();
      return { list: [rawLog()], totalCount: 1 };
    });
    await expect(
      service.getLogs({ range: range(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(callEnvelopeApi).toHaveBeenCalledTimes(2);
    expect(callEnvelopeApi).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal }),
    );
  });

  it('rejects an already aborted operation before reading logs', async () => {
    const controller = new AbortController();
    controller.abort();
    const { service, callEnvelopeApi } = createService();
    await expect(
      service.getLogs({ range: range(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(callEnvelopeApi).not.toHaveBeenCalled();
  });
});
