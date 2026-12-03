import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiClient,
  CallEnvelopeApiOptions,
  CallFlatApiOptions,
} from '../../src/api/api-client.js';
import { BillingQueryContext } from '../../src/services/billing-query.js';
import {
  loadBillingPaygRowsPage,
  type BillingPaygPageCache,
} from '../../src/services/billing-payg-collection.js';
import {
  getPaygBreakdown,
  loadBillingPaygPage,
  validateBillingPaygOptions,
} from '../../src/services/billing-payg-service.js';
import type { BillingPaygOptions } from '../../src/types/billing-payg.js';

const now = new Date('2026-11-05T08:00:00Z');
const day: BillingPaygOptions = { granularity: 'day', from: '2026-11-01', to: '2026-11-05' };
const nbid = '2688801000001';
const row = (index: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  HashKey: `bill-${index}`,
  BillingDate: '2026-11-05',
  BillingMonth: '2026-11',
  BaseModel: 'qwen-plus',
  Currency: 'USD',
  RequireAmount: '0.123456789012',
  LineItemCategory: 'Usage',
  BillQuantity: '0.000000123456',
  ...extra,
});

// This is the backend's five-page address window, not a local pagination implementation.
function backend(request: CallFlatApiOptions, total = 100_000) {
  const size = Number(request.params?.MaxResults);
  const current = Number(request.params?.CurrentPage);
  const offset = (current - 1) * size;
  const start = Math.floor((current - 1) / 5) * 5 * size;
  const count = Math.max(0, Math.min(size, total - offset));
  return {
    Success: true,
    Data: Array.from({ length: count }, (_, index) =>
      row(offset + index, request.params?.ApiKeyIds ? { ApiKeyId: 'historical-key' } : {}),
    ),
    TotalCount: total,
    MaxResults: size,
    PrimaryKeys: Array.from(
      { length: Math.max(0, Math.min(5 * size, total - start)) },
      (_, index) => `opaque-address-${start + index}`,
    ),
    NextBatchToken: 'not-a-navigation-input',
  };
}
function setup(total = 100_000) {
  const callFlatApi = vi.fn(
    async (request: CallFlatApiOptions): Promise<unknown> =>
      request.action === 'QueryAccountBaseInfoApi'
        ? { Data: { NbId: nbid } }
        : backend(request, total),
  );
  const metadata = vi.fn<(request: CallEnvelopeApiOptions) => Promise<unknown>>(async () => ({
    items: [],
    total: 0,
  }));
  const api = {
    callFlatApi,
    callCsDataApi: metadata,
    callEnvelopeApi: metadata,
  } as unknown as ApiClient;
  const bills = () =>
    callFlatApi.mock.calls
      .map(([request]) => request)
      .filter((request) => request.action === 'MaasListConsumeSummary');
  return { api, callFlatApi, metadata, bills };
}

function setupApiKeyPages() {
  const fixture = setup(2);
  fixture.callFlatApi.mockImplementation(async (request) => {
    if (request.action === 'QueryAccountBaseInfoApi') return { Data: { NbId: nbid } };
    const response = backend(request, 2);
    response.Data = response.Data.map((bill) => ({
      ...bill,
      ApiKeyId: 'mock-key',
      RegionCode: 'ap-southeast-1',
    }));
    return response;
  });
  return fixture;
}

