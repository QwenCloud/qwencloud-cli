import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiClient,
  CallCsDataApiOptions,
  CallEnvelopeApiOptions,
} from '../../src/api/api-client.js';
import { BillingQueryContext } from '../../src/services/billing-query.js';
import { loadBillingFilterOptions } from '../../src/services/billing-filter-options.js';
import { GatewayBusinessError } from '../../src/api/request-adapter.js';
import { CliError } from '../../src/utils/errors.js';
import {
  billingPaygBillId,
  billingPaygBillIdentity,
  collectBillingPaygRows,
} from '../../src/services/billing-payg-collection.js';
import {
  getBillingApiKeyFilterOptions,
  getPaygBreakdown as queryPayg,
  loadBillingPaygPage,
  validateBillingPaygOptions,
} from '../../src/services/billing-payg-service.js';
import type { BillingPaygDayItem, BillingPaygOptions } from '../../src/types/billing-payg.js';
import { buildBillingPaygBreakdownViewModel } from '../../src/view-models/billing/payg-breakdown.js';

interface Request {
  product: string;
  action: string;
  params?: Record<string, unknown>;
  signal?: AbortSignal;
}
function makeApi() {
  const callFlatApi = vi.fn<(request: Request) => Promise<unknown>>();
  const callMetadataApi = vi.fn<(request: CallEnvelopeApiOptions) => Promise<unknown>>();
  const callEnvelopeApi = vi.fn((request: CallEnvelopeApiOptions) => callMetadataApi(request));
  const callCsDataApi = vi.fn((request: CallCsDataApiOptions<unknown>) =>
    callMetadataApi({ ...request, data: request.data ?? {} }),
  );
  let fixtureRows: Record<string, unknown>[] | undefined;
  const requestBills = async (request: Request): Promise<unknown> => {
    if (request.action === 'QueryAccountBaseInfoApi') fixtureRows = undefined;
    let response = await callFlatApi(request);
    if (request.action !== 'MaasListConsumeSummary' || request.params?.NextBatchToken)
      return response;
    const size = Number(request.params?.MaxResults);
    if (response === undefined && fixtureRows) response = page(fixtureRows);
    if (!response || typeof response !== 'object') return response;
    const result = response as Record<string | symbol, unknown>;
    if (!result[pageFixture] || result.MaxResults !== 100 || !Array.isArray(result.Data))
      return response;
    const rows = result.Data as Record<string, unknown>[];
    if (rows.length !== result.TotalCount) return { ...result, MaxResults: size };
    fixtureRows = rows;
    const current = Number(request.params?.CurrentPage);
    const offset = (current - 1) * size;
    const start = Math.floor((current - 1) / 5) * 5 * size;
    return {
      ...result,
      Data: rows.slice(offset, offset + size),
      MaxResults: size,
      PrimaryKeys:
        result.PrimaryKeys ??
        rows.slice(start, start + 5 * size).map((_, index) => `fixture-address-${start + index}`),
    };
  };
  return {
    api: { callFlatApi: requestBills, callCsDataApi, callEnvelopeApi } as unknown as ApiClient,
    callFlatApi,
    callCsDataApi,
    callEnvelopeApi,
    callMetadataApi,
  };
}
async function getPaygBreakdown(
  api: ApiClient,
  options: BillingPaygOptions,
  validationTime?: Date,
) {
  const result = await queryPayg(api, options, validationTime);
  if (options.granularity === 'day') {
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
    expect(result.collectionCompleteness).toBe('page');
  }
  return result;
}
const identity = { Data: { NbId: '2688801000001' } };
const dayOptions: BillingPaygOptions = {
  granularity: 'day',
  from: '2026-11-01',
  to: '2026-11-05',
};
function bill(overrides: Record<string, unknown> = {}) {
  return {
    HashKey: 'mock-bill-001',
    BillingMonth: '2026-11',
    BillingDate: '2026-11-01',
    BaseModel: 'qwen-plus',
    ModelName: 'Mock custom model',
    Currency: 'USD',
    RequireAmount: '1.20',
    BillQuantity: '100',
    StepQuantityUnit: 'Per 1 token',
    LineItemCategory: 'LLM Token Consumption',
    ListPrice: '1.50',
    SavingPlanDeductListPrice: '0.10',
    PromotionAmount: '0.10',
    CouponAmount: '0.10',
    ...overrides,
  };
}
const pageFixture = Symbol('complete backend fixture');
async function collectDay(api: ApiClient, options: BillingPaygOptions = dayOptions) {
  const context = new BillingQueryContext(options.signal);
  try {
    if (options.model) await loadBillingFilterOptions(api, 'BASE_MODEL', context, '2688801000001');
    return await collectBillingPaygRows(api, context, validateBillingPaygOptions(options));
  } finally {
    context.close();
  }
}
function page(rows: Record<string, unknown>[], total = rows.length, nextToken?: string) {
  return {
    [pageFixture]: true,
    Data: rows,
    TotalCount: total,
    MaxResults: 100,
    ...(nextToken
      ? { NextBatchToken: nextToken, PrimaryKeys: rows.map((_, i) => `opaque-${nextToken}-${i}`) }
      : {}),
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-05T08:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('PAYG query validation', () => {
  it('distinguishes an inverted range inside the UTC window from an out-of-window range', () => {
    expect(() =>
      validateBillingPaygOptions({ granularity: 'month', from: '2026-11', to: '2026-10' }),
    ).toThrow('--from must not be later than --to.');
    expect(() => validateBillingPaygOptions({ granularity: 'month', to: '2026-10' })).toThrow(
      '--from must not be later than --to.',
    );
    expect(() =>
      validateBillingPaygOptions({ granularity: 'month', from: '2026-12', to: '2026-10' }),
    ).toThrow('latest 12 months');
  });
  it('defaults daily detail to the current UTC month', () => {
    expect(validateBillingPaygOptions({ granularity: 'day' })).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-05',
      page: 1,
      pageSize: 20,
    });
  });
  it('defaults monthly queries to the current month and model grouping', () => {
    expect(validateBillingPaygOptions({ granularity: 'month' })).toMatchObject({
      from: '2026-11',
      to: '2026-11',
    });
  });
  it('uses UTC calendar boundaries even when the process timezone has entered the next month', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    vi.setSystemTime(new Date('2026-10-31T23:30:00.000Z'));
    expect(validateBillingPaygOptions({ granularity: 'month' })).toMatchObject({
      from: '2026-10',
      to: '2026-10',
    });
    expect(validateBillingPaygOptions({ granularity: 'day' })).toMatchObject({
      from: '2026-10-01',
      to: '2026-10-31',
    });
  });
  it.each([
    { granularity: 'month', service: 'mock_service_code' },
    { granularity: 'month', workspaceId: 'mock-workspace' },
    { granularity: 'day', from: '2026-02-30', to: '2026-11-05' },
    { granularity: 'day', from: '2026-10-06', to: '2026-11-05' },
    { granularity: 'day', from: '2026-11-06', to: '2026-11-06' },
    { granularity: 'month', from: '2025-11', to: '2026-11' },
    { granularity: 'month', pageSize: 101 },
  ] satisfies BillingPaygOptions[])(
    'rejects incompatible or out-of-range query options %j before identity dispatch',
    async (options) => {
      const { api, callFlatApi } = makeApi();
      await expect(getPaygBreakdown(api, options)).rejects.toMatchObject({ exitCode: 4 });
      expect(callFlatApi).not.toHaveBeenCalled();
    },
  );
});

