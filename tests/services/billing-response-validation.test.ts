import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { BillingService, parseBillingItem } from '../../src/services/billing-service.js';
import { createCachedFetcher } from '../../src/services/cache-strategy.js';
import type { CachedFetcher, FileCache } from '../../src/types/cache.js';
import { MemoryCache } from '../../src/utils/cache.js';
import { makeBenefitApi, type FlatRequest } from '../helpers/benefit-fixtures.js';

function serviceFor(
  summary: unknown,
  analysis: unknown = { GroupByTotal: [] },
  analysisForRequest?: (request: FlatRequest) => unknown,
  cache: CachedFetcher = {
    getOrFetch: async <T>(_key: string, _ttl: number, fetcher: () => Promise<T>): Promise<T> =>
      fetcher(),
    invalidate: vi.fn(),
  },
) {
  const api = makeBenefitApi((request) => {
    const { action } = request;
    if (action === 'MaasListConsumeSummary') return summary;
    if (action === 'MaasDescribeCostAnalysis')
      return analysisForRequest ? analysisForRequest(request) : analysis;
    throw new Error(`Unexpected action: ${action}`);
  });
  return {
    service: new BillingService(api.apiClient, { toNormalizedItem: parseBillingItem }, cache),
    requests: api.requests,
  };
}

describe('billing response structure validation', () => {
  it.each<unknown>([
    null,
    undefined,
    [],
    'invalid',
    5,
    {},
    { Data: null },
    { Data: {} },
    { Data: 'invalid' },
  ])('rejects an invalid consume summary envelope %j', async (raw) => {
    const { service, requests } = serviceFor(raw);
    await expect(
      service.getPaygSummary({ from: '2026-05-01', to: '2026-05-02' }),
    ).rejects.toMatchObject({ code: 'BILLING_RESPONSE_INVALID', exitCode: 1 });
    expect(requests[0]?.action).toBe('MaasListConsumeSummary');
  });

  it.each<unknown>([null, 'invalid', 5, []])(
    'rejects an invalid consume detail %j',
    async (detail) => {
      const { service } = serviceFor({ Data: [detail] });
      await expect(
        service.getPaygSummary({ from: '2026-05-01', to: '2026-05-02' }),
      ).rejects.toMatchObject({ code: 'BILLING_RESPONSE_INVALID', exitCode: 1 });
    },
  );

  it('accepts a complete legal empty consume summary', async () => {
    const { service } = serviceFor({ Data: [] });
    const result = await service.getPaygSummary({ from: '2026-05-01', to: '2026-05-02' });
    expect(result.models).toEqual([]);
    expect(result.total).toMatchObject({ cost: 0, currency: 'USD' });
  });

  it.each<unknown>([null, 'invalid', {}, 5, [null], ['invalid'], [[]]])(
    'rejects a provided invalid cost grouping %j',
    async (grouping) => {
      const { service, requests } = serviceFor({ Data: [] }, { GroupByTotal: grouping });
      await expect(
        service.getConsumeBreakdown({
          from: '2026-05-01',
          to: '2026-05-02',
          groupBy: 'model',
          chargeType: 'all',
          top: 10,
          granularity: 'day',
        }),
      ).rejects.toMatchObject({ code: 'BILLING_RESPONSE_INVALID', exitCode: 1 });
      expect(requests[0]?.action).toBe('MaasDescribeCostAnalysis');
    },
  );

  it('keeps a legal empty cost analysis successful', async () => {
    const { service } = serviceFor({ Data: [] }, { GroupByTotal: [] });
    const result = await service.getConsumeBreakdown({
      from: '2026-05-01',
      to: '2026-05-02',
      groupBy: 'model',
      chargeType: 'all',
      top: 10,
      granularity: 'day',
    });
    expect(result.rows).toEqual([]);
    expect(result.totalAmount).toBe('0');
  });

  it.each([
    { method: 'getConsumeBreakdown' as const, granularity: 'month' as const, part: 'pretax' },
    { method: 'getConsumeBreakdown' as const, granularity: 'month' as const, part: 'tax' },
    { method: 'getConsumeBreakdown' as const, granularity: 'day' as const, part: 'pretax' },
    { method: 'getConsumeBreakdown' as const, granularity: 'day' as const, part: 'tax' },
    {
      method: 'getConsumeBreakdownByPeriods' as const,
      granularity: 'month' as const,
      part: 'pretax',
    },
    { method: 'getConsumeBreakdownByPeriods' as const, granularity: 'month' as const, part: 'tax' },
    {
      method: 'getConsumeBreakdownByPeriods' as const,
      granularity: 'day' as const,
      part: 'pretax',
    },
    { method: 'getConsumeBreakdownByPeriods' as const, granularity: 'day' as const, part: 'tax' },
  ])(
    'rejects invalid $part groupings through $method at $granularity granularity',
    async ({ method, granularity, part }) => {
      const { service, requests } = serviceFor({ Data: [] }, undefined, ({ params }) => {
        const filter = params?.Filter as { Dimensions: { SelectType: string }[] };
        const selectedPart = filter.Dimensions[0]?.SelectType === 'IN' ? 'tax' : 'pretax';
        return {
          GroupByTotal: selectedPart === part ? null : [],
          ResultByTime: [{ Period: '2026-05-01', PeriodDetails: [] }],
        };
      });
      await expect(
        service[method]({
          from: '2026-05-01',
          to: '2026-05-02',
          groupBy: 'model',
          chargeType: 'all',
          top: 10,
          granularity,
        }),
      ).rejects.toMatchObject({ code: 'BILLING_RESPONSE_INVALID', exitCode: 1 });
      expect(requests).toHaveLength(2);
      expect(requests.every((request) => request.action === 'MaasDescribeCostAnalysis')).toBe(true);
    },
  );

  it('retains valid pay-as-you-go usage independently of cost analysis', async () => {
    const { service, requests } = serviceFor(
      {
        Data: [
          {
            ModelName: 'qwen-plus',
            LineItemCategory: 'LLM Token Consumption',
            BillingItemCode: 'token_number',
            BillingDate: '2026-05-01',
            BillingMonth: '2026-05',
            BillQuantity: 5,
            StepQuantityUnit: 'Per 1K tokens',
            RequireAmount: '1.23',
            ListPrice: '1.23',
          },
        ],
      },
      { GroupByTotal: 'invalid' },
    );
    const result = await service.getPaygSummary({ from: '2026-05-01', to: '2026-05-02' });
    expect(result.models).toHaveLength(1);
    expect(result.models[0]?.model_id).toBe('qwen-plus');
    expect(result.total.cost).toBe(1.23);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.action).toBe('MaasListConsumeSummary');
  });
});

