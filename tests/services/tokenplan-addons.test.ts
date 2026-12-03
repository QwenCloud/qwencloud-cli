import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../src/api/api-client.js';
import { parseSoloAddons } from '../../src/api/parsers/solo-addons.js';
import { parseTeamAddons } from '../../src/api/parsers/team-addons.js';
import { buildCsDataRequest } from '../../src/api/adapters/cs-data-adapter.js';
import {
  TokenPlanAddonsService,
  validateTokenPlanAddonsOptions,
} from '../../src/services/tokenplan-addons-service.js';

const start = Date.parse('2026-10-01T00:00:00.000Z');
const end = Date.parse('2026-12-01T00:00:00.000Z');
const soloCode = 'sfm_tokenplansoloaddon_public_intl';

function soloItem(overrides: Record<string, unknown> = {}) {
  return {
    orderId: 'mock-addon-001',
    status: 'ACTIVE',
    startTime: start,
    endTime: end,
    totalCredits: '100.00',
    remainingCredits: '50.00',
    ...overrides,
  };
}
function soloPage(items: Record<string, unknown>[], total = items.length, page = 1, pageSize = 10) {
  return {
    code: 'SUCCESS',
    success: true,
    commodityCode: soloCode,
    data: { items, total, pageNum: page, pageSize },
  };
}
function teamItem(overrides: Record<string, unknown> = {}) {
  return {
    InstanceCode: 'mock-team-addon-001',
    Status: 'NORMAL',
    EquityList: [
      {
        EquityType: 'CREDITS',
        CycleStartTime: start,
        CycleEndTime: end,
        CycleTotalValue: '100.00',
        CycleSurplusValue: '25.00',
        Unit: 'Credits',
      },
    ],
    ...overrides,
  };
}
function teamPage(items: Record<string, unknown>[], total = items.length, page = 1, pageSize = 10) {
  return { Success: true, Data: { Items: items, Total: total, PageNo: page, PageSize: pageSize } };
}
interface FlatRequest {
  product: string;
  action: string;
  params?: Record<string, unknown>;
  signal?: AbortSignal;
}
function makeApi() {
  const callFlatApi = vi.fn<(request: FlatRequest) => Promise<unknown>>();
  const callCsDataApi = vi.fn();
  return {
    api: { callFlatApi, callCsDataApi } as unknown as ApiClient,
    callFlatApi,
    callCsDataApi,
  };
}
afterEach(() => vi.useRealTimers());