async function load(
  api: ApiClient,
  page: number,
  pageSize: number,
  cache: BillingPaygPageCache = {},
  overrides: Partial<BillingPaygOptions> = {},
) {
  const ctx = new BillingQueryContext(overrides.signal);
  try {
    return await loadBillingPaygRowsPage(
      api,
      ctx,
      validateBillingPaygOptions({ ...day, ...overrides, page, pageSize }, now),
      nbid,
      cache,
    );
  } finally {
    ctx.close();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('daily PAYG target address windows', () => {
  it.each([1, 6, 11])(
    'loads batch-first page %i in one request even for 100000 rows',
    async (page) => {
      const { api, bills } = setup();
      const result = await load(api, page, 5);
      expect(result.totalCount).toBe(100_000);
      expect(result.rows).toHaveLength(5);
      expect(result.rows[0]?.HashKey).toBe(`bill-${(page - 1) * 5}`);
      expect(bills().map((request) => request.params?.CurrentPage)).toEqual([page]);
      expect(bills()[0]).toMatchObject({
        product: 'BssOpenAPI-V3',
        action: 'MaasListConsumeSummary',
        params: {
          CurrentPage: page,
          MaxResults: 5,
          Console: true,
          Granularity: 'DAILY',
          SortName: 'BillingDate',
          SortOrder: 'DESC',
          Nbid: nbid,
          ChargeTypes: ['postpaid'],
          StartBillingDate: '2026-11-01',
          EndBillingDate: '2026-11-05',
        },
      });
      for (const name of ['PrimaryKeys', 'NextBatchToken', 'NextToken', 'ZeroFilter'])
        expect(bills()[0]?.params).not.toHaveProperty(name);
    },
  );

  it('cold-jumps to page 9 size 5 using only pages 6 and 9 with opaque target addresses', async () => {
    const { api, bills } = setup();
    const result = await load(api, 9, 5);
    expect(result.rows.map((record) => record.HashKey)).toEqual([
      'bill-40',
      'bill-41',
      'bill-42',
      'bill-43',
      'bill-44',
    ]);
    expect(result.totalCount).toBe(100_000);
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6, 9]);
    expect(bills()[1]?.params?.PrimaryKeys).toEqual([
      'opaque-address-40',
      'opaque-address-41',
      'opaque-address-42',
      'opaque-address-43',
      'opaque-address-44',
    ]);
    for (const request of bills()) {
      expect(request.params?.MaxResults).toBe(5);
      expect(request.params).not.toHaveProperty('NextBatchToken');
      expect(request.params).not.toHaveProperty('NextToken');
    }
  });

  it.each([1, 100])(
    'uses actual display capacity %i rather than a fixed transfer size',
    async (size) => {
      const { api, bills } = setup();
      const result = await load(api, 4, size);
      expect(result.rows).toHaveLength(size);
      expect(bills().map((request) => request.params?.CurrentPage)).toEqual([1, 4]);
      expect(bills().map((request) => request.params?.MaxResults)).toEqual([size, size]);
    },
  );

  it('keeps complete batch keys after a target returns only its short key slice and caches pages', async () => {
    const { api, callFlatApi, bills } = setup(50);
    callFlatApi.mockImplementation(async (request) => {
      const response = backend(request, 50);
      if (request.params?.PrimaryKeys)
        response.PrimaryKeys = request.params.PrimaryKeys as string[];
      return response;
    });
    const cache: BillingPaygPageCache = {};
    await load(api, 9, 5, cache);
    expect((await load(api, 10, 5, cache)).rows[0]?.HashKey).toBe('bill-45');
    expect((await load(api, 6, 5, cache)).rows[0]?.HashKey).toBe('bill-25');
    expect((await load(api, 9, 5, cache)).rows[0]?.HashKey).toBe('bill-40');
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6, 9, 10]);
    expect(bills()[2]?.params?.PrimaryKeys).toEqual([
      'opaque-address-45',
      'opaque-address-46',
      'opaque-address-47',
      'opaque-address-48',
      'opaque-address-49',
    ]);
  });

  it('isolates page size, period, filter and account scopes in one supplied cache', async () => {
    const { api, bills } = setup(60);
    const cache: BillingPaygPageCache = {};
    await load(api, 9, 5, cache);
    await load(api, 9, 2, cache);
    await load(api, 9, 5, cache, { from: '2026-11-02' });
    await load(api, 9, 5, cache, { apiKeyId: 'historical-key' });
    const ctx = new BillingQueryContext();
    try {
      await loadBillingPaygRowsPage(
        api,
        ctx,
        validateBillingPaygOptions({ ...day, page: 9, pageSize: 5 }, now),
        '2688801000002',
        cache,
      );
    } finally {
      ctx.close();
    }
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([
      6, 9, 6, 9, 6, 9, 6, 9, 6, 9,
    ]);
    expect(bills()[2]?.params?.MaxResults).toBe(2);
    expect(bills()[4]?.params?.StartBillingDate).toBe('2026-11-02');
    expect(bills()[6]?.params?.ApiKeyIds).toEqual(['historical-key']);
    expect(bills()[8]?.params?.Nbid).toBe('2688801000002');
  });

  it('forwards all filters unchanged and does not compare composite fee codes literally to returned categories', async () => {
    const { api, callFlatApi, bills } = setup(42);
    callFlatApi.mockImplementation(async (request) => {
      const response = backend(request, 42);
      response.Data = response.Data.map((record) => ({
        ...record,
        CommodityCode: 'service+code,1',
        BaseModel: 'qwen-plus',
        WorkSpaceId: 'workspace-1',
        ApiKeyId: 'deleted-key',
        MaasType: 'deploy+code',
        LineItemCategory: 'Usage',
      }));
      return response;
    });
    const result = await load(
      api,
      9,
      5,
      {},
      {
        service: ['service+code,1'],
        model: ['qwen-plus'],
        workspaceId: 'workspace-1',
        apiKeyId: ['deleted-key'],
        productionStep: ['deploy+code'],
        feeType: ['Usage_UsageView'],
      },
    );
    expect(result.rows).toHaveLength(2);
    for (const request of bills())
      expect(request.params).toMatchObject({
        CommodityCodes: ['service+code,1'],
        CommodityCodeFilter: 'IN',
        BaseModels: ['qwen-plus'],
        WorkSpaceIds: ['workspace-1'],
        ApiKeyIds: ['deleted-key'],
        MaasTypes: ['deploy+code'],
        LineItemCategories: ['Usage_UsageView'],
      });
  });

  it.each([
    { total: 42, target: 9, pages: [6, 9], ids: ['bill-40', 'bill-41'] },
    { total: 26, target: 6, pages: [6], ids: ['bill-25'] },
    { total: 0, target: 9, pages: [6, 1], ids: [] },
    { total: 40, target: 9, pages: [6], ids: [] },
    { total: 3, target: 9, pages: [6], ids: [] },
  ])(
    'preserves backend total for tail/empty/out-of-range $total at page $target',
    async ({ total, target, pages, ids }) => {
      const { api, bills } = setup(total);
      const result = await load(api, target, 5);
      expect(result).toMatchObject({ totalCount: total });
      expect(result.rows.map((record) => record.HashKey)).toEqual(ids);
      expect(bills().map((request) => request.params?.CurrentPage)).toEqual(pages);
    },
  );

  it.each([
    { cached: false, requested: [6, 1, 11] },
    { cached: true, requested: [1, 6, 11] },
  ])(
    'preserves the positive total when later batches return zero (cached=$cached)',
    async ({ cached, requested }) => {
      const total = 9;
      const size = 5;
      const filter = { feeType: 'Usage_UsageView' };
      const { api, callFlatApi, bills } = setup(total);
      callFlatApi.mockImplementation(async (request) =>
        Number(request.params?.CurrentPage) > 1
          ? { Success: true, Data: [], TotalCount: 0, MaxResults: request.params?.MaxResults }
          : backend(request, total),
      );
      const cache: BillingPaygPageCache = {};
      if (cached) await load(api, 1, size, cache, filter);

      for (const page of [6, 11, 6])
        expect(await load(api, page, size, cache, filter)).toEqual({ rows: [], totalCount: total });
      expect(await load(api, 1, size, cache, filter)).toEqual({
        rows: [row(0), row(1), row(2), row(3), row(4)],
        totalCount: total,
      });
      expect(bills().map((request) => request.params?.CurrentPage)).toEqual(requested);
      for (const { params } of bills()) {
        expect(params).toMatchObject({
          Nbid: nbid,
          StartBillingDate: day.from,
          EndBillingDate: day.to,
          LineItemCategories: [filter.feeType],
          MaxResults: size,
        });
        expect(params).not.toHaveProperty('PrimaryKeys');
        expect(params).not.toHaveProperty('NextBatchToken');
      }
    },
  );

  it('preserves backend order within equal dates without HashKey or OtsKey sorting', async () => {
    const { api, callFlatApi } = setup(3);
    const ordered = [
      row(0, { HashKey: 'z' }),
      row(1, { HashKey: undefined, OtsKey: 'same' }),
      row(2, { HashKey: 'a' }),
    ];
    callFlatApi.mockImplementation(async (request) => ({ ...backend(request, 3), Data: ordered }));
    expect((await load(api, 1, 5)).rows).toEqual(ordered);
  });
});