describe('cost analysis caching', () => {
  const options = {
    from: '2026-05-01',
    to: '2026-05-01',
    groupBy: 'model',
    chargeType: 'all',
    top: 10,
  } as const;
  const invalid = { GroupByTotal: {} };
  const pretax = {
    GroupByTotal: [{ Key: 'qwen-plus', Amount: '1.23' }],
  };
  const tax = { GroupByTotal: [] };

  function cacheFixture() {
    const disk = new Map<string, unknown>();
    const memory = new MemoryCache();
    onTestFinished(() => memory.dispose());
    const file: FileCache = {
      get<T>(key: string) {
        return (disk.get(key) as T | undefined) ?? null;
      },
      set: vi.fn((key: string, data: unknown) => {
        disk.set(key, data);
      }),
      delete: vi.fn((key: string) => {
        disk.delete(key);
      }),
    };
    return { cache: createCachedFetcher(memory, file), disk, file, memory };
  }

  function isTax({ params }: FlatRequest) {
    const filter = params?.Filter as { Dimensions: { SelectType: string }[] };
    return filter.Dimensions[0]?.SelectType === 'IN';
  }

  it.each([
    ['getConsumeBreakdown', 'day'],
    ['getConsumeBreakdown', 'month'],
    ['getConsumeBreakdownByPeriods', 'day'],
    ['getConsumeBreakdownByPeriods', 'month'],
  ] as const)('does not cache an invalid fresh %s %s response', async (method, granularity) => {
    const { cache, file } = cacheFixture();
    let response: unknown = granularity === 'day' ? { ResultByTime: {} } : invalid;
    const { service, requests } = serviceFor(
      { Data: [] },
      undefined,
      (request) => (isTax(request) ? tax : response),
      cache,
    );

    await expect(service[method]({ ...options, granularity })).rejects.toMatchObject({
      code: 'BILLING_RESPONSE_INVALID',
      exitCode: 1,
    });
    expect(file.set).toHaveBeenCalledTimes(1);
    expect(file.set).toHaveBeenCalledWith(expect.stringMatching(/:tax$/), tax, expect.any(Number));

    response = pretax;
    const recovered = await service[method]({ ...options, granularity });
    expect(JSON.stringify(recovered)).toContain('"amount":"1.23"');
    expect(await service[method]({ ...options, granularity })).toEqual(recovered);
    expect(requests.filter((request) => !isTax(request))).toHaveLength(2);
    expect(requests.filter(isTax)).toHaveLength(1);
  });

  it.each([true, false])(
    'evicts the old invalid key and makes one fresh read (valid=%s)',
    async (valid) => {
      const { cache, disk, file, memory } = cacheFixture();
      const key = 'breakdown:model:202605:202605:all:month:pretax';
      disk.set(key, invalid);
      disk.set('breakdown:model:202605:202605:all:month:tax', tax);
      const { service, requests } = serviceFor(
        { Data: [] },
        valid ? pretax : invalid,
        undefined,
        cache,
      );
      const attempt = service.getConsumeBreakdown({ ...options, granularity: 'month' });

      if (valid) {
        await expect(attempt).resolves.toMatchObject({ totalAmount: '1.23' });
        expect(disk.get(key)).toEqual(pretax);
        expect(memory.get(key)).toEqual(pretax);
      } else {
        await expect(attempt).rejects.toMatchObject({
          code: 'BILLING_RESPONSE_INVALID',
          exitCode: 1,
        });
        expect(disk.has(key)).toBe(false);
        expect(memory.get(key)).toBeNull();
      }
      expect(file.delete).toHaveBeenCalledExactlyOnceWith(key);
      expect(requests).toHaveLength(1);
      expect(isTax(requests[0]!)).toBe(false);
    },
  );
});