describe('Service name and exact-code filters', () => {
  function makeAutomaticApi({ flat }: { flat: (request: Request) => Promise<unknown> }) {
    const mocked = makeApi();
    mocked.callFlatApi.mockImplementation(flat);
    return mocked;
  }
  const row = (id = 'mock-bill-001', extra: Record<string, unknown> = {}) =>
    bill({ HashKey: id, ...extra });

  const automaticFilters = [
    {
      key: 'service',
      dimension: 'COMMODITY_CODE',
      parameter: 'CommodityCodes',
      field: 'CommodityCode',
    },
    { key: 'model', dimension: 'BASE_MODEL', parameter: 'BaseModels', field: 'BaseModel' },
    {
      key: 'feeType',
      dimension: 'LINE_ITEM_CATEGORY',
      parameter: 'LineItemCategories',
      field: 'LineItemCategory',
    },
    { key: 'productionStep', dimension: 'MAAS_TYPE', parameter: 'MaasTypes', field: 'MaasType' },
  ] as const;

  it.each(automaticFilters)(
    'sends exact deduplicated $key codes and checks the directory when required',
    async ({ key, dimension, parameter, field }) => {
      const code = 'dynamic+code,part:1';
      const api = makeAutomaticApi({
        flat: async ({ action, params }) => {
          if (action === 'QueryAccountBaseInfoApi') return identity;
          if (action === 'MaasConsumeSummaryDimensionValues') {
            expect(params).toEqual({
              DimField: dimension,
              ChargeTypes: ['postpaid'],
              Nbid: '2688801000001',
            });
            return { Data: [{ Code: code, Name: 'Available dynamic value' }] };
          }
          return page([row('selected', { [field]: code })]);
        },
      });
      const result = await getPaygBreakdown(api.api, { ...dayOptions, [key]: [code, code] });
      expect(result.items).toHaveLength(1);
      const calls = api.callFlatApi.mock.calls.map(([call]) => call);
      expect(calls.map((call) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(calls[1]).toMatchObject({
        product: 'BssOpenAPI-V3',
        params: { DimField: dimension, ChargeTypes: ['postpaid'], Nbid: '2688801000001' },
      });
      expect(calls.at(-1)!.params).toHaveProperty(parameter, [code]);
      expect(new Set(calls.map((call) => call.signal)).size).toBe(1);
    },
  );

  it.each(automaticFilters)(
    'shows available codes and names for unlisted $key without requesting bills',
    async ({ key, dimension }) => {
      const api = makeAutomaticApi({
        flat: async ({ action, params }) => {
          if (action === 'QueryAccountBaseInfoApi') return identity;
          expect(params?.DimField).toBe(dimension);
          return {
            Data: [
              { Code: 'available-code', Name: 'Available name' },
              { Code: 'second-code', Name: 'Second name' },
            ],
          };
        },
      });
      const failure = await getPaygBreakdown(api.api, { ...dayOptions, [key]: 'not-listed' }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      for (const text of ['available-code', 'Available name', 'second-code', 'Second name'])
        expect(failure).toHaveProperty('hint', expect.stringContaining(text));
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it.each(automaticFilters)(
    'reports no available options from a successful empty $dimension directory for $key without requesting bills',
    async ({ key }) => {
      const api = makeAutomaticApi({
        flat: async ({ action }) =>
          action === 'QueryAccountBaseInfoApi' ? identity : { Data: [] },
      });
      await expect(
        getPaygBreakdown(api.api, { ...dayOptions, [key]: 'not-listed' }),
      ).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
        hint: expect.stringMatching(/no.*available|没有.*可用|暂无.*可用/i),
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it('rejects the entire query without requesting bills when one model is unlisted even if the service is valid', async () => {
    const api = makeAutomaticApi({
      flat: async ({ action, params }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return {
            Data:
              params?.DimField === 'COMMODITY_CODE'
                ? [{ Code: 'selected-service', Name: 'Available service' }]
                : [{ Code: 'selected-model', Name: 'Available model' }],
          };
        return page([]);
      },
    });
    const failure = await getPaygBreakdown(api.api, {
      ...dayOptions,
      service: 'selected-service',
      model: ['selected-model', 'unlisted-model'],
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    for (const text of ['selected-model', 'Available model'])
      expect(failure).toHaveProperty('hint', expect.stringContaining(text));
    const calls = api.callFlatApi.mock.calls.map(([call]) => call);
    expect(calls.filter((call) => call.action === 'MaasListConsumeSummary')).toHaveLength(0);
    expect(
      new Set(
        calls
          .filter((call) => call.action === 'MaasConsumeSummaryDimensionValues')
          .map((call) => call.params?.DimField),
      ),
    ).toEqual(new Set(['COMMODITY_CODE', 'BASE_MODEL']));
  });

  it('requests bills only after validating account-history dimensions under the same account and deadline', async () => {
    const api = makeAutomaticApi({
      flat: async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'MaasConsumeSummaryDimensionValues')
          return { Data: [{ Code: 'selected', Name: 'Available selected value' }] };
        return page([
          row(
            'all-selected',
            Object.fromEntries(automaticFilters.map(({ field }) => [field, 'selected'])),
          ),
        ]);
      },
    });
    await getPaygBreakdown(api.api, {
      ...dayOptions,
      ...Object.fromEntries(automaticFilters.map(({ key }) => [key, 'selected'])),
    });
    const calls = api.callFlatApi.mock.calls.map(([call]) => call);
    const firstBill = calls.findIndex((call) => call.action === 'MaasListConsumeSummary');
    expect(firstBill).toBe(1 + automaticFilters.length);
    expect(new Set(calls.slice(1, firstBill).map((call) => call.params?.DimField))).toEqual(
      new Set(automaticFilters.map(({ dimension }) => dimension)),
    );
    expect(calls.filter((call) => call.action === 'QueryAccountBaseInfoApi')).toHaveLength(1);
    expect(new Set(calls.map((call) => call.signal)).size).toBe(1);
    for (const { parameter } of automaticFilters)
      expect(calls[firstBill].params).toHaveProperty(parameter, ['selected']);
  });

  it.each(
    automaticFilters.flatMap(({ key, dimension }) =>
      (
        [
          { code: 'AUTH_REQUIRED', exitCode: 2 },
          { code: 'NETWORK_ERROR', exitCode: 3 },
          { code: 'PROTOCOL_ERROR', exitCode: 1 },
        ] as const
      ).map((error) => ({ ...error, key, dimension })),
    ),
  )(
    'preserves $key directory lookup error $code instead of returning a successful empty bill',
    async ({ code, exitCode, key, dimension }) => {
      const api = makeAutomaticApi({
        flat: async ({ action }) => {
          if (action === 'QueryAccountBaseInfoApi') return identity;
          throw new CliError({ code, exitCode, message: 'Directory query failed' });
        },
      });
      await expect(
        getPaygBreakdown(api.api, { ...dayOptions, [key]: 'selected' }),
      ).rejects.toMatchObject({ code, exitCode });
      expect(api.callFlatApi.mock.calls[1][0].params).toEqual({
        DimField: dimension,
        ChargeTypes: ['postpaid'],
        Nbid: '2688801000001',
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it.each(
    automaticFilters.flatMap(({ key, dimension }) =>
      ['cancel', 'timeout'].map((stop) => ({ key, dimension, stop })),
    ),
  )(
    'stops the query on $key directory lookup failure $stop without requesting bills',
    async ({ key, dimension, stop }) => {
      const controller = new AbortController();
      const api = makeAutomaticApi({
        flat: async ({ action }) =>
          action === 'QueryAccountBaseInfoApi' ? identity : new Promise(() => {}),
      });
      const outcome = getPaygBreakdown(api.api, {
        ...dayOptions,
        [key]: 'selected',
        signal: controller.signal,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
      expect(api.callFlatApi.mock.calls[1][0].params).toEqual({
        DimField: dimension,
        ChargeTypes: ['postpaid'],
        Nbid: '2688801000001',
      });
      if (stop === 'cancel') controller.abort();
      else await vi.advanceTimersByTimeAsync(30_000);
      await expect(outcome).resolves.toMatchObject({
        code: stop === 'cancel' ? 'INTERRUPTED' : 'NETWORK_ERROR',
        exitCode: stop === 'cancel' ? 130 : 3,
      });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('queries bills directly without looking up directories when no dimension is filtered', async () => {
    const api = makeAutomaticApi({
      flat: async ({ action }) => (action === 'QueryAccountBaseInfoApi' ? identity : page([row()])),
    });
    await getPaygBreakdown(api.api, dayOptions);
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'QueryAccountBaseInfoApi',
      'MaasListConsumeSummary',
    ]);
  });

  it('preserves the authentication error for missing identity instead of reporting no available options', async () => {
    const api = makeAutomaticApi({ flat: async () => ({ Data: {} }) });
    await expect(
      getPaygBreakdown(api.api, { ...dayOptions, model: 'selected' }),
    ).rejects.toMatchObject({ code: 'AUTH_REQUIRED', exitCode: 2 });
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'QueryAccountBaseInfoApi',
    ]);
  });

  it.each(['sfm_training_public_intl', 'Model Training'])(
    'rejects unlisted static service %s and lists available values',
    async (service) => {
      const api = makeAutomaticApi({
        flat: async ({ action }) =>
          action === 'QueryAccountBaseInfoApi'
            ? identity
            : { Data: [{ Code: 'available-service', Name: 'Available service' }] },
      });
      await expect(getPaygBreakdown(api.api, { ...dayOptions, service })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
        hint: expect.stringContaining('available-service'),
      });
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it('gives an exact directory code priority when its text equals a static service alias', async () => {
    const exact = 'Model Training';
    const api = makeAutomaticApi({
      flat: async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity
          : action === 'MaasConsumeSummaryDimensionValues'
            ? {
                Data: [
                  { Code: exact, Name: 'Literal directory code' },
                  { Code: 'sfm_training_public_intl', Name: 'Other service' },
                ],
              }
            : page([bill({ CommodityCode: exact })]),
    });
    await getPaygBreakdown(api.api, { ...dayOptions, service: exact });
    expect(
      api.callFlatApi.mock.calls.find(([call]) => call.action === 'MaasListConsumeSummary')?.[0]
        .params?.CommodityCodes,
    ).toEqual([exact]);
  });

  it('does not reuse another account directory when a new command resolves a different Nbid', async () => {
    let nbid = '2688801000001';
    const api = makeAutomaticApi({
      flat: async ({ action, params }) => {
        if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: nbid } };
        if (action === 'MaasConsumeSummaryDimensionValues')
          return {
            Data:
              params?.Nbid === '2688801000001'
                ? [{ Code: 'selected', Name: 'First account model' }]
                : [],
          };
        return page([bill({ BaseModel: 'selected' })]);
      },
    });
    await getPaygBreakdown(api.api, { ...dayOptions, model: 'selected' });
    nbid = '2688801000002';
    await expect(
      getPaygBreakdown(api.api, { ...dayOptions, model: 'selected' }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(
      api.callFlatApi.mock.calls
        .filter(([call]) => call.action === 'MaasConsumeSummaryDimensionValues')
        .map(([call]) => call.params?.Nbid),
    ).toEqual(['2688801000001', '2688801000002']);
    expect(
      api.callFlatApi.mock.calls.filter(([call]) => call.action === 'MaasListConsumeSummary'),
    ).toHaveLength(1);
  });
  it.each(['Usage', 'Usage_UsageView'])(
    'sends %s unchanged and projects returned fee codes separately from their names',
    async (feeType) => {
      const { api, callFlatApi, callMetadataApi } = makeApi();
      callFlatApi
        .mockResolvedValueOnce(identity)
        .mockResolvedValueOnce({ Data: [{ Code: feeType, Name: 'Available fee type' }] })
        .mockResolvedValueOnce(
          page([
            bill({
              HashKey: 'a-named',
              LineItemCategory: 'Usage',
              LineItemCategoryName: 'Usage charges',
            }),
            bill({ HashKey: 'b-absent', LineItemCategory: 'DifferentBackendCategory' }),
            ...[undefined, null, '', ' '].map((LineItemCategoryName, index) =>
              bill({
                HashKey: `c-unknown-${index}`,
                LineItemCategory: 'Usage',
                LineItemCategoryName,
                BillingItemName: 'Decoy usage label',
                FeeTypeName: 'Decoy fee label',
                feeTypeName: 'Decoy DTO label',
                Name: 'Decoy generic label',
              }),
            ),
          ]),
        );
      const result = await getPaygBreakdown(api, { ...dayOptions, feeType });
      expect(result.items).toMatchObject([
        { feeType: 'Usage', feeTypeName: 'Usage charges' },
        { feeType: 'DifferentBackendCategory', feeTypeName: null },
        { feeType: 'Usage', feeTypeName: null },
        { feeType: 'Usage', feeTypeName: null },
        { feeType: 'Usage', feeTypeName: null },
        { feeType: 'Usage', feeTypeName: null },
      ]);
      expect(callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(callFlatApi.mock.calls[2]![0].params).toHaveProperty('LineItemCategories', [feeType]);
      expect(callMetadataApi).not.toHaveBeenCalled();
    },
  );

  it.each([
    { feeType: 'BackendFutureCode', expected: ['BackendFutureCode'] },
    {
      feeType: ['Usage', 'Usage_UsageView', 'Future_Composite_Code'],
      expected: ['Usage', 'Usage_UsageView', 'Future_Composite_Code'],
    },
  ])(
    'accepts an empty successful bill for fee selectors listed in the account directory %j',
    async ({ feeType, expected }) => {
      const { api, callFlatApi, callMetadataApi } = makeApi();
      callFlatApi
        .mockResolvedValueOnce(identity)
        .mockResolvedValueOnce({
          Data: (typeof feeType === 'string' ? [feeType] : feeType).map((Code) => ({
            Code,
            Name: Code,
          })),
        })
        .mockResolvedValueOnce(page([]));
      const result = await getPaygBreakdown(api, { ...dayOptions, feeType });
      expect(result.items).toEqual([]);
      expect(result.pagination.totalCount).toBe(0);
      expect(callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(callFlatApi.mock.calls[2]![0].params).toHaveProperty('LineItemCategories', expected);
      expect(callMetadataApi).not.toHaveBeenCalled();
    },
  );

  it('adds all exact-code console labels to daily JSON while preserving raw service names', async () => {
    const labels = [
      ['sfm_cmaas_public_intl', 'Confidential Inference cmaas'],
      ['sfm_training_public_intl', 'Model Training'],
      ['sfm_inferenceHH_public_intl', 'Happy Series Model'],
      ['sfm_inferenceOmni_public_intl', 'Qwen Full Modal Model'],
      ['sfm_inferenceQwenAudio_public_intl', 'Audio Model'],
      ['sfm_inferenceFunAudio_public_intl', 'Fun Speech Model'],
      ['sfm_inferenceWan_public_intl', 'Wan Model'],
      ['sfm_inferenceDomain_public_intl', 'Domain-Specific Model'],
      ['sfm_inferenceVector_public_intl', 'Embedding Model'],
      ['sfm_inferenceThirdParty_public_intl', 'Thirdparty Model'],
      ['sfm_inferenceglobal_public_intl', 'Foundation Model Inference'],
    ] as const;
    const { api, callFlatApi, callMetadataApi } = makeApi();
    callFlatApi.mockResolvedValueOnce(identity).mockResolvedValueOnce(
      page(
        labels.map(([CommodityCode], index) =>
          bill({
            HashKey: `label-${String(index).padStart(2, '0')}`,
            CommodityCode,
            CommodityName: `Raw prefix ${index}`,
          }),
        ),
      ),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items).toMatchObject(
      labels.map(([, serviceDisplayName], index) => ({
        serviceName: `Raw prefix ${index}`,
        serviceDisplayName,
      })),
    );
    expect(callFlatApi).toHaveBeenCalledTimes(2);
    expect(callMetadataApi).not.toHaveBeenCalled();
  });

  it('falls back to the existing daily service name for unknown exact codes, products or no metadata', async () => {
    const { api, callFlatApi, callMetadataApi } = makeApi();
    callFlatApi.mockResolvedValueOnce(identity).mockResolvedValueOnce(
      page([
        bill({
          HashKey: 'a-name',
          CommodityCode: 'sfm_training_public_intl-extra',
          CommodityName: 'Raw service',
        }),
        bill({
          HashKey: 'b-product',
          CommodityCode: 'unknown-code',
          CommodityName: ' ',
          ProductName: 'Product service',
        }),
        bill({ HashKey: 'c-code', CommodityCode: 'unknown-code', CommodityName: null }),
        bill({
          HashKey: 'd-missing',
          CommodityCode: null,
          CommodityName: null,
          ProductCode: null,
          ProductName: null,
        }),
      ]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items).toMatchObject([
      { serviceName: 'Raw service', serviceDisplayName: 'Raw service' },
      { serviceName: 'Product service', serviceDisplayName: 'Product service' },
      { serviceName: 'unknown-code', serviceDisplayName: 'unknown-code' },
      { serviceName: null, serviceDisplayName: null },
    ]);
    expect(callFlatApi).toHaveBeenCalledTimes(2);
    expect(callMetadataApi).not.toHaveBeenCalled();
  });

  it('uses the international console label through cached pages while preserving raw JSON names', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValueOnce(identity).mockResolvedValueOnce(
      page([
        bill({
          HashKey: 'a',
          CommodityCode: 'sfm_inferenceglobal_public_intl',
          CommodityName: 'Raw service name',
          LineItemCategory: 'Usage',
          LineItemCategoryName: 'Usage charges',
        }),
        bill({
          HashKey: 'b',
          CommodityCode: 'sfm_inferenceglobal_public_intl',
          CommodityName: 'Second raw name',
          LineItemCategory: 'DifferentBackendCategory',
        }),
      ]),
    );
    const result = await getPaygBreakdown(api, { ...dayOptions, pageSize: 1 });
    expect(JSON.parse(JSON.stringify(result)).items[0].serviceName).toBe('Raw service name');
    const restored: typeof result = JSON.parse(JSON.stringify(result));
    expect(restored.items[0]).toMatchObject({
      serviceName: 'Raw service name',
      serviceDisplayName: 'Foundation Model Inference',
      feeType: 'Usage',
      feeTypeName: 'Usage charges',
    });
    expect(buildBillingPaygBreakdownViewModel(restored, 'day').rows[0]![1]).toBe(
      'Foundation Model Inference',
    );
    expect(buildBillingPaygBreakdownViewModel(result, 'day').rows[0]![1]).toBe(
      'Foundation Model Inference',
    );
    const second = await loadBillingPaygPage(result, 2, 1);
    expect(buildBillingPaygBreakdownViewModel(second, 'day').rows[0]![1]).toBe(
      'Foundation Model Inference',
    );
    expect(JSON.parse(JSON.stringify(second)).items[0].serviceName).toBe('Second raw name');
    expect(second.items[0]).toMatchObject({
      serviceName: 'Second raw name',
      serviceDisplayName: 'Foundation Model Inference',
      feeType: 'DifferentBackendCategory',
      feeTypeName: null,
    });
    expect(
      buildBillingPaygBreakdownViewModel(await loadBillingPaygPage(second, 1, 1), 'day')
        .rows[0]![1],
    ).toBe('Foundation Model Inference');
    expect(callFlatApi).toHaveBeenCalledTimes(3);
  });
  it('cancels pending directory lookup without querying bills', async () => {
    const { api, callFlatApi } = makeApi();
    const controller = new AbortController();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : new Promise(() => {}),
    );
    const result = getPaygBreakdown(api, {
      ...dayOptions,
      service: 'Runtime Service',
      signal: controller.signal,
    });
    const stopped = expect(result).rejects.toMatchObject({ code: 'INTERRUPTED', exitCode: 130 });
    await vi.advanceTimersByTimeAsync(0);
    expect(callFlatApi).toHaveBeenCalledTimes(2);
    controller.abort();
    await stopped;
    expect(callFlatApi.mock.calls[1]![0].signal?.aborted).toBe(true);
    expect(callFlatApi).toHaveBeenCalledTimes(2);
  });

  it('shares the original deadline across identity, directory and bill collection', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'MaasListConsumeSummary') return new Promise(() => {});
      await new Promise((resolve) => setTimeout(resolve, 10000));
      return action === 'QueryAccountBaseInfoApi'
        ? identity
        : { Data: [{ Code: 'runtime-code', Name: 'Runtime Service' }] };
    });
    const result = getPaygBreakdown(api, { ...dayOptions, service: 'Runtime Service' });
    const stopped = expect(result).rejects.toMatchObject({ code: 'NETWORK_ERROR', exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30000);
    await stopped;
    expect(callFlatApi).toHaveBeenCalledTimes(3);
    expect(callFlatApi.mock.calls[2]![0].signal?.aborted).toBe(true);
  });
  it.each([
    ['Foundation Model Inference', 'sfm_inferenceglobal_public_intl'],
    ['aUdIo MoDeL', 'sfm_inferenceQwenAudio_public_intl'],
    ['sfm_training_public_intl', 'sfm_training_public_intl'],
  ])(
    'resolves the confirmed international name %s only when its code is listed',
    async (service, code) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity
          : action === 'MaasConsumeSummaryDimensionValues'
            ? { Data: [{ Code: code, Name: 'Available service' }] }
            : page([bill({ CommodityCode: code })]),
      );
      await getPaygBreakdown(api, { ...dayOptions, service });
      expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(callFlatApi.mock.calls[2]![0].params).toMatchObject({ CommodityCodes: [code] });
    },
  );

  it.each([
    ['Runtime Service', 'runtime-service'],
    ['rUnTiMe', 'compact-service'],
    ['shared-code', 'shared-code'],
    ['new+code,part:2', 'new+code,part:2'],
  ])('validates %s and gives exact directory codes priority over names', async (service, code) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'MaasConsumeSummaryDimensionValues')
        return {
          Code: 'Success',
          Data: [
            { Value: 'runtime-service', Code: 'ignored-code', Name: 'Runtime Service' },
            { Code: 'runtime-service', Name: 'RUNTIME SERVICE' },
            { Code: 'compact-service', Name: 'Runtime' },
            { Code: 'shared-code', Name: 'Other Service' },
            { Code: 'other-code', Name: 'shared-code' },
            { Code: 'new+code,part:2', Name: 'Future service' },
          ],
        };
      return page([bill({ CommodityCode: code })]);
    });
    const result = await getPaygBreakdown(api, { ...dayOptions, service });
    expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
      'QueryAccountBaseInfoApi',
      'MaasConsumeSummaryDimensionValues',
      'MaasListConsumeSummary',
    ]);
    expect(callFlatApi.mock.calls[1]![0].params).toEqual({
      Nbid: '2688801000001',
      DimField: 'COMMODITY_CODE',
      ChargeTypes: ['postpaid'],
    });
    expect(callFlatApi.mock.calls[2]![0].params).toMatchObject({
      Nbid: '2688801000001',
      CommodityCodes: [code],
      CommodityCodeFilter: 'IN',
    });
    expect(result.items[0]?.pretaxPayableAmount).toBe('1.20');
    expect(result).not.toHaveProperty('totals');
    await loadBillingPaygPage(result, 2, 1);
    expect(callFlatApi).toHaveBeenCalledTimes(4);
  });

  it('deduplicates aliases, dynamic names and repeated codes before the bill request', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'MaasConsumeSummaryDimensionValues')
        return {
          Data: [
            { Code: 'runtime-code', Name: 'Runtime Service' },
            { Code: 'sfm_training_public_intl', Name: 'Model Training' },
          ],
        };
      return page([]);
    });
    await getPaygBreakdown(api, {
      ...dayOptions,
      service: ['Model Training', 'sfm_training_public_intl', 'Runtime Service', 'runtime-code'],
    });
    expect(callFlatApi.mock.calls[2]![0].params?.CommodityCodes).toEqual([
      'sfm_training_public_intl',
      'runtime-code',
    ]);
  });

  it.each(['Duplicate Name', 'Unknown Name'])(
    'rejects %s with discovery guidance before querying bills',
    async (service) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity
          : {
              Data: [
                { Code: 'code-a', Name: 'Duplicate Name' },
                { Code: 'code-b', Name: 'Duplicate Name' },
              ],
            },
      );
      await expect(getPaygBreakdown(api, { ...dayOptions, service })).rejects.toMatchObject({
        exitCode: 4,
        code: 'INVALID_ARGUMENT',
        hint: expect.stringContaining('code-a'),
      });
      expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it.each(['', ' Runtime', 'Runtime ', '\t'])(
    'rejects malformed local input %j before identity',
    async (service) => {
      const { api, callFlatApi } = makeApi();
      await expect(getPaygBreakdown(api, { ...dayOptions, service })).rejects.toMatchObject({
        exitCode: 4,
      });
      expect(callFlatApi).not.toHaveBeenCalled();
    },
  );

  it.each([{ Success: false, Data: [] }, { Code: 'invalid', Data: [] }, { Data: null }])(
    'fails closed when the service directory cannot be verified: %j',
    async (directory) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi' ? identity : directory,
      );
      await expect(
        getPaygBreakdown(api, { ...dayOptions, service: 'Runtime' }),
      ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
      expect(callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it('still rejects bill rows that do not match the resolved exact service code', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'MaasConsumeSummaryDimensionValues')
        return { Data: [{ Code: 'runtime-code', Name: 'Runtime Service' }] };
      return page([bill({ CommodityCode: 'other-code' })]);
    });
    await expect(
      getPaygBreakdown(api, { ...dayOptions, service: 'Runtime Service' }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });
});