describe('daily PAYG page validation and atomic cache publication', () => {
  it.each([
    ['not an object', null],
    ['array envelope', []],
    ['explicit failure', { Success: false }],
    ['unconfirmed success string', { Success: 'true' }],
    ['unconfirmed success null', { Success: null }],
    ['unconfirmed lowercase success', { success: false }],
    ['business failure', { Code: 'MockFailure' }],
    ['missing Data', { Data: undefined }],
    ['missing total', { TotalCount: undefined }],
    ['negative total', { TotalCount: -1 }],
    ['fractional total', { TotalCount: 10.5 }],
    ['capacity mismatch', { MaxResults: 100 }],
    ['missing capacity', { MaxResults: undefined }],
    ['missing keys', { PrimaryKeys: undefined }],
    ['truncated batch keys', { PrimaryKeys: ['only-one'] }],
    ['duplicate keys', { PrimaryKeys: Array.from({ length: 25 }, () => 'same') }],
    [
      'empty key',
      { PrimaryKeys: ['', ...Array.from({ length: 24 }, (_, index) => `key-${index}`)] },
    ],
    [
      'nonstring key',
      { PrimaryKeys: [1, ...Array.from({ length: 24 }, (_, index) => `key-${index}`)] },
    ],
    ['truncated Data', { Data: [row(25)] }],
    ['extra Data', { Data: Array.from({ length: 6 }, (_, index) => row(25 + index)) }],
    ['contradictory current page', { CurrentPage: 1 }],
    ['contradictory console mode', { Console: false }],
  ])('rejects %s without target dispatch or reusable cache entries', async (_, patch) => {
    const { api, callFlatApi, bills } = setup(50);
    const cache: BillingPaygPageCache = {};
    callFlatApi.mockImplementation(async (request) =>
      patch === null || Array.isArray(patch)
        ? patch
        : { ...backend(request, 50), ...(patch as Record<string, unknown>) },
    );
    await expect(load(api, 9, 5, cache)).rejects.toMatchObject({
      code: 'PROTOCOL_ERROR',
      exitCode: 1,
    });
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6]);
    callFlatApi.mockImplementation(async (request) => backend(request, 50));
    expect((await load(api, 9, 5, cache)).rows[0]?.HashKey).toBe('bill-40');
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6, 6, 9]);
  });

  it.each([
    'total drift',
    'truncated target',
    'conflicting identity',
    'model scope',
    'date scope',
    'transport failure',
  ])(
    'rejects %s on the target and retries both requests without publishing the seed',
    async (failure) => {
      const { api, callFlatApi, bills } = setup(50);
      const cache: BillingPaygPageCache = {};
      callFlatApi.mockImplementation(async (request) => {
        const response = backend(request, 50);
        if (request.params?.CurrentPage === 9) {
          if (failure === 'total drift') response.TotalCount = 51;
          if (failure === 'truncated target') response.Data = [row(40)];
          if (failure === 'conflicting identity')
            response.Data[0] = row(25, { RequireAmount: '999.00' });
          if (failure === 'model scope') response.Data[0] = row(40, { BaseModel: 'outside-model' });
          if (failure === 'date scope') response.Data[0] = row(40, { BillingDate: '2026-10-01' });
          if (failure === 'transport failure') throw new Error('Mock transport failure');
        }
        return response;
      });
      await expect(load(api, 9, 5, cache, { model: ['qwen-plus'] })).rejects.toBeDefined();
      callFlatApi.mockImplementation(async (request) => backend(request, 50));
      expect((await load(api, 9, 5, cache, { model: ['qwen-plus'] })).rows[0]?.HashKey).toBe(
        'bill-40',
      );
      expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6, 9, 6, 9]);
    },
  );

  it('rejects duplicate stable identities rather than accepting the expected raw row count', async () => {
    const { api, callFlatApi } = setup(5);
    callFlatApi.mockImplementation(async (request) => ({
      ...backend(request, 5),
      Data: Array.from({ length: 5 }, () => row(0)),
    }));
    await expect(load(api, 1, 5)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });

  it('cancels a pending target, ignores its late completion and performs a fresh retry', async () => {
    const { api, callFlatApi, bills } = setup(50);
    const cache: BillingPaygPageCache = {};
    const controller = new AbortController();
    let finish: (response: unknown) => void = () => {};
    callFlatApi.mockImplementation(async (request) =>
      request.params?.CurrentPage === 9
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : backend(request, 50),
    );
    const pending = load(api, 9, 5, cache, { signal: controller.signal });
    const stopped = expect(pending).rejects.toMatchObject({ code: 'INTERRUPTED', exitCode: 130 });
    await vi.advanceTimersByTimeAsync(0);
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6, 9]);
    controller.abort();
    await stopped;
    finish(backend(bills()[1]!, 50));
    await vi.advanceTimersByTimeAsync(0);
    callFlatApi.mockImplementation(async (request) => backend(request, 50));
    await load(api, 9, 5, cache);
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6, 9, 6, 9]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not dispatch or return cached success after the caller has cancelled', async () => {
    const { api, bills } = setup(5);
    const cache: BillingPaygPageCache = {};
    await load(api, 1, 5, cache);
    const controller = new AbortController();
    controller.abort();
    await expect(load(api, 1, 5, cache, { signal: controller.signal })).rejects.toMatchObject({
      exitCode: 130,
    });
    expect(bills()).toHaveLength(1);
  });
});

