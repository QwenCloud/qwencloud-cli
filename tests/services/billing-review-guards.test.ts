import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, CallFlatApiOptions } from '../../src/api/api-client.js';
import { getBillingFilterOptions } from '../../src/services/billing-filter-options.js';
import { getPaygBreakdown } from '../../src/services/billing-payg-service.js';
import type { BillingPaygOptions } from '../../src/types/billing-payg.js';

const identity = { Data: { NbId: '2688801000001' } };
const day: BillingPaygOptions = {
  granularity: 'day',
  from: '2026-11-01',
  to: '2026-11-03',
};

function makeApi(directoryField: 'Code' | 'Value') {
  const callFlatApi = vi.fn(async ({ action, params }: CallFlatApiOptions): Promise<unknown> => {
    if (action === 'QueryAccountBaseInfoApi') return identity;
    if (action === 'MaasConsumeSummaryDimensionValues')
      return { Data: [{ [directoryField]: 'Usage_UsageView', Name: 'Pay-as-you-go charges' }] };
    if (action === 'MaasListConsumeSummary')
      return {
        Data: [bill()],
        TotalCount: 1,
        MaxResults: params?.MaxResults,
        PrimaryKeys: ['opaque-bill-1'],
      };
    throw new Error(`Unexpected flat action: ${action}`);
  });
  const unexpectedMetadata = vi.fn(async () => {
    throw new Error('Unexpected metadata lookup');
  });
  const api: ApiClient = {
    async callFlatApi<T>(input: string | CallFlatApiOptions): Promise<T> {
      if (typeof input === 'string') throw new Error('Unexpected positional request');
      return (await callFlatApi(input)) as T;
    },
    callEnvelopeApi: unexpectedMetadata,
    callCsDataApi: unexpectedMetadata,
    callOrchestrationApi: unexpectedMetadata,
  };
  return { api, callFlatApi, unexpectedMetadata };
}

function bill(): Record<string, unknown> {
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
    LineItemCategory: 'Usage',
    ListPrice: '1.50',
    SavingPlanDeductListPrice: '0.10',
    PromotionAmount: '0.10',
    CouponAmount: '0.10',
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-03T08:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Exact fee directory codes and independent returned categories', () => {
  it.each(['Code', 'Value'] as const)(
    'presents Usage for a %s directory that only provides the composite code',
    async (field) => {
      const { api, callFlatApi, unexpectedMetadata } = makeApi(field);
      await expect(getBillingFilterOptions(api, 'LINE_ITEM_CATEGORY')).resolves.toEqual({
        items: [{ code: 'Usage', name: 'Pay-as-you-go charges' }],
      });
      expect(callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
      expect(callFlatApi.mock.calls[1]?.[0].params).toEqual({
        DimField: 'LINE_ITEM_CATEGORY',
        ChargeTypes: ['postpaid'],
        Nbid: '2688801000001',
      });
      expect(unexpectedMetadata).not.toHaveBeenCalled();
    },
  );

  it.each(['Code', 'Value'] as const)(
    'rejects an unlisted fee type with a %s directory before requesting bills',
    async (field) => {
      const { api, callFlatApi, unexpectedMetadata } = makeApi(field);
      const failure = await getPaygBreakdown(api, { ...day, feeType: 'Unlisted' }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      expect(failure).toHaveProperty('hint', expect.stringContaining('"Usage"'));
      expect(failure).toHaveProperty('hint', expect.stringContaining('Pay-as-you-go charges'));
      expect(callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
      expect(unexpectedMetadata).not.toHaveBeenCalled();
    },
  );

  it.each(['Code', 'Value'] as const)(
    'deduplicates the alias and exact %s code and preserves returned Usage',
    async (field) => {
      const { api, callFlatApi, unexpectedMetadata } = makeApi(field);
      const result = await getPaygBreakdown(api, {
        ...day,
        feeType: ['Usage', 'Usage_UsageView'],
      });
      expect(callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
        'MaasListConsumeSummary',
      ]);
      expect(callFlatApi.mock.calls[2]?.[0].params).toMatchObject({
        LineItemCategories: ['Usage_UsageView'],
        Granularity: 'DAILY',
      });
      expect(result.collectionCompleteness).toBe('page');
      expect(result.items).toEqual([
        expect.objectContaining({
          billItemId: 'mock-bill-001',
          feeType: 'Usage',
          pretaxPayableAmount: '1.20',
        }),
      ]);
      expect(result).not.toHaveProperty('totals');
      expect(result).not.toHaveProperty('totalsScope');
      expect(unexpectedMetadata).not.toHaveBeenCalled();
    },
  );
});