describe('Exact PAYG API Key filters', () => {
  it('sends historical and unlisted keys directly, independently of current metadata', async () => {
    const { api, callFlatApi, callMetadataApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      expect(action).toBe('MaasListConsumeSummary');
      expect(params?.ApiKeyIds).toEqual(['deleted-key', 'unlisted-key']);
      return page([bill({ ApiKeyId: 'deleted-key', RegionCode: 'ap-southeast-1' })]);
    });
    callMetadataApi.mockResolvedValue({
      items: [{ id: 'current-key', description: 'Current key', apiKey: 'private-current-key' }],
      total: 1,
    });
    const result = await getPaygBreakdown(api, {
      ...dayOptions,
      apiKeyId: ['deleted-key', 'unlisted-key', 'deleted-key'],
    });
    expect(result).toMatchObject({
      collectionCompleteness: 'page',
      pagination: { totalCount: 1 },
      items: [
        {
          apiKeyId: 'deleted-key',
          apiKeyDescription: null,
          pretaxPayableAmount: '1.20',
          payableAmount: null,
        },
      ],
    });
    expect(callFlatApi).toHaveBeenCalledTimes(2);
    expect(callMetadataApi).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('private-current-key');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('Historical API Key discovery trusts only complete regional directories', () => {
  function setup() {
    const mocked = makeApi();
    mocked.callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      expect(action).toBe('MaasConsumeSummaryDimensionValues');
      expect(params).toEqual({
        DimField: 'API_KEY_ID',
        ChargeTypes: ['postpaid'],
        Nbid: '2688801000001',
      });
      return { Data: [{ Value: '42', Name: 'Historical key' }] };
    });
    return mocked;
  }

  it('adds a description only after the complete directory is verified and preserves historical values', async () => {
    const { api, callFlatApi, callMetadataApi } = setup();
    callMetadataApi.mockImplementation(async ({ region, data }) => {
      if (region !== 'ap-southeast-1') return { items: [], total: 0 };
      return {
        items:
          data.pageNo === 1
            ? Array.from({ length: 100 }, (_, index) => ({
                id: String(index),
                description: 'Mock trusted description',
                apiKey: 'mock-sensitive-key',
              }))
            : [{ id: 'tail', description: 'Mock trusted description' }],
        total: 101,
      };
    });
    const result = await getBillingApiKeyFilterOptions(api);
    expect(result).toEqual({
      items: [
        {
          code: '42',
          name: 'Historical key',
          description: 'Mock trusted description',
        },
      ],
    });
    expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
      'QueryAccountBaseInfoApi',
      'MaasConsumeSummaryDimensionValues',
    ]);
    expect(callMetadataApi).toHaveBeenCalledWith(
      expect.objectContaining({ data: { pageNo: 2, pageSize: 100 } }),
    );
    expect(JSON.stringify(result)).not.toContain('mock-sensitive-key');
  });

  it('does not expose partial descriptions when fifty shared name requests cannot cover 5100 keys per region', async () => {
    const { api, callFlatApi, callMetadataApi } = setup();
    callMetadataApi.mockImplementation(async ({ region, data }) => {
      const offset = (Number(data.pageNo) - 1) * 100;
      return {
        items: Array.from({ length: 100 }, (_, index) => ({
          id: String(offset + index),
          description: `Mock description ${region} ${offset + index}`,
        })),
        total: 5100,
      };
    });
    const result = await getBillingApiKeyFilterOptions(api);
    expect(result).toEqual({ items: [{ code: '42', name: 'Historical key' }] });
    expect(JSON.stringify(result)).not.toContain('Mock description');
    // Fifty is a ceiling: stopped work may already be reserved but not dispatched.
    const dispatched = callMetadataApi.mock.calls.length;
    expect(dispatched).toBeGreaterThan(0);
    expect(dispatched).toBeLessThanOrEqual(50);
    await Promise.resolve();
    expect(callMetadataApi).toHaveBeenCalledTimes(dispatched);
    expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
      'QueryAccountBaseInfoApi',
      'MaasConsumeSummaryDimensionValues',
    ]);
  });

  it.each(['empty tail with total', 'no new identities'] as const)(
    'preserves historical options without descriptions on an incomplete directory: %s',
    async (failure) => {
      const { api, callMetadataApi } = setup();
      callMetadataApi.mockImplementation(async ({ data }) => ({
        items:
          data.pageNo !== 1 && failure === 'empty tail with total'
            ? []
            : Array.from({ length: 100 }, (_, index) => ({
                id: String(index),
                description:
                  index === 42 ? 'Mock partial description' : `Other page ${data.pageNo}`,
              })),
        total: failure === 'empty tail with total' ? 101 : 1000,
      }));
      const result = await getBillingApiKeyFilterOptions(api);
      expect(result).toEqual({ items: [{ code: '42', name: 'Historical key' }] });
      expect(JSON.stringify(result)).not.toContain('Mock partial description');
      expect(callMetadataApi).toHaveBeenCalledWith(
        expect.objectContaining({ data: { pageNo: 2, pageSize: 100 } }),
      );
      for (const [request] of callMetadataApi.mock.calls)
        expect(request.data.pageNo).toBeLessThan(3);
    },
  );

  it('propagates Ctrl+C 130 rather than returning an empty-description success during discovery', async () => {
    const { api, callMetadataApi } = setup();
    const controller = new AbortController();
    callMetadataApi.mockImplementation(() => new Promise(() => {}));
    const pending = getBillingApiKeyFilterOptions(api, controller.signal);
    const outcome = pending.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(callMetadataApi).toHaveBeenCalled();
    const dispatched = callMetadataApi.mock.calls.length;
    controller.abort();
    await expect(outcome).resolves.toMatchObject({ exitCode: 130 });
    await vi.advanceTimersByTimeAsync(0);
    expect(callMetadataApi).toHaveBeenCalledTimes(dispatched);
    for (const [request] of callMetadataApi.mock.calls) expect(request.signal?.aborted).toBe(true);
  });
});