describe('daily command snapshots and monthly non-regression', () => {
  it('enriches only the selected page, shares command names/pages and isolates a new command', async () => {
    const { api, callFlatApi, metadata, bills } = setup(50);
    callFlatApi.mockImplementation(async (request) => {
      if (request.action === 'QueryAccountBaseInfoApi') return { Data: { NbId: nbid } };
      const response = backend(request, 50);
      response.Data = response.Data.map((record) => ({
        ...record,
        ApiKeyId: 'mock-key',
        RegionCode: request.params?.CurrentPage === 6 ? 'us-east-1' : 'ap-southeast-1',
      }));
      return response;
    });
    metadata.mockResolvedValue({
      items: [{ id: 'mock-key', description: 'Mock display key' }],
      total: 1,
    });
    const first = await getPaygBreakdown(api, { ...day, page: 9, pageSize: 5 }, now);
    expect(first.items).toHaveLength(5);
    expect(first.items[0]).toMatchObject({
      billItemId: 'bill-40',
      apiKeyId: 'mock-key',
      apiKeyDescription: 'Mock display key',
    });
    expect(metadata).toHaveBeenCalledTimes(1);
    expect(metadata).toHaveBeenCalledWith(expect.objectContaining({ region: 'ap-southeast-1' }));
    const next = await loadBillingPaygPage(first, 10, 5);
    expect(next.items[0]).toMatchObject({
      billItemId: 'bill-45',
      apiKeyId: 'mock-key',
      apiKeyDescription: 'Mock display key',
    });
    const back = await loadBillingPaygPage(next, 9, 5);
    expect(back.items).toEqual(first.items);
    expect(metadata).toHaveBeenCalledTimes(1);
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6, 9, 10]);
    await getPaygBreakdown(api, { ...day, page: 9, pageSize: 5 }, now);
    expect(metadata).toHaveBeenCalledTimes(2);
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([6, 9, 10, 6, 9]);
  });

  it('reuses verified bill rows but never caches cancelled enrichment and permits a clean retry', async () => {
    const { api, callFlatApi, metadata, bills } = setup(2);
    callFlatApi.mockImplementation(async (request) => {
      if (request.action === 'QueryAccountBaseInfoApi') return { Data: { NbId: nbid } };
      const response = backend(request, 2);
      response.Data = response.Data.map((record) => ({
        ...record,
        ApiKeyId: 'mock-key',
        RegionCode: 'ap-southeast-1',
        ...(request.params?.CurrentPage === 1 ? { ApiKeyDescription: 'Inline description' } : {}),
      }));
      return response;
    });
    const first = await getPaygBreakdown(api, { ...day, pageSize: 1 }, now);
    expect(first.items[0]).toMatchObject({
      billItemId: 'bill-0',
      apiKeyDescription: 'Inline description',
    });
    expect(metadata).not.toHaveBeenCalled();
    const controller = new AbortController();
    const ctx = new BillingQueryContext(controller.signal);
    let finish: (value: unknown) => void = () => {};
    metadata.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = loadBillingPaygPage(first, 2, 1, ctx);
    const stopped = expect(pending).rejects.toMatchObject({ code: 'INTERRUPTED', exitCode: 130 });
    await vi.advanceTimersByTimeAsync(0);
    expect(metadata).toHaveBeenCalledTimes(1);
    controller.abort();
    try {
      await stopped;
    } finally {
      ctx.close();
    }
    finish({ items: [{ id: 'mock-key', description: 'Cancelled stale description' }], total: 1 });
    await vi.advanceTimersByTimeAsync(0);
    metadata.mockResolvedValue({
      items: [{ id: 'mock-key', description: 'Trusted retry description' }],
      total: 1,
    });
    const retry = await loadBillingPaygPage(first, 2, 1);
    expect(retry.items[0]).toMatchObject({
      billItemId: 'bill-1',
      apiKeyId: 'mock-key',
      apiKeyDescription: 'Trusted retry description',
    });
    expect(JSON.stringify(retry)).not.toContain('Cancelled stale description');
    expect(metadata).toHaveBeenCalledTimes(2);
    // Verified bill rows remain reusable; cancelled metadata must be fetched again.
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('recovers API Key enrichment on a new page after the previous page times out', async () => {
    const { api, metadata, bills } = setupApiKeyPages();
    metadata
      .mockImplementationOnce(
        ({ signal }) =>
          new Promise((_, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      )
      .mockResolvedValueOnce({
        items: [{ id: 'mock-key', description: 'Recovered API Key description' }],
        total: 1,
      });
    const firstPage = getPaygBreakdown(api, { ...day, pageSize: 1 }, now);
    await vi.advanceTimersByTimeAsync(0);
    expect(metadata).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);

    const first = await firstPage;
    expect(metadata.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(first.pagination).toMatchObject({ page: 1, totalCount: 2, hasMore: true });
    expect(first.items).toMatchObject([
      { billItemId: 'bill-0', apiKeyId: 'mock-key', apiKeyDescription: null },
    ]);
    expect(first.diagnostics).toContainEqual(
      expect.objectContaining({ errorCode: 'NAME_UNAVAILABLE' }),
    );

    const next = await loadBillingPaygPage(first, 2, 1);
    expect(next.pagination).toMatchObject({ page: 2, totalCount: 2, hasMore: false });
    expect(next.items).toMatchObject([
      {
        billItemId: 'bill-1',
        apiKeyId: 'mock-key',
        apiKeyDescription: 'Recovered API Key description',
      },
    ]);
    expect(next.diagnostics ?? []).not.toContainEqual(
      expect.objectContaining({ errorCode: 'NAME_UNAVAILABLE' }),
    );
    expect(metadata).toHaveBeenCalledTimes(2);
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('loads the next bill page after exhausting the shared name lookup allowance', async () => {
    const { api, metadata, bills } = setupApiKeyPages();
    metadata.mockImplementation(async ({ data }) => {
      const offset = (Number(data.pageNo) - 1) * 100;
      return {
        total: 5_001,
        items: Array.from({ length: 100 }, (_, index) => ({
          id: offset + index === 0 ? 'mock-key' : `unused-key-${offset + index}`,
          description: 'Partial catalogue description',
        })),
      };
    });
    const first = await getPaygBreakdown(api, { ...day, pageSize: 1 }, now);
    expect(metadata).toHaveBeenCalledTimes(50);
    expect(metadata).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { pageNo: 50, pageSize: 100 } }),
    );
    expect(first.items).toMatchObject([
      { billItemId: 'bill-0', apiKeyId: 'mock-key', apiKeyDescription: null },
    ]);
    expect(first.diagnostics).toContainEqual(
      expect.objectContaining({ errorCode: 'NAME_UNAVAILABLE' }),
    );

    const next = await loadBillingPaygPage(first, 2, 1);
    expect(next.pagination).toMatchObject({ page: 2, totalCount: 2, hasMore: false });
    expect(next.items).toMatchObject([
      { billItemId: 'bill-1', apiKeyId: 'mock-key', apiKeyDescription: null },
    ]);
    expect(metadata).toHaveBeenCalledTimes(50);
    expect(bills().map((request) => request.params?.CurrentPage)).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('daily JSON has only page rows with precise/null amounts and an independent TaxFee row', async () => {
    const { api, callFlatApi } = setup(2);
    callFlatApi.mockImplementation(async (request) =>
      request.action === 'QueryAccountBaseInfoApi'
        ? { Data: { NbId: nbid } }
        : {
            ...backend(request, 2),
            Data: [
              row(0, { BaseModel: undefined, ListPrice: '1.000000000001', PromotionAmount: null }),
              row(1, {
                LineItemCategory: 'TaxFee',
                RequireAmount: '-0.000000000001',
                BaseModel: undefined,
              }),
            ],
          },
    );
    const result = await getPaygBreakdown(api, { ...day, pageSize: 5 }, now);
    const json = JSON.parse(JSON.stringify(result));
    expect(json.collectionCompleteness).toBe('page');
    expect(json).not.toHaveProperty('totals');
    expect(json).not.toHaveProperty('totalsScope');
    expect(json.items).toMatchObject([
      {
        billItemId: 'bill-0',
        model: null,
        pretaxPayableAmount: '0.123456789012',
        taxAmount: null,
        payableAmount: null,
        usageQuantity: '0.000000123456',
        listPrice: '1.000000000001',
        discountAmount: null,
      },
      {
        billItemId: 'bill-1',
        pretaxPayableAmount: null,
        taxAmount: '-0.000000000001',
        payableAmount: null,
      },
    ]);
    expect(json.diagnostics).toContainEqual(
      expect.objectContaining({ errorCode: 'INCOMPLETE_AMOUNT' }),
    );
    expect(json.diagnostics).not.toContainEqual(
      expect.objectContaining({ errorCode: 'INCOMPLETE_MODEL' }),
    );
    expect(result.pagination).toEqual({ page: 1, pageSize: 5, totalCount: 2, hasMore: false });
  });

  it.each([
    {
      name: 'unknown pretax with known independent tax',
      records: [
        row(0, { RequireAmount: '' }),
        row(1, { LineItemCategory: 'TaxFee', RequireAmount: '0.25' }),
      ],
      tax: '0.25',
    },
    {
      name: 'unclassified charge with known independent tax',
      records: [
        row(0, { LineItemCategory: 'TaxFee', RequireAmount: '5.00' }),
        row(1, { LineItemCategory: undefined, RequireAmount: '10.00' }),
      ],
      tax: '5.00',
    },
  ])(
    'monthly rows preserve $name without turning unknown values into zero',
    async ({ records, tax }) => {
      const { api, callFlatApi, bills } = setup();
      callFlatApi.mockImplementation(async (request) =>
        request.action === 'QueryAccountBaseInfoApi'
          ? { Data: { NbId: nbid } }
          : { Data: records, TotalCount: 2, MaxResults: 100 },
      );
      const result = await getPaygBreakdown(
        api,
        { granularity: 'month', from: '2026-11', to: '2026-11' },
        now,
      );
      expect(result.collectionCompleteness).toBe('complete');
      expect(result.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            model: 'qwen-plus',
            pretaxPayableAmount: null,
            taxAmount: null,
          }),
          expect.objectContaining({ model: null, pretaxPayableAmount: null, taxAmount: tax }),
        ]),
      );
      expect(result).not.toHaveProperty('totals');
      expect(bills()).toHaveLength(1);
    },
  );

  it('monthly collection still aggregates all models and independent tax, then slices offline', async () => {
    const { api, callFlatApi, bills } = setup();
    const records = [
      row(0, { RequireAmount: '0.10' }),
      row(1, { RequireAmount: '0.20' }),
      row(2, { LineItemCategory: 'TaxFee', RequireAmount: '0.05', BaseModel: undefined }),
      row(3, { RequireAmount: '0.07', BaseModel: undefined }),
    ];
    callFlatApi.mockImplementation(async (request) =>
      request.action === 'QueryAccountBaseInfoApi'
        ? { Data: { NbId: nbid } }
        : { Data: records, TotalCount: records.length, MaxResults: 100 },
    );
    const result = await getPaygBreakdown(
      api,
      { granularity: 'month', from: '2026-11', to: '2026-11', pageSize: 1 },
      now,
    );
    expect(result.collectionCompleteness).toBe('complete');
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
    expect(result.pagination.totalCount).toBe(3);
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({ errorCode: 'INCOMPLETE_MODEL' }),
    );
    const full = await loadBillingPaygPage(result, 1, 100);
    expect(full.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: 'qwen-plus',
          pretaxPayableAmount: '0.30',
          payableAmount: null,
        }),
        expect.objectContaining({
          model: null,
          pretaxPayableAmount: null,
          taxAmount: '0.05',
          payableAmount: null,
        }),
        expect.objectContaining({
          model: null,
          pretaxPayableAmount: '0.07',
          taxAmount: null,
        }),
      ]),
    );
    expect(full).not.toHaveProperty('totals');
    expect(bills()).toHaveLength(1);
  });
});