describe('Independent add-on parsers', () => {
  it('parses individual credits and millisecond lifecycle values without reclassifying zero as expired', () => {
    const result = parseSoloAddons(soloPage([soloItem({ remainingCredits: '0.00' })]));
    expect(result.items).toEqual([
      {
        addonId: 'mock-addon-001',
        status: 'active',
        startAt: '2026-10-01T00:00:00.000Z',
        endAt: '2026-12-01T00:00:00.000Z',
        totalCredits: '100',
        remainingCredits: '0',
        remainingPct: 0,
      },
    ]);
    expect(result.totalCount).toBe(1);
  });

  it('parses team lifecycle statuses independently of the parent package', () => {
    const result = parseTeamAddons(
      teamPage([
        teamItem({ Status: 'STOP' }),
        teamItem({ InstanceCode: 'mock-refund-addon', Status: 'REFUNDED' }),
      ]),
    );
    expect(result.items[0]).toMatchObject({
      addonId: 'mock-team-addon-001',
      status: 'expired',
      totalCredits: '100',
      remainingCredits: '25',
      remainingPct: 25,
    });
    expect(result.items[1]).toMatchObject({ addonId: 'mock-refund-addon', status: 'refunded' });
  });

  it('chooses the unique Credits equity even when a non-Credits equity appears first', () => {
    const result = parseTeamAddons(
      teamPage([
        teamItem({
          EquityList: [
            {
              EquityType: 'TOKENS',
              CycleTotalValue: '9999',
              CycleSurplusValue: '9999',
              Unit: 'Tokens',
            },
            {
              EquityType: 'CREDITS',
              EquityCode: 'mock-independent-equity',
              CycleStartTime: start,
              CycleEndTime: end,
              CycleTotalValue: '100.00',
              CycleSurplusValue: '25.00',
              Unit: 'Credits',
            },
          ],
        }),
      ]),
    );
    expect(result.items[0]).toMatchObject({ totalCredits: '100', remainingCredits: '25' });
  });

  it.each([
    {
      equities: [
        {
          EquityType: 'TOKENS',
          EquityCode: 'CREDITS',
          CycleTotalValue: '100',
          CycleSurplusValue: '25',
        },
      ],
    },
    {
      equities: [
        { EquityType: 'CREDITS', CycleTotalValue: '100', CycleSurplusValue: '25', Unit: 'Tokens' },
      ],
    },
    {
      equities: [
        { EquityType: 'CREDITS', CycleTotalValue: '100', CycleSurplusValue: '25' },
        { EquityType: 'CREDITS', CycleTotalValue: '200', CycleSurplusValue: '50' },
      ],
    },
  ])('keeps conflicting team Credits metadata unknown', ({ equities }) => {
    const result = parseTeamAddons(teamPage([teamItem({ EquityList: equities })]));
    expect(result.items[0]).toMatchObject({
      totalCredits: null,
      remainingCredits: null,
      remainingPct: null,
    });
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  it('keeps malformed individual amounts and reversed lifecycle values unknown', () => {
    const result = parseSoloAddons(
      soloPage([
        soloItem({ totalCredits: 'bad', remainingCredits: '', startTime: end, endTime: start }),
      ]),
    );
    expect(result.items[0]).toMatchObject({
      totalCredits: null,
      remainingCredits: null,
      remainingPct: null,
      startAt: null,
      endAt: null,
    });
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  it('rejects incompatible product identifiers and successful-looking missing arrays', () => {
    expect(() =>
      parseSoloAddons({ ...soloPage([]), commodityCode: 'sfm_tokenplanteamsaddon_dp_intl' }),
    ).toThrow();
    expect(() =>
      parseTeamAddons({ Success: true, Data: { Total: 0, PageNo: 1, PageSize: 10 } }),
    ).toThrow();
    expect(() => parseSoloAddons({ code: 'SUCCESS', success: true, data: { total: 0 } })).toThrow();
  });
});

describe('Edition-specific add-on queries', () => {
  it('sorts active transport pages by purchase time before display pagination', async () => {
    const rows = [
      teamItem({
        InstanceCode: 'zero',
        StartTime: 2000,
        EquityList: [{ ...teamItem().EquityList[0], CycleSurplusValue: '0' }],
      }),
      teamItem({ InstanceCode: 'limit', Status: 'LIMIT', StartTime: 1000 }),
      teamItem({ InstanceCode: 'late', StartTime: 4000 }),
      teamItem({ InstanceCode: 'early', StartTime: 3000 }),
    ];
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'GetUserInstanceSummary') return { Success: true, Data: [] };
      expect(params?.statusListStr).toBe('["NORMAL","LIMIT"]');
      const p = Number(params?.PageNo),
        size = Number(params?.PageSize);
      return teamPage(rows.slice((p - 1) * size, p * size), rows.length, p, size);
    });
    const service = new TokenPlanAddonsService(api);
    const first = await service.list({ edition: 'team', pageSize: 2 });
    const second = await service.list({ edition: 'team', pageSize: 2, page: 2 });
    expect(first.items?.map((item) => item.addonId)).toEqual(['early', 'late']);
    expect(second.items?.map((item) => item.addonId)).toEqual(['limit', 'zero']);
    expect(first.pagination).toEqual({ page: 1, pageSize: 2, totalCount: 4, hasMore: true });
    expect(second.items?.[1]).toMatchObject({ status: 'active', remainingCredits: '0' });
    expect(first.items?.[0]).not.toHaveProperty('purchaseAt');
    expect(first.items?.[0].startAt).toBe(new Date(start).toISOString());
  });
  it('uses the exact team state group and omits individual product and locale parameters', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'GetUserInstanceSummary') return { Success: true, Data: [] };
      return teamPage([teamItem()], 1, Number(params?.PageNo), Number(params?.PageSize));
    });
    const result = await new TokenPlanAddonsService(api).list({
      edition: 'team',
      status: 'active',
    });
    const request = callFlatApi.mock.calls.find(
      ([item]) => item.action === 'PageQuerySubscriptionPackDetail',
    )?.[0];
    expect(request).toMatchObject({
      product: 'ModelStudio',
      action: 'PageQuerySubscriptionPackDetail',
      params: {
        PageNo: 1,
        PageSize: 10,
        SortType: 'GMT_MODIFIED_DESC',
        statusListStr: JSON.stringify(['NORMAL', 'LIMIT']),
      },
    });
    expect(request?.params).not.toHaveProperty('Locale');
    expect(request?.params).not.toHaveProperty('ProductCode');
    expect(result.parent).toBeNull();
    expect(result.items?.[0]).toMatchObject({ addonId: 'mock-team-addon-001', status: 'active' });
  });

  it('keeps a complete team empty set as null items and an exact zero count', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'GetUserInstanceSummary' ? { Success: true, Data: [] } : teamPage([]),
    );
    const result = await new TokenPlanAddonsService(api).list({ edition: 'team' });
    expect(result).toMatchObject({
      parent: null,
      items: null,
      pagination: { page: 1, pageSize: 10, totalCount: 0, hasMore: false },
      completeness: 'complete',
      exitCode: 0,
    });
  });

  it('does not accept a team row outside an exact addon ID filter', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'GetUserInstanceSummary'
        ? { Success: true, Data: [] }
        : teamPage([teamItem({ InstanceCode: 'mock-addon-other' })]),
    );
    const result = await new TokenPlanAddonsService(api).list({
      edition: 'team',
      addonId: 'mock-team-addon-001',
    });
    expect(result.exitCode).toBe(1);
    expect(result.completeness).not.toBe('complete');
    expect(result.pagination.totalCount).toBeNull();
  });

  it('validates edition-specific statuses before any external request', () => {
    expect(() =>
      validateTokenPlanAddonsOptions({ edition: 'individual', status: 'expired' }),
    ).toThrow();
    expect(() => validateTokenPlanAddonsOptions({ edition: 'team', pageSize: 101 })).toThrow();
    expect(validateTokenPlanAddonsOptions({ edition: 'individual', status: 'all' })).toMatchObject({
      edition: 'individual',
      status: 'all',
      page: 1,
      pageSize: 10,
    });
  });

  it('cancels before any add-on or parent dependency dispatch', async () => {
    const { api, callFlatApi, callCsDataApi } = makeApi();
    const controller = new AbortController();
    controller.abort();
    await expect(
      new TokenPlanAddonsService(api).list({ edition: 'team', signal: controller.signal }),
    ).rejects.toMatchObject({ exitCode: 130 });
    expect(callFlatApi).not.toHaveBeenCalled();
    expect(callCsDataApi).not.toHaveBeenCalled();
  });

  it('rejects an incompatible edition status in the real service before any request', async () => {
    const { api, callFlatApi, callCsDataApi } = makeApi();
    await expect(
      new TokenPlanAddonsService(api).list({ edition: 'individual', status: 'expired' }),
    ).rejects.toMatchObject({ exitCode: 4 });
    expect(callFlatApi).not.toHaveBeenCalled();
    expect(callCsDataApi).not.toHaveBeenCalled();
  });

  it('collects all individual transport pages before matching a short ID and display pagination', async () => {
    const { api, callFlatApi, callCsDataApi } = makeApi();
    const transportPages: Array<Record<string, unknown> | undefined> = [];
    callCsDataApi.mockImplementation(
      async (request: {
        api: string;
        data?: Record<string, unknown>;
        parse: (raw: unknown) => unknown;
      }) => {
        if (request.api.endsWith('/subscription'))
          return request.parse({ code: 'SUCCESS', success: true, data: null });
        buildCsDataRequest({ api: request.api, data: request.data });
        transportPages.push(request.data);
        const current = Number(request.data?.pageNum);
        const size = Number(request.data?.pageSize);
        return request.parse(
          soloPage(
            current === 1
              ? Array.from({ length: 50 }, (_, index) =>
                  soloItem({ orderId: `mock-addon-${index}` }),
                )
              : [
                  soloItem({
                    orderId: 'sfm_tokenplansoloaddon_public_intl-abcdef01',
                    remainingCredits: '0.00',
                  }),
                ],
            51,
            current,
            size,
          ),
        );
      },
    );
    const result = await new TokenPlanAddonsService(api).list({
      edition: 'individual',
      addonId: 'abcdef01',
      page: 1,
      pageSize: 1,
    });
    expect(transportPages).toHaveLength(2);
    expect(transportPages[0]).toMatchObject({
      commodityCode: soloCode,
      status: ['ACTIVE'],
      pageNum: 1,
      pageSize: 50,
    });
    expect(transportPages[1]).toMatchObject({ pageNum: 2, pageSize: 50 });
    expect(result).toMatchObject({
      parent: null,
      pagination: { page: 1, pageSize: 1, totalCount: 1, hasMore: false },
      completeness: 'complete',
      exitCode: 0,
    });
    expect(result.items?.[0]).toMatchObject({
      addonId: 'sfm_tokenplansoloaddon_public_intl-abcdef01',
      remainingCredits: '0',
      status: 'active',
    });
    expect(callFlatApi).not.toHaveBeenCalled();
  });

  it('keeps team parent fields unknown rather than borrowing individual subscription fields', async () => {
    const { api, callFlatApi, callCsDataApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'GetUserInstanceSummary')
        return { Success: true, Data: [{ SpecType: 'standard', Quantity: 1 }] };
      if (action === 'GetSeatSubscriptionSummary') return { Success: true, Data: { EndTime: end } };
      return teamPage([]);
    });
    const result = await new TokenPlanAddonsService(api).list({ edition: 'team' });
    expect(result.parent).toEqual({
      edition: 'team',
      commodityCode: 'sfm_tokenplanteams_dp_intl',
      subscriptionId: null,
      tier: null,
      status: 'active',
      endAt: '2026-12-01T00:00:00.000Z',
    });
    expect(callCsDataApi).not.toHaveBeenCalled();
  });
});