describe('PAYG raw directory and bill budget', () => {
  it.each([false, true])('stops optional pages on record exhaustion (key=%s)', async (key) => {
    const { api, callFlatApi, callMetadataApi } = makeApi();
    let directorySize = 19_998;
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'MaasConsumeSummaryDimensionValues') {
        return {
          Data: Array.from({ length: directorySize }, () => ({
            Value: 'qwen-plus',
            Name: 'Model',
          })),
        };
      }
      expect(action).toBe('MaasListConsumeSummary');
      return page([
        bill({
          HashKey: 'a',
          LineItemCategory: 'Usage',
          WorkSpaceId: 'workspace',
          WorkSpaceName: 'workspace',
          RegionCode: 'ap-southeast-1',
        }),
        bill({
          HashKey: 'b',
          LineItemCategory: 'Usage',
          WorkSpaceId: 'workspace',
          WorkSpaceName: 'workspace',
          ...(key ? { ApiKeyId: '42' } : {}),
          RegionCode: 'ap-southeast-1',
        }),
      ]);
    });
    callMetadataApi.mockImplementation(async ({ api: metadataApi }) => {
      if (metadataApi === 'zeldaEasy.bailian-dash-workspace.space.listWorkspaces4Agent')
        return {
          data: [
            {
              workspaceId: 'workspace',
              workspaceRegion: 'ap-southeast-1',
              agentName: 'Mock trusted workspace',
            },
            { workspaceId: 'decoy-1', workspaceRegion: 'ap-southeast-1', agentName: 'Decoy 1' },
            { workspaceId: 'decoy-2', workspaceRegion: 'ap-southeast-1', agentName: 'Decoy 2' },
          ],
          totalCount: 3,
          maxResults: 200,
        };
      return { items: [{ id: '42', description: 'Mock trusted key' }], total: 1 };
    });
    const options: BillingPaygOptions = {
      granularity: 'day',
      from: '2026-11-01',
      to: '2026-11-01',
      model: 'qwen-plus',
      pageSize: 1,
    };
    const first = await getPaygBreakdown(api, options, new Date('2026-11-05T08:00:00.000Z'));
    expect.soft(callMetadataApi).toHaveBeenCalledTimes(1);
    const second = await loadBillingPaygPage(first, 2, 1);
    expect.soft(callMetadataApi).toHaveBeenCalledTimes(1);
    const returned = await loadBillingPaygPage(second, 1, 1);
    expect.soft(callMetadataApi).toHaveBeenCalledTimes(1);
    for (const [snapshot, billItemId] of [
      [first, 'a'],
      [second, 'b'],
      [returned, 'a'],
    ] as const) {
      expect.soft(snapshot).toMatchObject({
        items: [
          {
            billItemId,
            workspaceName: 'workspace',
            workspaceDisplayName: null,
            apiKeyDescription: null,
            pretaxPayableAmount: '1.20',
          },
        ],

        pagination: { totalCount: 2, pageSize: 1 },
        collectionCompleteness: 'page',
      });
    }
    expect.soft(callFlatApi).toHaveBeenCalledTimes(4);
    directorySize = 1;
    const independent = await getPaygBreakdown(api, options);
    expect.soft(independent.items[0]).toMatchObject({
      workspaceDisplayName: 'Mock trusted workspace',
      pretaxPayableAmount: '1.20',
    });
    expect.soft(callMetadataApi).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([20_000, 20_001])(
    'uses the shared 20k limit for a single %i-entry directory',
    async (total) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockResolvedValue({
        Data: Array.from({ length: total }, () => ({
          Code: 'historical-key',
          Name: 'Historical key',
        })),
      });
      const ctx = new BillingQueryContext();
      try {
        const pending = loadBillingFilterOptions(api, 'API_KEY_ID', ctx, '2688801000001');
        if (total === 20_001)
          await expect(pending).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
        else {
          const result = await pending;
          expect(result.items).toHaveLength(20_000);
          expect(
            result.items.every(
              (item) => item.code === 'historical-key' && item.name === 'Historical key',
            ),
          ).toBe(true);
          expect(() => ctx.consumeRecords(1)).toThrow();
        }
        expect(callFlatApi).toHaveBeenCalledTimes(1);
      } finally {
        ctx.close();
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['BASE_MODEL', 'API_KEY_ID'] as const)(
    'counts sentinel and duplicate raw entries before projecting %s',
    async (dimension) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockResolvedValue({
        Data: [
          { Code: 'DIMENSION_FILTER_NULL_VALUE', Name: '-' },
          { Code: 'historical', Name: 'Historical value' },
          { Code: 'historical', Name: 'Historical value' },
        ],
      });
      const ctx = new BillingQueryContext();
      try {
        ctx.consumeRecords(19_997);
        await expect(
          loadBillingFilterOptions(api, dimension, ctx, '2688801000001'),
        ).resolves.toEqual({
          items: [
            { code: 'historical', name: 'Historical value' },
            { code: 'historical', name: 'Historical value' },
          ],
        });
        expect(() => ctx.consumeRecords(1)).toThrow();
        expect(callFlatApi).toHaveBeenCalledTimes(1);
        expect(callFlatApi.mock.calls[0][0].params).toEqual({
          DimField: dimension,
          ChargeTypes: ['postpaid'],
          Nbid: '2688801000001',
        });
      } finally {
        ctx.close();
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([19_600, 19_601])(
    'shares 400 raw directory records with %i bill records',
    async (total) => {
      const rows = Array.from({ length: total }, (_, index) =>
        bill({
          HashKey: `raw-${String(index).padStart(5, '0')}`,
          ApiKeyId: 'historical-key',
          ApiKeyDescription: 'inline',
          BaseModel: 'historical-model',
        }),
      );
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action, params }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'MaasConsumeSummaryDimensionValues') {
          expect(params).toEqual({
            DimField: 'BASE_MODEL',
            ChargeTypes: ['postpaid'],
            Nbid: '2688801000001',
          });
          return {
            Data: [
              ...Array.from({ length: 200 }, () => ({
                Code: 'DIMENSION_FILTER_NULL_VALUE',
                Name: '-',
              })),
              ...Array.from({ length: 200 }, () => ({
                Code: 'historical-model',
                Name: 'Historical model',
              })),
            ],
          };
        }
        const offset = (Number(params?.CurrentPage) - 1) * 100;
        const start = Math.floor(offset / 500) * 500;
        return {
          Data: rows.slice(offset, offset + 100),
          TotalCount: total,
          MaxResults: 100,
          PrimaryKeys: rows.slice(start, start + 500).map((_, index) => `address-${start + index}`),
          NextBatchToken: start + 500 < total ? `batch-${start + 500}` : '',
        };
      });
      const pending = collectDay(api, {
        ...dayOptions,
        model: ['historical-model', 'historical-model'],
      });
      if (total === 19_601) {
        await expect(pending).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
      } else {
        const result = await pending;
        expect(result).toHaveLength(19_600);
        expect(result[0]).toMatchObject({
          HashKey: 'raw-00000',
          ApiKeyId: 'historical-key',
          RequireAmount: '1.20',
        });
        expect(result[19_599]).toMatchObject({ HashKey: 'raw-19599', RequireAmount: '1.20' });
        expect(
          callFlatApi.mock.calls.filter(([call]) => call.action === 'MaasListConsumeSummary'),
        ).toHaveLength(196);
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe('Complete PAYG collection and tax projections', () => {
  it('collects all 1103 records across three batches through the shared full collector', async () => {
    const records = Array.from({ length: 1103 }, (_, index) =>
      bill({
        HashKey: `mock-${String(index).padStart(4, '0')}`,
        RequireAmount: '0.10',
      }),
    );
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      const current = Number(params?.CurrentPage);
      const offset = (current - 1) * 100;
      const batch = Math.floor(offset / 500) * 500;
      expect(params).toMatchObject({
        Console: true,
        MaxResults: 100,
        SortName: 'BillingDate',
        SortOrder: 'DESC',
      });
      expect(params).not.toHaveProperty('ZeroFilter');
      expect(params).not.toHaveProperty('NextToken');
      if (batch === 0) expect(params).not.toHaveProperty('NextBatchToken');
      else expect(params?.NextBatchToken).toBe(`batch-${batch}`);
      if (offset % 500 === 0) expect(params).not.toHaveProperty('PrimaryKeys');
      else
        expect(params?.PrimaryKeys).toEqual(
          records.slice(offset, offset + 100).map((row) => `opaque-${row.HashKey}`),
        );
      return {
        Data: records.slice(offset, offset + 100),
        TotalCount: 1103,
        MaxResults: 100,
        PrimaryKeys: records.slice(batch, batch + 500).map((row) => `opaque-${row.HashKey}`),
        NextBatchToken: batch + 500 < 1103 ? `batch-${batch + 500}` : '',
      };
    });
    const result = await collectDay(api);
    expect(callFlatApi).toHaveBeenCalledTimes(13);
    expect(result).toHaveLength(1103);
    expect(result[0]).toMatchObject({ HashKey: 'mock-0000', RequireAmount: '0.10' });
    expect(result[1102]).toMatchObject({ HashKey: 'mock-1102', RequireAmount: '0.10' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('requires every addressed record and ignores an inner-page cursor as a batch cursor', async () => {
    const records = Array.from({ length: 101 }, (_, index) =>
      bill({ HashKey: `mock-inner-${index}` }),
    );
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (params?.CurrentPage === 1)
        return {
          ...page(records.slice(0, 100), 101),
          PrimaryKeys: records.map((_, index) => `opaque-${index}`),
          NextBatchToken: '',
        };
      expect(params).toMatchObject({ CurrentPage: 2, PrimaryKeys: ['opaque-100'] });
      return { ...page([records[100]], 101), NextToken: 'inner-address-cursor' };
    });
    expect(await collectDay(api)).toHaveLength(101);
    expect(callFlatApi).toHaveBeenCalledTimes(3);
    callFlatApi.mockImplementation(async ({ action, params }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : params?.CurrentPage === 1
          ? {
              ...page(records.slice(0, 100), 101),
              PrimaryKeys: records.map((_, index) => `opaque-${index}`),
            }
          : page([], 101),
    );
    await expect(collectDay(api)).rejects.toMatchObject({ exitCode: 1 });
  });
  it('keeps equal bare HashKey and OtsKey values independent without changing public IDs', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : page([
            bill({ HashKey: 'mock-shared-id', RequireAmount: '1.00' }),
            bill({ HashKey: undefined, OtsKey: 'mock-shared-id', RequireAmount: '2.00' }),
          ]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items).toHaveLength(2);
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ billItemId: 'mock-shared-id', pretaxPayableAmount: '1.00' }),
        expect.objectContaining({ billItemId: 'mock-shared-id', pretaxPayableAmount: '2.00' }),
      ]),
    );
    expect(result.items.map((item) => item.pretaxPayableAmount)).toEqual(['1.00', '2.00']);
    expect(result).not.toHaveProperty('totals');
  });

  it.each(['day', 'month'] as const)(
    'keeps unknown currencies separate in %s results',
    async (granularity) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity
          : page([
              bill({ HashKey: 'mock-known', RequireAmount: '1.00' }),
              bill({ HashKey: 'mock-shared-id', Currency: undefined, RequireAmount: '2.00' }),
              bill({
                HashKey: undefined,
                OtsKey: 'mock-shared-id',
                Currency: undefined,
                RequireAmount: '3.00',
              }),
            ]),
      );
      const options: BillingPaygOptions =
        granularity === 'day'
          ? { ...dayOptions, pageSize: 1 }
          : { granularity: 'month', from: '2026-11', to: '2026-11', pageSize: 1 };
      const result = await getPaygBreakdown(api, options);
      expect(result.pagination.totalCount).toBe(3);
      expect(result.items).toHaveLength(1);
      expect(result.collectionCompleteness).toBe(granularity === 'month' ? 'complete' : 'page');
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      const full = await loadBillingPaygPage(result, 1, 100);
      expect(full.items).toHaveLength(3);
      expect(full.items[0]).toMatchObject({ currency: 'USD', pretaxPayableAmount: '1.00' });
      expect(full.items.filter((item) => item.currency === null)).toEqual([
        expect.objectContaining({
          currency: null,
          pretaxPayableAmount: null,
          taxAmount: null,
          payableAmount: null,
        }),
        expect.objectContaining({
          currency: null,
          pretaxPayableAmount: null,
          taxAmount: null,
          payableAmount: null,
        }),
      ]);
    },
  );

  it('reuses the caller validation timestamp when authentication crosses the UTC month boundary', async () => {
    const validationTime = new Date('2026-10-31T23:59:59.000Z');
    const { api, callFlatApi } = makeApi();
    vi.setSystemTime(new Date('2026-11-01T00:00:01.000Z'));
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : page([]),
    );
    const result = await getPaygBreakdown(
      api,
      { granularity: 'month', from: '2025-11', to: '2026-10' },
      validationTime,
    );
    expect(result.period).toEqual({ from: '2025-11', to: '2026-10' });
    expect(callFlatApi).toHaveBeenCalledTimes(13);
    expect(callFlatApi.mock.calls[1]![0].params?.BillingMonth).toBe('2025-11');
    expect(callFlatApi.mock.calls[12]![0].params?.BillingMonth).toBe('2026-10');
  });
  it('keeps immutable scope and batch cursors in the shared full collector', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      return params?.NextBatchToken === 'mock-next'
        ? page([bill({ HashKey: 'mock-bill-002', RequireAmount: '0.20' })], 2)
        : page([bill({ RequireAmount: '0.10' })], 2, 'mock-next');
    });
    const result = await collectDay(api);
    expect(result).toHaveLength(2);
    expect(result).toMatchObject([
      { HashKey: 'mock-bill-001', RequireAmount: '0.10' },
      { HashKey: 'mock-bill-002', RequireAmount: '0.20' },
    ]);
    const first = callFlatApi.mock.calls[1]![0];
    const second = callFlatApi.mock.calls[2]![0];
    expect(first.params).toMatchObject({
      Nbid: '2688801000001',
      ChargeTypes: ['postpaid'],
      Console: true,
      MaxResults: 100,
      StartBillingDate: '2026-11-01',
      EndBillingDate: '2026-11-05',
    });
    expect(first.params).not.toHaveProperty('ZeroFilter');
    expect(first.params).toHaveProperty('CurrentPage', 1);
    expect(second.params).toEqual({ ...first.params, CurrentPage: 6, NextBatchToken: 'mock-next' });
    expect(callFlatApi).toHaveBeenCalledTimes(3);
  });

  it('retains independent tax records without inventing tax associations or adding tax twice', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : page([
            bill({ RequireAmount: '10.10', ListPrice: '12.00' }),
            bill({
              HashKey: 'mock-tax-001',
              LineItemCategory: 'TaxFee',
              RequireAmount: '0.80',
              BaseModel: undefined,
              BillQuantity: undefined,
              ListPrice: undefined,
              SavingPlanDeductListPrice: undefined,
              PromotionAmount: undefined,
              CouponAmount: undefined,
            }),
          ]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    const consumption = result.items.find(
      (item) => 'billItemId' in item && item.billItemId === 'mock-bill-001',
    );
    const tax = result.items.find(
      (item) => 'billItemId' in item && item.billItemId === 'mock-tax-001',
    );
    expect(consumption).toMatchObject({
      pretaxPayableAmount: '10.10',
      taxAmount: null,
      payableAmount: null,
    });
    expect(tax).toMatchObject({
      pretaxPayableAmount: null,
      taxAmount: '0.80',
      payableAmount: null,
      usageQuantity: null,
      listPrice: null,
    });
    expect(consumption).toMatchObject({ listPrice: '12.00' });
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('groups monthly consumption by BaseModel alone while keeping unassociated tax independent', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : page([
            bill({ CommodityCode: 'mock_service_a', RequireAmount: '0.10' }),
            bill({
              HashKey: 'mock-bill-002',
              CommodityCode: 'mock_service_b',
              ModelName: 'Other custom name',
              RequireAmount: '0.20',
            }),
          ]),
    );
    const result = await getPaygBreakdown(api, {
      granularity: 'month',
      from: '2026-11',
      to: '2026-11',
    });
    expect(result.items).toEqual([
      {
        billingMonth: '2026-11',
        model: 'qwen-plus',
        currency: 'USD',
        pretaxPayableAmount: '0.30',
        taxAmount: null,
        payableAmount: null,
      },
    ]);
  });

  it('preserves actual production steps, model identity, and explicitly supplied filter parameters', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'MaasConsumeSummaryDimensionValues'
          ? {
              Data: [
                {
                  Code:
                    params?.DimField === 'COMMODITY_CODE'
                      ? 'mock_service'
                      : params?.DimField === 'BASE_MODEL'
                        ? 'qwen-plus'
                        : 'mock-key',
                  Name: 'Available filter',
                },
              ],
            }
          : page([
              bill({
                WorkSpaceId: 'mock-workspace',
                ApiKeyId: 'mock-key',
                ApiKeyDescription: 'Mock key description',
                CommodityCode: 'mock_service',
                MaasTypeName: 'Deployment',
                JobId: 'mock-job',
              }),
            ]),
    );
    const result = await getPaygBreakdown(api, {
      ...dayOptions,
      service: 'mock_service',
      model: 'qwen-plus',
      workspaceId: 'mock-workspace',
      apiKeyId: 'mock-key',
    });
    expect(result.items[0]).toMatchObject({
      model: 'qwen-plus',
      productionSteps: 'Deployment',
      apiKeyId: 'mock-key',
      apiKeyDescription: 'Mock key description',
    });
    expect(
      callFlatApi.mock.calls.find(([call]) => call.action === 'MaasListConsumeSummary')?.[0].params,
    ).toMatchObject({
      CommodityCodes: ['mock_service'],
      CommodityCodeFilter: 'IN',
      BaseModels: ['qwen-plus'],
      WorkSpaceIds: ['mock-workspace'],
      ApiKeyIds: ['mock-key'],
    });
  });

  it('preserves negative charge and tax values and genuine zero usage with a nonzero charge', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : page([
            bill({ BillQuantity: 0, RequireAmount: '-1.25' }),
            bill({ HashKey: 'mock-tax-001', LineItemCategory: 'TaxFee', RequireAmount: '-0.25' }),
          ]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.pagination.totalCount).toBe(2);
    expect(
      result.items.find((item) => 'billItemId' in item && item.billItemId === 'mock-bill-001'),
    ).toMatchObject({ usageQuantity: 0, pretaxPayableAmount: '-1.25' });
    expect(result.items[1]).toMatchObject({
      pretaxPayableAmount: null,
      taxAmount: '-0.25',
      payableAmount: null,
    });
    expect(result).not.toHaveProperty('totals');
  });

  it('retains a genuine zero-use zero-charge record in the complete snapshot', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : page([bill({ BillQuantity: 0, RequireAmount: '0.00' })]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ usageQuantity: 0, pretaxPayableAmount: '0.00' });
    expect(result).not.toHaveProperty('totals');
    expect(result.pagination).toMatchObject({ totalCount: 1, hasMore: false });
  });

  it('leaves missing currency and every related amount unknown', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : page([bill({ Currency: undefined })]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items[0]).toMatchObject({
      currency: null,
      pretaxPayableAmount: null,
      taxAmount: null,
      payableAmount: null,
      listPrice: null,
    });
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('preserves an independent tax row when another pretax amount is unknown', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : page([
            bill({ RequireAmount: '' }),
            bill({ HashKey: 'mock-tax-001', LineItemCategory: 'TaxFee', RequireAmount: '0.25' }),
          ]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items).toMatchObject([
      { pretaxPayableAmount: null, taxAmount: null, payableAmount: null },
      { pretaxPayableAmount: null, taxAmount: '0.25', payableAmount: null },
    ]);
    expect(result).not.toHaveProperty('totals');
  });

  it('keeps an unclassified bill unknown without altering independent tax rows', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : page([
            bill({ HashKey: 'mock-tax-001', LineItemCategory: 'TaxFee', RequireAmount: '5.00' }),
            bill({
              HashKey: 'mock-unclassified-001',
              LineItemCategory: undefined,
              RequireAmount: '10.00',
            }),
          ]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.collectionCompleteness).toBe('page');
    expect(result.pagination.totalCount).toBe(2);
    expect(
      result.items.find((item) => 'billItemId' in item && item.billItemId === 'mock-tax-001'),
    ).toMatchObject({ taxAmount: '5.00' });
    expect(result.items[1]).toMatchObject({
      currency: 'USD',
      pretaxPayableAmount: null,
      taxAmount: null,
      payableAmount: null,
    });
    expect(result).not.toHaveProperty('totals');
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it.each([
    { field: 'Code', value: 'AUTH_REQUIRED', code: 'AUTH_REQUIRED', exitCode: 2 },
    { field: 'code', value: 'AUTH_REQUIRED', code: 'AUTH_REQUIRED', exitCode: 2 },
    { field: 'Code', value: 'BailianGateway.Login.NotLogined', code: 'AUTH_REQUIRED', exitCode: 2 },
    { field: 'Code', value: 401, code: 'PROTOCOL_ERROR', exitCode: 1 },
    { field: 'code', value: '401', code: 'PROTOCOL_ERROR', exitCode: 1 },
    { field: 'Code', value: 'MockBusinessFailure', code: 'PROTOCOL_ERROR', exitCode: 1 },
    { field: 'code', value: 'MockBusinessFailure', code: 'PROTOCOL_ERROR', exitCode: 1 },
  ])(
    'rejects an explicit business failure despite a successful normalized envelope: $field/$value',
    async ({ field, value, code, exitCode }) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity
          : { Success: true, ...page([]), [field]: value },
      );
      await expect(getPaygBreakdown(api, dayOptions)).rejects.toMatchObject({ code, exitCode });
      expect(callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it('accepts a successful normalized envelope containing a genuine empty collection', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : { Success: true, ...page([]) },
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items).toEqual([]);
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
    expect(result.collectionCompleteness).toBe('page');
    expect(result.pagination).toEqual({ page: 1, pageSize: 20, totalCount: 0, hasMore: false });
  });

  it.each([
    { Console: false },
    { NextBatchToken: 123 },
    { PrimaryKeys: ['repeated', 'repeated'] },
    { CurrentPage: 2 },
    { NextToken: 'legacy-cursor' },
  ])('rejects contradictory or invalid batch metadata %j', async (metadata) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : { ...page([bill()]), ...metadata },
    );
    await expect(getPaygBreakdown(api, dayOptions)).rejects.toMatchObject({ exitCode: 1 });
  });

  it('rejects a drifting total and conflicting stable bill IDs across pages', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : params?.NextBatchToken
          ? page([bill({ HashKey: 'mock-bill-002' })], 3)
          : page([bill()], 2, 'mock-next'),
    );
    await expect(collectDay(api)).rejects.toMatchObject({ exitCode: 1 });
    callFlatApi.mockImplementation(async ({ action, params }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : params?.NextBatchToken
          ? page([bill({ RequireAmount: '999.00' })], 2)
          : page([bill()], 2, 'mock-next'),
    );
    await expect(collectDay(api)).rejects.toMatchObject({ exitCode: 1 });
  });

  it('rejects repeated cursors and a missing page instead of returning partial successful totals', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : params?.NextBatchToken
          ? page([bill({ HashKey: 'mock-bill-002' })], 3, 'mock-next')
          : page([bill()], 3, 'mock-next'),
    );
    await expect(collectDay(api)).rejects.toMatchObject({ exitCode: 1 });
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : page([bill()], 2),
    );
    await expect(collectDay(api)).rejects.toMatchObject({ exitCode: 1 });
  });

  it('rejects records that escape a requested model scope', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'MaasConsumeSummaryDimensionValues'
          ? { Data: [{ Code: 'qwen-plus', Name: 'Qwen Plus' }] }
          : page([bill({ BaseModel: 'qwen-max' })]),
    );
    await expect(
      getPaygBreakdown(api, { ...dayOptions, model: 'qwen-plus' }),
    ).rejects.toMatchObject({ exitCode: 1 });
    expect(
      callFlatApi.mock.calls.filter(([call]) => call.action === 'MaasListConsumeSummary'),
    ).toHaveLength(1);
  });

  it('exposes the real collection entry and stable billing identifiers', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : page([bill()]),
    );
    const context = new BillingQueryContext();
    const raw = await collectBillingPaygRows(api, context, validateBillingPaygOptions(dayOptions));
    expect(raw).toEqual([bill()]);
    expect(billingPaygBillId(raw[0]!)).toBe('mock-bill-001');
    context.close();
  });

  it('distinguishes identity namespaces without changing public bill IDs', () => {
    const hash = bill({ HashKey: 'same' });
    const ots = bill({ HashKey: undefined, OtsKey: 'same' });
    expect(billingPaygBillId(hash)).toBe('same');
    expect(billingPaygBillId(ots)).toBe('same');
    expect(billingPaygBillIdentity(hash)).toBe('hash:same');
    expect(billingPaygBillIdentity(ots)).toBe('ots:same');
  });

  it('preserves backend order for equal dates and identical public IDs across loaded pages', async () => {
    const { api, callFlatApi } = makeApi();
    const rows = [
      bill({ HashKey: 'same', RequireAmount: '1.00' }),
      bill({ HashKey: undefined, OtsKey: 'same', RequireAmount: '2.00' }),
      bill({ HashKey: 'a', RequireAmount: '3.00' }),
      bill({ HashKey: 'z', RequireAmount: '4.00' }),
      bill({ HashKey: 'older', BillingDate: '2026-10-31', RequireAmount: '5.00' }),
    ];
    const query = { ...dayOptions, from: '2026-10-31', pageSize: 2 };
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : page(rows),
    );
    const forward = await getPaygBreakdown(api, query);
    const expectedPages = [
      [
        ['same', '1.00'],
        ['same', '2.00'],
      ],
      [
        ['a', '3.00'],
        ['z', '4.00'],
      ],
      [['older', '5.00']],
    ];
    for (let pageNumber = 1; pageNumber <= 3; pageNumber++) {
      const result = await loadBillingPaygPage(forward, pageNumber, 2);
      expect(
        result.items.map((item) => [
          'billItemId' in item ? item.billItemId : null,
          item.pretaxPayableAmount,
        ]),
      ).toEqual(expectedPages[pageNumber - 1]);
      expect(result.pagination).toEqual({
        page: pageNumber,
        pageSize: 2,
        totalCount: 5,
        hasMore: pageNumber < 3,
      });
      expect(result).not.toHaveProperty('totals');
      expect(result.collectionCompleteness).toBe('page');
    }
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : page([rows[3]!, rows[2]!, rows[1]!, rows[0]!, rows[4]!]),
    );
    const reversed = await getPaygBreakdown(api, query);
    expect(reversed.items.map((item) => item.pretaxPayableAmount)).toEqual(['4.00', '3.00']);
  });

  it('uses one command deadline and ignores late external completion', async () => {
    const { api, callFlatApi } = makeApi();
    let finish: (value: unknown) => void = () => {};
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : new Promise<unknown>((resolve) => {
            finish = resolve;
          }),
    );
    const pending = getPaygBreakdown(api, dayOptions);
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30_001);
    await assertion;
    finish(page([bill()]));
  });

  it('cancels before any account or collection request when the caller already stopped', async () => {
    const { api, callFlatApi } = makeApi();
    const controller = new AbortController();
    controller.abort();
    await expect(
      getPaygBreakdown(api, { ...dayOptions, signal: controller.signal }),
    ).rejects.toMatchObject({ exitCode: 130 });
    expect(callFlatApi).not.toHaveBeenCalled();
  });

  it.each([
    { TotalCount: 1, MaxResults: 100 },
    { Data: [bill()], TotalCount: 1, MaxResults: 0 },
  ])('rejects missing data or an incompatible transfer page size %j', async (response) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : response,
    );
    await expect(getPaygBreakdown(api, dayOptions)).rejects.toMatchObject({ exitCode: 1 });
  });

  it('rejects a transfer capacity that differs from the requested batch page size', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : { ...page([bill()]), MaxResults: 99 },
    );
    await expect(getPaygBreakdown(api, dayOptions)).rejects.toMatchObject({ exitCode: 1 });
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : { ...page([bill(), bill({ HashKey: 'mock-bill-002' })]), MaxResults: 1 },
    );
    await expect(getPaygBreakdown(api, dayOptions)).rejects.toMatchObject({ exitCode: 1 });
  });
  it('associates stable HashKey and OtsKey aliases across pages without counting one bill twice', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      return params?.NextBatchToken
        ? page(
            [
              bill({ HashKey: undefined, OtsKey: 'mock-ots-001' }),
              bill({ HashKey: 'mock-bill-002' }),
            ],
            2,
          )
        : page([bill({ OtsKey: 'mock-ots-001' })], 2, 'mock-next');
    });
    const result = await collectDay(api);
    expect(result).toHaveLength(2);
    expect(result).toMatchObject([
      { HashKey: 'mock-bill-001', OtsKey: 'mock-ots-001', RequireAmount: '1.20' },
      { HashKey: 'mock-bill-002', RequireAmount: '1.20' },
    ]);
  });

  it('rejects conflicting content associated through a stable OtsKey alias', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : params?.NextBatchToken
          ? page([bill({ HashKey: undefined, OtsKey: 'mock-ots-001', RequireAmount: '999.00' })], 2)
          : page([bill({ OtsKey: 'mock-ots-001' })], 2, 'mock-next'),
    );
    await expect(collectDay(api)).rejects.toMatchObject({ exitCode: 1 });
  });

  it('stops later page dispatch after cancellation even when the first transport completes late', async () => {
    const { api, callFlatApi } = makeApi();
    const controller = new AbortController();
    let finish: (value: unknown) => void = () => {};
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : new Promise<unknown>((resolve) => {
            finish = resolve;
          }),
    );
    const pending = getPaygBreakdown(api, { ...dayOptions, signal: controller.signal });
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    await vi.advanceTimersByTimeAsync(0);
    expect(callFlatApi).toHaveBeenCalledTimes(2);
    controller.abort();
    await assertion;
    finish(page([bill()], 2, 'mock-next'));
    await vi.advanceTimersByTimeAsync(0);
    expect(callFlatApi).toHaveBeenCalledTimes(2);
  });
});

describe('PAYG display metadata from the shared response', () => {
  it('projects names without extra calls and keeps month metadata across aggregation and paging', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValueOnce(identity).mockResolvedValueOnce(
      page([
        bill({
          CommodityName: 'Shared Service',
          ProductName: 'Fallback',
          BillingItemName: 'Input Tokens',
          RegionName: 'Singapore',
          ApiKeyDescription: 'Known key',
        }),
        bill({
          HashKey: 'other',
          CommodityCode: 'shared-code',
          BillingItemCode: 'InputCode',
          RegionName: 'Singapore',
        }),
      ]),
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.region).toBe('Singapore');
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          serviceName: 'Shared Service',
          usageType: 'Input Tokens',
          apiKeyDescription: 'Known key',
          payableAmount: null,
        }),
        expect.objectContaining({ serviceName: 'shared-code', usageType: 'InputCode' }),
      ]),
    );
    expect(callFlatApi).toHaveBeenCalledTimes(2);
    expect((await loadBillingPaygPage(result, 2, 1)).region).toBe('Singapore');
    callFlatApi
      .mockResolvedValueOnce(identity)
      .mockResolvedValueOnce(
        page([
          bill({ RegionName: 'Singapore' }),
          bill({ HashKey: 'second', RegionName: 'Singapore' }),
        ]),
      );
    const monthly = await getPaygBreakdown(api, { granularity: 'month' });
    expect(monthly.region).toBe('Singapore');
    expect(monthly.items).toHaveLength(1);
    expect(monthly.items[0]).toMatchObject({ model: 'qwen-plus', payableAmount: null });
    expect(Object.hasOwn(monthly.items[0]!, 'serviceDisplayName')).toBe(false);
    expect(Object.hasOwn(monthly.items[0]!, 'feeTypeName')).toBe(false);
  });
  it.each([undefined, 'Other Region'])(
    'does not invent a region when response values disagree: %s',
    async (region) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi
        .mockResolvedValueOnce(identity)
        .mockResolvedValueOnce(
          page([
            bill({ RegionName: 'Singapore' }),
            bill({ HashKey: 'different', RegionName: region }),
          ]),
        );
      expect((await getPaygBreakdown(api, dayOptions)).region).toBeNull();
    },
  );
});