describe('Configured individual add-on commodity', () => {
  it.each([1, 10, 100])(
    'uses a fixed transfer capacity with display page size %i and orders unknown Credits last',
    async (pageSize) => {
      const { api, callCsDataApi } = makeApi();
      callCsDataApi.mockImplementation(
        async (request: {
          api: string;
          data?: Record<string, unknown>;
          parse: (value: unknown) => unknown;
        }) =>
          request.api.endsWith('/subscription')
            ? request.parse({ code: 'SUCCESS', success: true, data: null })
            : request.parse(
                soloPage(
                  [
                    soloItem({
                      orderId: 'mock-unknown',
                      remainingCredits: 'invalid',
                      startTime: start - 1000,
                    }),
                    soloItem({
                      orderId: 'mock-zero',
                      remainingCredits: '0.00',
                      startTime: start - 500,
                    }),
                    soloItem({
                      orderId: 'mock-positive',
                      remainingCredits: '2.50',
                      startTime: start + 500,
                    }),
                  ],
                  3,
                  1,
                  50,
                ),
              ),
      );
      const service = new TokenPlanAddonsService(api);
      const result = await service.list({ edition: 'individual', pageSize });
      expect(callCsDataApi).toHaveBeenCalledTimes(2);
      expect(callCsDataApi.mock.calls[1]![0].data).toMatchObject({ pageNum: 1, pageSize: 50 });
      expect(result.items?.[0]).toMatchObject({
        addonId: 'mock-positive',
        remainingCredits: '2.5',
      });
      if (pageSize > 1) {
        expect(result.items?.map((item) => item.addonId)).toEqual([
          'mock-positive',
          'mock-zero',
          'mock-unknown',
        ]);
        expect(result.items?.[2]?.remainingCredits).toBeNull();
      }
      expect(result.pagination).toMatchObject({ pageSize, totalCount: 3 });
    },
  );
  it('uses one site configuration for request routing, parsing, short IDs and order classification', async () => {
    const configuredCode = 'sfm_mockconfigured_public_intl';
    const configuredId = `${configuredCode}-mock-configured-id`;
    vi.resetModules();
    vi.doMock('../../src/site.js', async () => {
      const actual = await vi.importActual<typeof import('../../src/site.js')>('../../src/site.js');
      return {
        ...actual,
        site: {
          ...actual.site,
          features: {
            ...actual.site.features,
            tokenPlanCommodityCodes: {
              ...actual.site.features.tokenPlanCommodityCodes,
              soloAddon: configuredCode,
            },
          },
        },
      };
    });
    try {
      const [adapter, parser, addons, orders] = await Promise.all([
        import('../../src/api/adapters/cs-data-adapter.js'),
        import('../../src/api/parsers/solo-addons.js'),
        import('../../src/services/tokenplan-addons-service.js'),
        import('../../src/services/subscription-orders.js'),
      ]);
      const addonApi = 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/list';
      const data = { commodityCode: configuredCode, status: ['ACTIVE'], pageNum: 1, pageSize: 10 };
      const request = adapter.buildCsDataRequest({ api: addonApi, data });
      const form = new URLSearchParams(request.body);
      expect(JSON.parse(form.get('params')!).Data.commodityCode).toBe(configuredCode);
      expect(() =>
        adapter.buildCsDataRequest({ api: addonApi, data: { ...data, commodityCode: soloCode } }),
      ).toThrow();
      const response = {
        ...soloPage([soloItem({ orderId: configuredId })]),
        commodityCode: configuredCode,
      };
      expect(parser.parseSoloAddons(response).items[0]?.addonId).toBe(configuredId);
      expect(() => parser.parseSoloAddons({ ...response, commodityCode: soloCode })).toThrow();

      const { api, callFlatApi, callCsDataApi } = makeApi();
      callCsDataApi.mockImplementation(
        async (options: {
          api: string;
          data?: Record<string, unknown>;
          parse: (raw: unknown) => unknown;
        }) => {
          if (options.api.endsWith('/subscription'))
            return options.parse({ code: 'SUCCESS', success: true, data: null });
          adapter.buildCsDataRequest({ api: options.api, data: options.data });
          return options.parse({
            ...response,
            data: { ...response.data, pageSize: options.data?.pageSize },
          });
        },
      );
      const result = await new addons.TokenPlanAddonsService(api).list({
        edition: 'individual',
        addonId: 'mock-configured-id',
      });
      expect(result.items?.[0]?.addonId).toBe(configuredId);
      expect(result.exitCode).toBe(0);
      expect(
        callCsDataApi.mock.calls.find(([options]) => options.api === addonApi)?.[0].data,
      ).toEqual({ ...data, pageSize: 50 });

      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: '2688801000001' } };
        return {
          Data: [
            {
              OrderId: 'mock-configured-order',
              CommodityCode: configuredCode,
              CommodityName: 'Mock configured product',
              OrderType: 'BUY',
              OrderStatus: 'PAID',
              GmtCreate: '2026-11-01T00:00:00Z',
              PayAmount: '1.00',
              Currency: 'USD',
            },
          ],
          TotalCount: 1,
          PageSize: 20,
          CurrentPage: 1,
        };
      });
      const orderResult = await orders.querySubscriptionOrders(api, {
        commodityCodeList: configuredCode,
        page: 1,
        pageSize: 20,
      });
      expect(orderResult.orders[0]?.orderId).toBe('mock-configured-order');
      expect(orderResult.orders[0]?.billingTerm).toBeNull();
      expect(
        callFlatApi.mock.calls.find(([options]) => options.action === 'QueryOrderList')?.[0].params
          ?.CommodityCodeList,
      ).toBe(configuredCode);
      expect(callFlatApi).toHaveBeenCalledTimes(2);
    } finally {
      vi.doUnmock('../../src/site.js');
      vi.resetModules();
    }
  });
});