describe('PAYG workspace display names from the console directory', () => {
  const workspaceApi = 'zeldaEasy.bailian-dash-workspace.space.listWorkspaces4Agent';
  const workspaceId = 'mock-us-workspace';
  function setup(rows: Record<string, unknown>[]) {
    const mocked = makeApi();
    mocked.callFlatApi.mockResolvedValueOnce(identity).mockResolvedValueOnce(page(rows));
    return mocked;
  }
  const workspaceBill = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
    bill({
      WorkSpaceId: workspaceId,
      WorkSpaceName: workspaceId,
      RegionCode: 'us-east-1',
      ...overrides,
    });
  const workspace = (overrides: Record<string, unknown> = {}) => ({
    workspaceId,
    workspaceRegion: 'us-east-1',
    agentName: '默认业务空间',
    ...overrides,
  });

  it('matches the exact region and ID, preserves raw JSON and reuses names across display pages', async () => {
    const { api, callEnvelopeApi } = setup([
      workspaceBill({ HashKey: 'a-id' }),
      workspaceBill({ HashKey: 'b-missing', WorkSpaceName: undefined }),
      workspaceBill({
        HashKey: 'c-wrong-region',
        WorkSpaceId: 'wrong-region',
        WorkSpaceName: 'wrong-region',
      }),
      workspaceBill({ HashKey: 'd-no-region', RegionCode: undefined }),
      workspaceBill({ HashKey: 'e-known', WorkSpaceName: 'Bill workspace name' }),
      workspaceBill({ HashKey: 'f-singapore', RegionCode: 'ap-southeast-1' }),
    ]);
    callEnvelopeApi.mockImplementation(async ({ region }) => ({
      data:
        region === 'us-east-1'
          ? [
              workspace({ workspaceRegion: 'ap-southeast-1', agentName: 'Wrong-region decoy' }),
              workspace(),
              workspace({
                workspaceId: 'wrong-region',
                workspaceRegion: 'ap-southeast-1',
                agentName: 'Wrong workspace',
              }),
            ]
          : [workspace({ workspaceRegion: 'ap-southeast-1', agentName: 'Singapore workspace' })],
      maxResults: 200,
      totalCount: region === 'us-east-1' ? 3 : 1,
    }));
    const first = await getPaygBreakdown(api, { ...dayOptions, pageSize: 1 });
    expect(first.items[0]).toMatchObject({
      workspaceName: workspaceId,
      workspaceDisplayName: '默认业务空间',
    });
    expect(callEnvelopeApi).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(31_000);
    const complete = await loadBillingPaygPage(first, 1, 100);
    expect(complete.items).toMatchObject([
      { workspaceName: workspaceId, workspaceDisplayName: '默认业务空间' },
      { workspaceDisplayName: '默认业务空间' },
      { workspaceName: 'wrong-region', workspaceDisplayName: null },
      { workspaceName: workspaceId, workspaceDisplayName: null },
      { workspaceName: 'Bill workspace name', workspaceDisplayName: 'Bill workspace name' },
      { workspaceName: workspaceId, workspaceDisplayName: 'Singapore workspace' },
    ]);
    const second = await loadBillingPaygPage(first, 2, 1);
    const serialized = JSON.stringify(second);
    const restored: typeof second = JSON.parse(serialized);
    expect(buildBillingPaygBreakdownViewModel(restored, 'day').rows[0]![7]).toBe('默认业务空间');
    expect((await loadBillingPaygPage(second, 1, 1)).items[0]).toMatchObject({
      workspaceName: workspaceId,
      workspaceDisplayName: '默认业务空间',
    });
    expect(JSON.stringify(restored)).toBe(serialized);
    expect(callEnvelopeApi).toHaveBeenCalledTimes(2);
    for (const region of ['us-east-1', 'ap-southeast-1']) {
      expect(callEnvelopeApi).toHaveBeenCalledWith({
        api: workspaceApi,
        region,
        data: { pageNo: 1, pageSize: 200 },
        signal: expect.any(AbortSignal),
      });
    }
  });

  it('rejects conflicting exact names and ignores unconfirmed name aliases and default flags', async () => {
    const { api, callEnvelopeApi } = setup([
      workspaceBill({ HashKey: 'a-conflict' }),
      workspaceBill({ HashKey: 'b-alias', WorkSpaceId: 'alias-only', WorkSpaceName: 'alias-only' }),
      workspaceBill({ HashKey: 'c-still-id', WorkSpaceId: 'still-id', WorkSpaceName: 'still-id' }),
    ]);
    callEnvelopeApi.mockResolvedValue({
      data: [
        workspace(),
        workspace({ agentName: 'Conflicting name' }),
        workspace({
          workspaceId: 'alias-only',
          agentName: ' ',
          name: 'Decoy name',
          workspaceName: 'Decoy workspace',
          defaultAgent: true,
        }),
        workspace({ workspaceId: 'still-id', agentName: 'still-id' }),
      ],
      maxResults: 200,
      totalCount: 4,
    });
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items).toMatchObject([
      { workspaceName: workspaceId, workspaceDisplayName: null },
      { workspaceName: 'alias-only', workspaceDisplayName: null },
      { workspaceName: 'still-id', workspaceDisplayName: null },
    ]);
    expect(JSON.stringify(result)).not.toContain('Decoy name');
    expect(callEnvelopeApi).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    'reads page 2 with pageSize 200 and optional totalCount=%s',
    async (withTotal) => {
      const { api, callEnvelopeApi } = setup([workspaceBill()]);
      callEnvelopeApi.mockImplementation(async ({ data }) => ({
        data:
          data?.pageNo === 1
            ? Array.from({ length: 200 }, (_, index) =>
                workspace({ workspaceId: `other-${index}` }),
              )
            : [workspace()],
        maxResults: 200,
        ...(withTotal ? { totalCount: 201 } : {}),
      }));
      const result = await getPaygBreakdown(api, dayOptions);
      expect(result.items[0]).toMatchObject({ workspaceDisplayName: '默认业务空间' });
      expect(callEnvelopeApi.mock.calls.map(([request]) => request.data)).toEqual([
        { pageNo: 1, pageSize: 200 },
        { pageNo: 2, pageSize: 200 },
      ]);
    },
  );

  it.each(['first permission failure', 'failure', 'total drift', 'conflict'])(
    'keeps precise page amounts and only commits names after a trusted workspace directory: %s',
    async (later) => {
      const { api, callEnvelopeApi } = setup([workspaceBill()]);
      callEnvelopeApi.mockImplementation(async ({ data }) => {
        if (later === 'first permission failure') {
          throw new GatewayBusinessError('Forbidden', 'Workspace directory permission denied');
        }
        if (data?.pageNo === 1)
          return {
            data: [
              workspace(),
              ...Array.from({ length: 199 }, (_, index) =>
                workspace({ workspaceId: `other-${index}` }),
              ),
            ],
            maxResults: 200,
            totalCount: 201,
          };
        if (later === 'failure') throw new Error('Second workspace page unavailable');
        return {
          data: [
            workspace({
              workspaceId: later === 'conflict' ? workspaceId : 'tail',
              agentName: 'Conflicting name',
            }),
          ],
          maxResults: 200,
          totalCount: later === 'total drift' ? 202 : 201,
        };
      });
      const result = await getPaygBreakdown(api, dayOptions);
      expect(result).toMatchObject({
        items: [
          {
            workspaceName: workspaceId,
            workspaceDisplayName: null,
            pretaxPayableAmount: '1.20',
            taxAmount: null,
            payableAmount: null,
          },
        ],
        collectionCompleteness: 'page',
        pagination: { totalCount: 1 },
      });
      expect(callEnvelopeApi).toHaveBeenCalledTimes(later === 'first permission failure' ? 1 : 2);
      expect(JSON.stringify(result)).not.toContain('默认业务空间');
    },
  );

  it('does not query workspaces for known names, unusable identities, monthly or special-fee rows', async () => {
    for (const { row, options } of [
      { row: workspaceBill({ WorkSpaceName: 'Known bill name' }), options: dayOptions },
      { row: workspaceBill({ RegionCode: undefined }), options: dayOptions },
      { row: workspaceBill({ RegionCode: 'unsupported' }), options: dayOptions },
      { row: workspaceBill({ WorkSpaceId: undefined }), options: dayOptions },
      { row: workspaceBill(), options: { granularity: 'month' } satisfies BillingPaygOptions },
      { row: workspaceBill({ LineItemCategory: 'TaxFee' }), options: dayOptions },
      { row: workspaceBill({ LineItemCategory: 'WipeZero' }), options: dayOptions },
    ]) {
      const { api, callEnvelopeApi } = setup([row]);
      const result = await getPaygBreakdown(api, options);
      expect(callEnvelopeApi).not.toHaveBeenCalled();
      if (options.granularity === 'month') {
        expect(Object.hasOwn(result.items[0]!, 'workspaceDisplayName')).toBe(false);
      } else if (['TaxFee', 'WipeZero'].includes(String(row.LineItemCategory))) {
        expect(result.items[0]).toMatchObject({ workspaceName: null, workspaceDisplayName: null });
      } else if (row.WorkSpaceName === 'Known bill name') {
        expect(result.items[0]).toMatchObject({ workspaceDisplayName: 'Known bill name' });
      } else if (row.RegionCode === undefined || row.RegionCode === 'unsupported') {
        expect(result.items[0]).toMatchObject({ workspaceDisplayName: null });
      }
    }
  });

  it.each(['cancel', 'timeout'])(
    'handles %s during optional workspace enrichment',
    async (stop) => {
      const { api, callEnvelopeApi } = setup([workspaceBill()]);
      const controller = new AbortController();
      callEnvelopeApi.mockImplementation(() => new Promise(() => {}));
      const pending = getPaygBreakdown(api, { ...dayOptions, signal: controller.signal });
      const outcome = pending.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);
      expect(callEnvelopeApi).toHaveBeenCalledOnce();
      if (stop === 'cancel') {
        controller.abort();
        await expect(outcome).resolves.toMatchObject({ code: 'INTERRUPTED', exitCode: 130 });
        return;
      }
      await vi.advanceTimersByTimeAsync(30_001);
      await expect(outcome).resolves.toMatchObject({
        items: [
          {
            workspaceName: workspaceId,
            workspaceDisplayName: null,
            pretaxPayableAmount: '1.20',
            taxAmount: null,
            payableAmount: null,
          },
        ],
        collectionCompleteness: 'page',
        pagination: { totalCount: 1 },
      });
      expect(callEnvelopeApi.mock.calls[0]![0].signal?.aborted).toBe(true);
    },
  );
});

describe('PAYG API Key description enrichment', () => {
  function setup(rows: Record<string, unknown>[]) {
    const mocked = makeApi();
    mocked.callFlatApi.mockResolvedValueOnce(identity).mockResolvedValueOnce(page(rows));
    return mocked;
  }
  const keyed = (overrides: Record<string, unknown> = {}) =>
    bill({
      ApiKeyId: '42',
      RegionCode: 'ap-southeast-1',
      ...overrides,
    });

  it('matches by region and ID, preserves known descriptions, and caches all display pages', async () => {
    const { api, callMetadataApi, callCsDataApi, callEnvelopeApi } = setup([
      keyed({ HashKey: 'a' }),
      keyed({ HashKey: 'b', RegionCode: 'cn-beijing' }),
      keyed({ HashKey: 'c', ApiKeyDescription: 'Bill description' }),
      keyed({ HashKey: 'd', RegionCode: undefined, RegionName: 'Singapore' }),
      keyed({ HashKey: 'e', ApiKeyId: 'not-listed' }),
      keyed({ HashKey: 'f', LineItemCategory: 'TaxFee' }),
      keyed({ HashKey: 'g', LineItemCategory: 'WipeZero' }),
    ]);
    callMetadataApi.mockImplementation(async ({ region }) => ({
      items: [
        {
          id: 42,
          description: region === 'cn-beijing' ? 'Beijing key' : 'Singapore key',
          apiKey: 'mock-sensitive-key',
        },
      ],
      total: 1,
    }));
    const first = await getPaygBreakdown(api, { ...dayOptions, pageSize: 1 });
    expect((first.items[0] as BillingPaygDayItem).apiKeyDescription).toBe('Singapore key');
    expect(callMetadataApi).toHaveBeenCalledTimes(1);
    const complete = await loadBillingPaygPage(first, 1, 100);
    expect(complete.items.map((item) => (item as BillingPaygDayItem).apiKeyDescription)).toEqual([
      'Singapore key',
      'Beijing key',
      'Bill description',
      null,
      null,
      null,
      null,
    ]);
    expect(
      ((await loadBillingPaygPage(first, 2, 1)).items[0] as BillingPaygDayItem).apiKeyDescription,
    ).toBe('Beijing key');
    expect(
      ((await loadBillingPaygPage(first, 1, 1)).items[0] as BillingPaygDayItem).apiKeyDescription,
    ).toBe('Singapore key');
    expect(JSON.stringify(complete)).not.toContain('mock-sensitive-key');
    expect(callMetadataApi).toHaveBeenCalledTimes(2);
    expect(callCsDataApi).toHaveBeenCalledTimes(1);
    expect(callCsDataApi.mock.calls[0]![0]).toMatchObject({
      api: 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent',
      region: 'cn-beijing',
      data: { pageNo: 1, pageSize: 100 },
    });
    expect(callEnvelopeApi).toHaveBeenCalledTimes(1);
    expect(callEnvelopeApi.mock.calls[0]![0]).toMatchObject({
      api: 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent',
      region: 'ap-southeast-1',
      data: { pageNo: 1, pageSize: 100 },
    });
    expect(complete.collectionCompleteness).toBe('page');
    expect(complete.pagination.totalCount).toBe(7);
    expect(complete).not.toHaveProperty('totals');
    expect(callMetadataApi).toHaveBeenCalledWith({
      api: 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent',
      region: 'ap-southeast-1',
      data: { pageNo: 1, pageSize: 100 },
      signal: expect.any(AbortSignal),
    });
  });

  it('retains a trusted other-region cache after the shared name budget stops an incomplete region', async () => {
    const { api, callFlatApi, callMetadataApi } = setup([
      keyed({ HashKey: 'a', RegionCode: 'us-east-1' }),
      keyed({ HashKey: 'b' }),
      keyed({ HashKey: 'c', RegionCode: 'us-east-1' }),
    ]);
    callMetadataApi.mockImplementation(async ({ region, data }) => {
      if (region === 'us-east-1')
        return { items: [{ id: '42', description: 'Mock trusted US key' }], total: 1 };
      const offset = (Number(data.pageNo) - 1) * 100;
      return {
        items: Array.from({ length: 100 }, (_, index) => ({
          id: String(offset + index),
          description: `Mock partial description ${offset + index}`,
        })),
        total: 5100,
      };
    });
    const first = await getPaygBreakdown(api, { ...dayOptions, pageSize: 1 });
    expect(first.items[0]).toMatchObject({ apiKeyDescription: 'Mock trusted US key' });
    expect(callMetadataApi).toHaveBeenCalledTimes(1);
    const second = await loadBillingPaygPage(first, 2, 1);
    expect.soft(second.items[0]).toMatchObject({ apiKeyId: '42', apiKeyDescription: null });
    expect.soft(callMetadataApi).toHaveBeenCalledTimes(50);
    const third = await loadBillingPaygPage(second, 3, 1);
    const returned = await loadBillingPaygPage(third, 1, 1);
    const incompleteAgain = await loadBillingPaygPage(returned, 2, 1);
    expect.soft(callMetadataApi).toHaveBeenCalledTimes(50);
    expect.soft(third.items[0]).toMatchObject({ apiKeyDescription: 'Mock trusted US key' });
    expect.soft(returned.items[0]).toMatchObject({ apiKeyDescription: 'Mock trusted US key' });
    expect.soft(incompleteAgain.items[0]).toMatchObject({ apiKeyDescription: null });
    for (const snapshot of [first, second, third, returned, incompleteAgain]) {
      expect.soft(snapshot.collectionCompleteness).toBe('page');
      expect.soft(snapshot.pagination.totalCount).toBe(3);
      expect.soft(snapshot.items[0]?.pretaxPayableAmount).toBe('1.20');
      expect.soft(snapshot).not.toHaveProperty('totals');
      expect.soft(JSON.stringify(snapshot)).not.toContain('Mock partial description');
    }
    expect(callFlatApi).toHaveBeenCalledTimes(4);
  });

  it.each(['empty tail with total', 'no new identities'] as const)(
    'discards every description from an incomplete region while keeping trusted other regions: %s',
    async (failure) => {
      const { api, callMetadataApi } = setup([
        keyed({ HashKey: 'a' }),
        keyed({ HashKey: 'b', RegionCode: 'us-east-1' }),
        keyed({ HashKey: 'c', ApiKeyDescription: 'Bill description' }),
      ]);
      callMetadataApi.mockImplementation(async ({ region, data }) => {
        if (region === 'us-east-1')
          return { items: [{ id: '42', description: 'Mock trusted US key' }], total: 1 };
        return {
          items:
            data.pageNo !== 1 && failure === 'empty tail with total'
              ? []
              : Array.from({ length: 100 }, (_, index) => ({
                  id: String(index),
                  description:
                    index === 42 ? 'Mock partial description' : `Other page ${data.pageNo}`,
                })),
          total: failure === 'empty tail with total' ? 101 : 1000,
        };
      });
      const result = await getPaygBreakdown(api, dayOptions);
      expect.soft(result).toMatchObject({
        items: [
          { apiKeyId: '42', apiKeyDescription: null },
          { apiKeyId: '42', apiKeyDescription: 'Mock trusted US key' },
          { apiKeyId: '42', apiKeyDescription: 'Bill description' },
        ],

        pagination: { totalCount: 3 },
        collectionCompleteness: 'page',
      });
      expect.soft(callMetadataApi).toHaveBeenCalledTimes(3);
      expect.soft(JSON.stringify(result)).not.toContain('Mock partial description');
      const second = await loadBillingPaygPage(result, 2, 1);
      expect.soft(second.items[0]).toMatchObject({ apiKeyDescription: 'Mock trusted US key' });
      expect.soft(callMetadataApi).toHaveBeenCalledTimes(3);
    },
  );

  it('loads metadata pages until the declared total is covered', async () => {
    const { api, callMetadataApi } = setup([keyed()]);
    callMetadataApi
      .mockResolvedValueOnce({
        items: Array.from({ length: 100 }, (_, i) => ({ id: `other-${i}`, description: 'Other' })),
        total: 101,
      })
      .mockResolvedValueOnce({
        items: [{ id: '42', description: 'Second-page description' }],
        total: 101,
      });
    const result = await getPaygBreakdown(api, dayOptions);
    expect((result.items[0] as BillingPaygDayItem).apiKeyDescription).toBe(
      'Second-page description',
    );
    expect(callMetadataApi.mock.calls.map(([request]) => request.data)).toEqual([
      { pageNo: 1, pageSize: 100 },
      { pageNo: 2, pageSize: 100 },
    ]);
  });

  it.each([false, true])(
    'leaves conflicting descriptions unknown across pages: %s',
    async (acrossPages) => {
      const { api, callMetadataApi } = setup([
        keyed({ HashKey: 'a' }),
        keyed({ HashKey: 'b', ApiKeyId: '43' }),
        keyed({ HashKey: 'c', RegionCode: 'us-east-1' }),
        keyed({ HashKey: 'd', ApiKeyDescription: 'Bill description' }),
      ]);
      callMetadataApi.mockImplementation(async ({ region, data }) => {
        if (region === 'us-east-1')
          return { items: [{ id: '42', description: 'US description' }], total: 1 };
        if (acrossPages && data.pageNo === 1)
          return {
            items: [
              { id: 42, description: 'First description' },
              ...Array.from({ length: 99 }, (_, index) => ({
                id: `other-${index}`,
                description: 'Other',
              })),
            ],
            total: 103,
          };
        return {
          items: [
            ...(!acrossPages ? [{ id: 42, description: 'First description' }] : []),
            { id: '42', description: 'Conflicting description' },
            { id: 42, description: 'First description' },
            { id: '43', description: 'Verified description' },
          ],
          total: acrossPages ? 103 : 4,
        };
      });
      const result = await getPaygBreakdown(api, { ...dayOptions, pageSize: 1 });
      const complete = await loadBillingPaygPage(result, 1, 100);
      expect(complete.items).toMatchObject([
        { apiKeyDescription: null },
        { apiKeyDescription: 'Verified description' },
        { apiKeyDescription: 'US description' },
        { apiKeyDescription: 'Bill description' },
      ]);
      expect(result.diagnostics).toContainEqual({
        api: 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent',
        errorCode: 'NAME_IDENTITY_CONFLICT',
        errorMessage: 'An API Key ID has conflicting descriptions.',
      });
      expect((await loadBillingPaygPage(result, 1, 1)).items[0]).toMatchObject({
        apiKeyDescription: null,
      });
      expect(callMetadataApi).toHaveBeenCalledTimes(acrossPages ? 3 : 2);
      expect(result.collectionCompleteness).toBe('page');
    },
  );

  it.each([102, 100, undefined])(
    'discards a region lookup when its known total changes to %s',
    async (total) => {
      const { api, callMetadataApi } = setup([
        keyed({ HashKey: 'a' }),
        keyed({ HashKey: 'b', RegionCode: 'us-east-1' }),
      ]);
      callMetadataApi.mockImplementation(async ({ region, data }) => {
        if (region === 'us-east-1')
          return { items: [{ id: '42', description: 'US description' }], total: 1 };
        return data.pageNo === 1
          ? {
              items: [
                { id: '42', description: 'Unverified description' },
                ...Array.from({ length: 99 }, (_, index) => ({
                  id: `other-${index}`,
                  description: 'Other',
                })),
              ],
              total: 101,
            }
          : { items: [{ id: 'tail', description: 'Other' }], total };
      });
      const result = await getPaygBreakdown(api, dayOptions);
      expect(result.items).toMatchObject([
        { apiKeyDescription: null },
        { apiKeyDescription: 'US description' },
      ]);
      expect(result.diagnostics).toContainEqual({
        api: 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent',
        errorCode: 'NAME_IDENTITY_CONFLICT',
        errorMessage: 'API Key list changed during name lookup.',
      });
      expect(result.items.map((item) => item.pretaxPayableAmount)).toEqual(['1.20', '1.20']);
      expect(result).not.toHaveProperty('totals');
      expect(result.pagination.totalCount).toBe(2);
      expect(result.collectionCompleteness).toBe('page');
      expect(callMetadataApi).toHaveBeenCalledTimes(3);
    },
  );

  it('discards metadata whose record count exceeds its declared total', async () => {
    const { api, callMetadataApi } = setup([keyed()]);
    callMetadataApi.mockResolvedValue({
      items: [
        { id: '42', description: 'Unverified description' },
        { id: 'other', description: 'Other' },
      ],
      total: 1,
    });
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items[0]).toMatchObject({ apiKeyDescription: null });
    expect(result.diagnostics).toContainEqual({
      api: 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent',
      errorCode: 'NAME_IDENTITY_CONFLICT',
      errorMessage: 'API Key list count does not match the received records.',
    });
    expect(result.collectionCompleteness).toBe('page');
    expect(callMetadataApi).toHaveBeenCalledTimes(1);
  });

  it('accepts repeated identical descriptions without reporting a conflict', async () => {
    const { api, callMetadataApi } = setup([keyed()]);
    callMetadataApi.mockResolvedValue({
      items: [
        { id: 42, description: 'Verified description' },
        { id: '42', description: 'Verified description' },
      ],
      total: 2,
    });
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items[0]).toMatchObject({ apiKeyDescription: 'Verified description' });
    expect(
      result.diagnostics?.some((item) => item.errorCode === 'NAME_IDENTITY_CONFLICT'),
    ).not.toBe(true);
  });

  it.each([undefined, 1000])('stops repeated metadata pages when total is %s', async (total) => {
    const { api, callMetadataApi } = setup([keyed()]);
    callMetadataApi.mockResolvedValue({
      items: Array.from({ length: 100 }, (_, i) => ({ id: String(i), description: 'Known' })),
      total,
    });
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result).toMatchObject({
      items: [{ apiKeyId: '42', apiKeyDescription: null, pretaxPayableAmount: '1.20' }],

      pagination: { totalCount: 1 },
      collectionCompleteness: 'page',
    });
    expect(JSON.stringify(result)).not.toContain('Known');
    expect(callMetadataApi).toHaveBeenCalledTimes(2);
  });

  it.each([new Error('Permission denied mock-sensitive-key'), { items: 'invalid' }, null])(
    'keeps the complete bill when optional metadata is unavailable: %s',
    async (response) => {
      const { api, callMetadataApi } = setup([keyed()]);
      if (response instanceof Error) callMetadataApi.mockRejectedValue(response);
      else callMetadataApi.mockResolvedValue(response);
      const result = await getPaygBreakdown(api, dayOptions);
      expect(result).toMatchObject({
        collectionCompleteness: 'page',
        pagination: { totalCount: 1 },
        items: [{ pretaxPayableAmount: '1.20', taxAmount: null, payableAmount: null }],
      });
      expect((result.items[0] as BillingPaygDayItem).apiKeyDescription).toBeNull();
      expect(JSON.stringify(result)).not.toContain('mock-sensitive-key');
    },
  );

  it.each(
    ['success', 'Success'].flatMap((flag) =>
      [false, null, undefined, 0, 'false', 'true'].map((value) => [flag, value] as const),
    ),
  )('rejects metadata with an unconfirmed business status %s=%s', async (flag, value) => {
    const { api, callMetadataApi } = setup([
      keyed({ HashKey: 'a' }),
      keyed({ HashKey: 'b', RegionCode: 'us-east-1' }),
      keyed({ HashKey: 'c', ApiKeyDescription: 'Bill description' }),
    ]);
    callMetadataApi.mockImplementation(async ({ region }) =>
      region === 'us-east-1'
        ? { items: [{ id: '42', description: 'US key' }], total: 1 }
        : {
            [flag]: value,
            items: [{ id: '42', description: 'Rejected metadata description' }],
            total: 1,
          },
    );
    const result = await getPaygBreakdown(api, dayOptions);
    expect(result.items).toMatchObject([
      { apiKeyDescription: null },
      { apiKeyDescription: 'US key' },
      { apiKeyDescription: 'Bill description' },
    ]);
    expect(result.collectionCompleteness).toBe('page');
    expect(result.pagination.totalCount).toBe(3);
    expect(result.items.map((item) => item.pretaxPayableAmount)).toEqual(['1.20', '1.20', '1.20']);
    expect(result).not.toHaveProperty('totals');
    expect(JSON.stringify(result)).not.toContain('Rejected metadata description');
    expect(callMetadataApi).toHaveBeenCalledTimes(2);
  });

  it.each(['success', 'Success'])(
    'discards earlier descriptions when a later metadata page has %s=false',
    async (flag) => {
      const { api, callMetadataApi } = setup([keyed()]);
      callMetadataApi.mockImplementation(async ({ data }) =>
        data?.pageNo === 1
          ? {
              items: [
                { id: '42', description: 'Unverified description' },
                ...Array.from({ length: 99 }, (_, i) => ({ id: `other-${i}` })),
              ],
              total: 101,
            }
          : { [flag]: false, items: [{ id: 'tail' }], total: 101 },
      );
      const result = await getPaygBreakdown(api, dayOptions);
      expect(result.items[0]).toMatchObject({ apiKeyDescription: null });
      expect(result.collectionCompleteness).toBe('page');
      expect(result.items[0]?.pretaxPayableAmount).toBe('1.20');
      expect(result).not.toHaveProperty('totals');
      expect(JSON.stringify(result)).not.toContain('Unverified description');
      expect(callMetadataApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each([{}, { success: true }, { Success: true }, { success: true, Success: true }])(
    'accepts valid metadata with absent or confirmed business status %j',
    async (status) => {
      const { api, callMetadataApi } = setup([keyed()]);
      callMetadataApi.mockResolvedValue({
        ...status,
        items: [{ id: '42', description: 'Verified description' }],
        total: 1,
      });
      const result = await getPaygBreakdown(api, dayOptions);
      expect(result.items[0]).toMatchObject({ apiKeyDescription: 'Verified description' });
      expect(result.collectionCompleteness).toBe('page');
    },
  );

  it('propagates cancellation during enrichment', async () => {
    const { api, callMetadataApi } = setup([keyed()]);
    const controller = new AbortController();
    callMetadataApi.mockImplementation(() => new Promise(() => {}));
    const pending = getPaygBreakdown(api, { ...dayOptions, signal: controller.signal });
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    await vi.advanceTimersByTimeAsync(0);
    expect(callMetadataApi).toHaveBeenCalledTimes(1);
    controller.abort();
    await assertion;
    expect(callMetadataApi.mock.calls[0][0].signal?.aborted).toBe(true);
  });

  it('isolates region failures and discards an incomplete failed metadata lookup', async () => {
    const { api, callMetadataApi } = setup([
      keyed({ HashKey: 'a' }),
      keyed({ HashKey: 'b', RegionCode: 'us-east-1' }),
    ]);
    callMetadataApi.mockImplementation(async ({ region, data }) => {
      if (!data) throw new Error('Expected metadata pagination');
      if (region === 'us-east-1') return { items: [{ id: '42', description: 'US key' }], total: 1 };
      if (data.pageNo === 2) throw new Error('Second page unavailable');
      return { items: [{ id: '42', description: 'Incomplete' }], total: 2 };
    });
    expect((await getPaygBreakdown(api, dayOptions)).items).toMatchObject([
      { apiKeyDescription: null },
      { apiKeyDescription: 'US key' },
    ]);
    expect(callMetadataApi).toHaveBeenCalledTimes(3);
  });

  it('uses at most three concurrent metadata requests', async () => {
    const { api, callMetadataApi } = setup([
      keyed({ HashKey: 'a' }),
      keyed({ HashKey: 'b', RegionCode: 'us-east-1' }),
      keyed({ HashKey: 'c', RegionCode: 'cn-hongkong' }),
      keyed({ HashKey: 'd', RegionCode: 'eu-central-1' }),
    ]);
    let active = 0;
    let maxActive = 0;
    callMetadataApi.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(active, maxActive);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { items: [{ id: 42, description: 'Known' }], total: 1 };
    });
    const pending = getPaygBreakdown(api, dayOptions);
    await vi.advanceTimersByTimeAsync(20);
    expect((await pending).items).toHaveLength(4);
    expect(maxActive).toBe(3);
    expect(callMetadataApi).toHaveBeenCalledTimes(4);
  });

  it('stops optional API Key requests at the deadline and returns the bill', async () => {
    const { api, callMetadataApi } = setup([keyed()]);
    callMetadataApi.mockImplementation(() => new Promise(() => {}));
    const assertion = expect(getPaygBreakdown(api, dayOptions)).resolves.toMatchObject({
      items: [{ apiKeyId: '42', apiKeyDescription: null }],
      pagination: { totalCount: 1 },
      collectionCompleteness: 'page',
    });
    await vi.advanceTimersByTimeAsync(30_001);
    await assertion;
    expect(callMetadataApi.mock.calls[0]![0].signal?.aborted).toBe(true);
  });

  it('bounds enrichment requests and ignores unsafe metadata identifiers', async () => {
    const { api, callMetadataApi } = setup([keyed()]);
    callMetadataApi.mockImplementation(async ({ data }) => {
      if (!data) throw new Error('Expected metadata pagination');
      return {
        items: [
          { id: `other-${data.pageNo}`, description: 'Other' },
          { id: Number.MAX_SAFE_INTEGER + 1, description: 'Unsafe' },
          { id: {}, description: 'Malformed' },
        ],
        total: 10000,
      };
    });
    expect((await getPaygBreakdown(api, dayOptions)).items[0]).toMatchObject({
      apiKeyDescription: null,
    });
    expect(callMetadataApi).toHaveBeenCalledTimes(50);
  });

  it('does not query metadata for monthly bills, known descriptions or unavailable regions', async () => {
    for (const [row, options] of [
      [keyed(), { granularity: 'month' }],
      [keyed({ ApiKeyDescription: 'Known' }), dayOptions],
      [keyed({ RegionCode: 'unsupported' }), dayOptions],
      [keyed({ RegionCode: undefined }), dayOptions],
      [keyed({ ApiKeyId: undefined }), dayOptions],
    ] as Array<[Record<string, unknown>, BillingPaygOptions]>) {
      const { api, callMetadataApi } = setup([row]);
      await getPaygBreakdown(api, options);
      expect(callMetadataApi).not.toHaveBeenCalled();
    }
  });
});

it.each(['WipeZero', 'TaxFee'])(
  'retains the shared usage label for %s without changing amount classification',
  async (category) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValueOnce(identity).mockResolvedValueOnce(
      page([
        bill({
          LineItemCategory: category,
          LineItemCategoryName: 'LLM Token Consumption',
          BillingItemName: 'Shared charge label',
        }),
      ]),
    );
    const row = (await getPaygBreakdown(api, dayOptions)).items[0] as BillingPaygDayItem;
    expect(row.usageType).toBe('Shared charge label');
    expect(row).toMatchObject({ feeType: category, feeTypeName: 'LLM Token Consumption' });
    expect(row.usageQuantity).toBeNull();
    expect(row.payableAmount).toBeNull();
    expect(row.taxAmount).toBe(category === 'TaxFee' ? '1.20' : null);
  },
);
