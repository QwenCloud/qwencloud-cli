import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from 'commander';
import type {
  ApiClient,
  CallCsDataApiOptions,
  CallFlatApiOptions,
} from '../../../src/api/api-client.js';
import { createClient } from '../../../src/api/client.js';
import type { ServiceContainer } from '../../../src/services/index.js';
import { SubscriptionService } from '../../../src/services/subscription-service.js';
import { SubscriptionTokenPlanService } from '../../../src/services/subscription-tokenplan-service.js';
import { TokenPlanAddonsService } from '../../../src/services/tokenplan-addons-service.js';
import { registerSubscriptionOrdersCommand } from '../../../src/commands/subscription/orders.js';
import { registerSubscriptionTokenPlanCommands } from '../../../src/commands/subscription/tokenplan/index.js';
import { applyExitOverride } from '../../../src/cli.js';
import { CliError } from '../../../src/utils/errors.js';
import { runCommand, type RunResult } from '../../helpers/run-command.js';

const { authenticated } = vi.hoisted(() => ({ authenticated: vi.fn() }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: authenticated }));
vi.mock('../../../src/config/manager.js', async () => {
  const { CONFIG_DEFAULTS } = await import('../../../src/config/schema.js');
  return { getEffectiveConfig: () => ({ ...CONFIG_DEFAULTS }) };
});
vi.mock('../../../src/services/index.js', () => ({ createServices: () => services }));

const nbid = '2688801000001';
const solo = 'sfm_tokenplansolo_public_intl';
const soloAddon = 'sfm_tokenplansoloaddon_public_intl';
const team = 'sfm_tokenplanteams_dp_intl';
const teamAddon = 'sfm_tokenplanteamsaddon_dp_intl';
const allCommodities = `${solo},${soloAddon},${team},${teamAddon}`;
const soloListApi = 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/list';
const soloParentApi = 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription';
const callFlatApi = vi.fn<(request: CallFlatApiOptions) => Promise<unknown>>();
const callCsDataApi = vi.fn<(request: CallCsDataApiOptions<unknown>) => Promise<unknown>>();
const network = vi.fn(() => {
  throw new Error('Unexpected network access');
});
const api = { callFlatApi, callCsDataApi } as unknown as ApiClient;
let services: Pick<
  ServiceContainer,
  'subscriptionService' | 'subscriptionTokenPlanService' | 'tokenPlanAddonsService'
>;
const getClient = vi.fn(createClient);

function build(program: Command) {
  const subscription = program.command('subscription');
  registerSubscriptionOrdersCommand(subscription, getClient);
  registerSubscriptionTokenPlanCommands(subscription, getClient);
  applyExitOverride(program);
}
const seatsCommand = ['subscription', 'tokenplan', 'seats'];
const ordersCommand = ['subscription', 'orders'];
const addonsCommand = ['subscription', 'tokenplan', 'addons', 'list'];
const run = (command: string[], flags: string[] = []) =>
  runCommand(build, [...command, ...flags, '--format', 'json']);
function json(result: RunResult) {
  expect(result.exitCode).toBeUndefined();
  expect(result.stderr).toBe('');
  return JSON.parse(result.stdout);
}
function invalid(result: RunResult) {
  expect(result.exitCode).toBe(4);
  expect(result.stdout).toBe('');
  expect(JSON.parse(result.stderr)).toMatchObject({
    error: { code: 'INVALID_ARGUMENT', exit_code: 4 },
  });
  expect(authenticated).not.toHaveBeenCalled();
  expect(getClient).not.toHaveBeenCalled();
  expect(callFlatApi).not.toHaveBeenCalled();
  expect(callCsDataApi).not.toHaveBeenCalled();
}
function requests(action: string) {
  return callFlatApi.mock.calls
    .map(([request]) => request)
    .filter((request) => request.action === action);
}

beforeEach(() => {
  vi.clearAllMocks();
  callFlatApi.mockReset();
  callCsDataApi.mockReset();
  authenticated.mockReset();
  authenticated.mockResolvedValue({});
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-05T08:00:00.000Z'));
  vi.stubGlobal('fetch', network);
  services = {
    subscriptionService: new SubscriptionService(
      api,
      {} as ConstructorParameters<typeof SubscriptionService>[1],
      {} as ConstructorParameters<typeof SubscriptionService>[2],
      {} as ConstructorParameters<typeof SubscriptionService>[3],
    ),
    subscriptionTokenPlanService: new SubscriptionTokenPlanService(api),
    tokenPlanAddonsService: new TokenPlanAddonsService(api),
  };
});
afterEach(() => {
  for (const [request] of callFlatApi.mock.calls) {
    expect([
      'GetSubscriptionSeatDetails',
      'GetSubscriptionDetail',
      'QueryAccountBaseInfoApi',
      'QueryOrderList',
      'QueryOrderDetail',
      'QueryRefundOrderDetail',
      'GetUserInstanceSummary',
      'PageQuerySubscriptionPackDetail',
    ]).toContain(request.action);
  }
  for (const [request] of callCsDataApi.mock.calls)
    expect([soloListApi, soloParentApi]).toContain(request.api);
  expect(network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function seat(id: string, overrides: Record<string, unknown> = {}) {
  return {
    InstanceCode: `mock-instance-${id}`,
    SeatId: `mock-seat-${id}`,
    ProductCode: team,
    SpecType: 'pro',
    Status: 'NORMAL',
    AssignedStatus: 'ASSIGNED',
    AccountId: 'mock-member',
    AccountName: 'Mock member',
    EquityList: [
      { EquityType: 'CREDITS', Unit: 'Credits', CycleTotalValue: '100', CycleSurplusValue: '25' },
    ],
    ...overrides,
  };
}
function seatPage(items: Record<string, unknown>[], total: number, page: number, size: number) {
  return { Success: true, Data: { Items: items, Total: total, PageNo: page, PageSize: size } };
}
function mockSeats(
  pages: Record<string, unknown>[][],
  total: number,
  legacy: Record<string, unknown>[],
) {
  callFlatApi.mockImplementation(async ({ action, params }) => {
    if (action === 'GetSubscriptionSeatDetails')
      return seatPage(
        pages[Number(params?.PageNo) - 1]!,
        total,
        Number(params?.PageNo),
        Number(params?.PageSize),
      );
    if (action === 'GetSubscriptionDetail')
      return { Data: { SubscriptionList: legacy, TotalCount: legacy.length } };
    throw new Error(`Unexpected read: ${action}`);
  });
}
function seatRequest(page: number, size: number, type?: string) {
  return {
    PageNo: page,
    PageSize: size,
    ...(type ? { SeatType: type } : {}),
    SortType: 'GMT_MODIFIED_DESC',
    Locale: 'en-US',
  };
}

describe('Registered seat filters through the real service', () => {
  it.each(['standard', 'pro', 'max'])(
    'sends --seat-type %s with display pagination and publishes canonical assignment',
    async (type) => {
      const selected = seat('selected', { SpecType: type });
      mockSeats([[], [selected]], 3, [selected]);
      const payload = json(
        await run(seatsCommand, ['--seat-type', type, '--page', '2', '--page-size', '2']),
      );
      expect(payload).toMatchObject({
        page: { current: 2, size: 2, total: 3 },
        filter: { specType: type, seatType: type, status: 'all' },
        pagination: { page: 2, pageSize: 2, totalCount: 3, hasMore: false },
        diagnostics: [],
      });
      expect(payload.items).toHaveLength(1);
      expect(payload.items[0]).toMatchObject({
        instanceCode: 'mock-instance-selected',
        seatType: type,
        assignmentStatus: 'assigned',
        memberId: 'mock-member',
      });
      expect(requests('GetSubscriptionSeatDetails')).toHaveLength(1);
      expect(requests('GetSubscriptionSeatDetails')[0]).toMatchObject({
        product: 'ModelStudio',
        params: seatRequest(2, 2, type),
      });
      expect(requests('GetSubscriptionSeatDetails')[0].params).toEqual(seatRequest(2, 2, type));
      expect(authenticated).toHaveBeenCalledOnce();
    },
  );

  it.each(['assigned', 'unassigned'])(
    'scans two transport pages before --assignment %s and then displays page two',
    async (assignment) => {
      const opposite = assignment === 'assigned' ? 'UNASSIGNED' : 'ASSIGNED';
      const prefix = Array.from({ length: 100 }, (_, i) =>
        seat(`prefix-${i}`, { AssignedStatus: opposite }),
      );
      const matches = [
        seat('first', { AssignedStatus: assignment.toUpperCase() }),
        seat('second', { AssignedStatus: assignment.toUpperCase() }),
      ];
      mockSeats([prefix, matches], 102, matches);
      const payload = json(
        await run(seatsCommand, [
          '--seat-type',
          'pro',
          '--assignment',
          assignment,
          '--page',
          '2',
          '--page-size',
          '1',
        ]),
      );
      expect(payload.page).toEqual({ current: 2, size: 1, total: 2 });
      expect(payload.pagination).toEqual({ page: 2, pageSize: 1, totalCount: 2, hasMore: false });
      expect(payload.filter).toMatchObject({ specType: 'pro', seatType: 'pro', assignment });
      expect(payload.items).toHaveLength(1);
      expect(payload.items[0]).toMatchObject({
        instanceCode: 'mock-instance-second',
        assignmentStatus: assignment,
      });
      expect(payload.diagnostics).toEqual([]);
      expect(requests('GetSubscriptionSeatDetails').map((request) => request.params)).toEqual([
        seatRequest(1, 100, 'pro'),
        seatRequest(2, 100, 'pro'),
      ]);
    },
  );

  it.each([false, true])(
    'matches an exact member after a complete scan with explicit assignment filter=%s',
    async (assignedOnly) => {
      const stale = seat('stale', {
        AccountId: 'mock-target',
        AssignedStatus: 'UNASSIGNED',
      });
      const prefix = [
        stale,
        ...Array.from({ length: 99 }, (_, i) =>
          seat(`prefix-${i}`, { AccountId: 'mock-target-extra' }),
        ),
      ];
      const matches = [
        seat('first', { AccountId: 'mock-target' }),
        seat('second', { AccountId: 'mock-target' }),
      ];
      mockSeats([prefix, matches], 102, [stale, ...matches]);
      const payload = json(
        await run(seatsCommand, [
          '--member-id',
          'mock-target',
          ...(assignedOnly ? ['--assignment', 'assigned'] : []),
          '--page',
          '2',
          '--page-size',
          '1',
        ]),
      );
      expect(requests('GetSubscriptionSeatDetails').map((request) => request.params)).toEqual([
        seatRequest(1, 100),
        seatRequest(2, 100),
      ]);
      expect(payload.page).toEqual({ current: 2, size: 1, total: assignedOnly ? 2 : 3 });
      expect(payload.pagination).toEqual({
        page: 2,
        pageSize: 1,
        totalCount: assignedOnly ? 2 : 3,
        hasMore: !assignedOnly,
      });
      expect(payload.filter).toMatchObject({ specType: null, memberId: 'mock-target' });
      if (assignedOnly) expect(payload.filter.assignment).toBe('assigned');
      else expect(payload.filter).not.toHaveProperty('assignment');
      expect(payload.items).toHaveLength(1);
      expect(payload.items[0]).toMatchObject({
        instanceCode: assignedOnly ? 'mock-instance-second' : 'mock-instance-first',
        memberId: 'mock-target',
        assignmentStatus: 'assigned',
      });
      expect(payload.diagnostics).toEqual([]);
    },
  );

  it('publishes a precise empty local filter result without fetching compatibility data', async () => {
    mockSeats([[seat('other', { AccountId: 'mock-other-member' })]], 1, []);
    const payload = json(
      await run(seatsCommand, [
        '--assignment',
        'assigned',
        '--member-id',
        'mock-missing-member',
        '--page-size',
        '1',
      ]),
    );
    expect(payload).toEqual({
      page: { current: 1, size: 1, total: 0 },
      filter: {
        specType: null,
        status: 'all',
        assignment: 'assigned',
        memberId: 'mock-missing-member',
      },
      items: [],
      diagnostics: [],
      pagination: { page: 1, pageSize: 1, totalCount: 0, hasMore: false },
    });
    expect(requests('GetSubscriptionSeatDetails')[0].params).toEqual(seatRequest(1, 100));
    expect(requests('GetSubscriptionDetail')).toEqual([]);
  });

  it.each([
    ['--seat-type', 'invalid'],
    ['--seat-type', ''],
    ['--assignment', 'unknown'],
    ['--assignment', ''],
    ['--member-id', ' \t '],
  ])('rejects %s %j before authentication or any API request', async (...flags) =>
    invalid(await run(seatsCommand, flags)),
  );
});

function order(overrides: Record<string, unknown> = {}) {
  return {
    OrderId: '00123',
    CommodityCode: solo,
    CommodityName: 'Mock subscription display name',
    OrderType: 'BUY',
    OrderStatus: 'PAID',
    GmtCreate: Date.parse('2026-11-01T12:00:00.000Z'),
    TradeAmount: '1.20',
    SettTaxAmount: '0.20',
    SettCurrency: 'USD',
    Currency: 'USD',
    OriginalAmount: '1.20',
    DiscountAmount: '0',
    CouponAmount: '0',
    FeaturesMap: {
      TOKEN_PLAN_PRICE_CYCLE: 'MONTH',
      TOKEN_PLAN_SUBSCRIPTION_SPEC: {
        subscription_type: 'Mock individual plan',
        plan_type: { value: 'pro', name: 'Mock Pro Seat' },
        seat_num: 1,
      },
    },
    ...overrides,
  };
}
function mockOrders(
  rows: Record<string, unknown>[],
  detail: Record<string, unknown> = order(),
  omitTotal = false,
) {
  callFlatApi.mockImplementation(async ({ action, params }) => {
    if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: nbid } };
    if (action === 'QueryOrderList')
      return {
        Success: true,
        Data: rows,
        ...(omitTotal ? {} : { TotalCount: rows.length }),
        CurrentPage: params?.CurrentPage,
        PageSize: params?.PageSize,
      };
    if (action === 'QueryOrderDetail') return { Success: true, Data: detail };
    if (action === 'QueryRefundOrderDetail') return { Success: true, ...detail };
    throw new Error(`Unexpected read: ${action}`);
  });
}

describe('Registered order filters through the real service', () => {
  it.each([
    { code: solo, status: 'paid', backend: 'PAID' },
    { code: soloAddon, status: 'unpaid', backend: 'UNPAID' },
    { code: team, status: 'canceled', backend: 'CANCELED' },
    { code: teamAddon, status: 'paid', backend: 'PAID' },
  ])(
    'queries the full product scope and maps $status, preserving CommodityName in JSON',
    async ({ code, status, backend }) => {
      mockOrders([order({ CommodityCode: code, OrderStatus: backend })]);
      const payload = json(
        await run(ordersCommand, [
          '--payment-status',
          status,
          '--from',
          '2026-11-01',
          '--to',
          '2026-11-05',
          '--page-size',
          '1',
        ]),
      );
      expect(requests('QueryOrderList')).toHaveLength(1);
      expect(requests('QueryOrderList')[0]).toMatchObject({ product: 'BssOpenAPI-V3' });
      expect(requests('QueryOrderList')[0].params).toEqual({
        CurrentPage: 1,
        PageSize: 1,
        Nbid: nbid,
        CommodityCodeList: allCommodities,
        OrderStatus: backend,
        startDate: 1793491200000,
        endDate: 1793923199999,
      });
      expect(payload.orders).toHaveLength(1);
      expect(payload.orders[0]).toMatchObject({
        orderId: '00123',
        subscriptionName: 'Mock subscription display name',
        paymentStatus: status,
        transactionType: 'purchase',
      });
      expect(payload.pagination).toEqual({
        page: 1,
        pageSize: 1,
        total: 1,
        totalCount: 1,
        hasMore: false,
      });
      expect(payload.diagnostics).toEqual([]);
      expect(authenticated).toHaveBeenCalledOnce();
    },
  );

  it('uses only four default classifications and the inclusive last thirty UTC dates', async () => {
    mockOrders([]);
    const payload = json(await run(ordersCommand));
    expect(requests('QueryOrderList')[0].params).toEqual({
      CurrentPage: 1,
      PageSize: 20,
      Nbid: nbid,
      CommodityCodeList: allCommodities,
      startDate: Date.parse('2026-10-07T00:00:00.000Z'),
      endDate: 1793923199999,
    });
    expect(payload).toEqual({
      orders: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalCount: 0, hasMore: false },
      diagnostics: [],
      note: 'Displays data from the last 30 days by default.',
    });
  });

  it.each([
    { input: '0', expected: '0', flags: [] },
    { input: '1234567890123456789', expected: '1234567890123456789', flags: ['--detail'] },
    { input: ' \t0000000000000000001\n ', expected: '0000000000000000001', flags: ['--detail'] },
  ])(
    'preserves trimmed ASCII ID $expected in exact list, detail request and public JSON',
    async ({ input, expected, flags }) => {
      const row = order({ OrderId: expected });
      mockOrders([row], row);
      const payload = json(await run(ordersCommand, ['--order-id', input, ...flags]));
      expect(requests('QueryOrderList')[0].params).toEqual({
        CurrentPage: 1,
        PageSize: 20,
        Nbid: nbid,
        CommodityCodeList: allCommodities,
        OrderId: expected,
      });
      expect(payload.orders).toHaveLength(1);
      expect(payload.orders[0].orderId).toBe(expected);
      if (flags.length) {
        expect(requests('QueryOrderDetail').map((request) => request.params)).toEqual([
          { OrderId: expected, Nbid: nbid },
        ]);
        expect(payload.orders[0]).not.toHaveProperty('detail');
        expect(payload.orders[0].items).toEqual(expect.any(Array));
      } else {
        expect(payload.orders[0]).not.toHaveProperty('detail');
        expect(requests('QueryOrderDetail')).toEqual([]);
      }
      expect(payload.diagnostics).toEqual([]);
    },
  );

  it('sends refund identity using lower-case orderId and uid, with REFUND on the exact query', async () => {
    const row = order({
      OrderType: 'REFUND',
      OrderStatus: 'CANCELED',
      Uid: 'mock-refund-owner',
      InstanceIds: ['mock-refunded-instance'],
    });
    mockOrders([row], row);
    const payload = json(
      await run(ordersCommand, ['--order-id', ' \t00123 ', '--type', 'refund', '--detail']),
    );
    expect(requests('QueryOrderList')[0].params).toEqual({
      CurrentPage: 1,
      PageSize: 20,
      Nbid: nbid,
      CommodityCodeList: allCommodities,
      OrderId: '00123',
      OrderType: 'REFUND',
    });
    expect(requests('QueryRefundOrderDetail').map((request) => request.params)).toEqual([
      { orderId: '00123', uid: 'mock-refund-owner', Nbid: nbid },
    ]);
    expect(requests('QueryOrderDetail')).toEqual([]);
    expect(payload.orders[0]).toMatchObject({
      orderId: '00123',
      transactionType: 'refund',
      instanceIds: ['mock-refunded-instance'],
    });
    expect(payload.diagnostics).toEqual([]);
  });

  it('accepts a successful exact-ID empty set without a total and never fetches detail', async () => {
    mockOrders([], order(), true);
    const payload = json(await run(ordersCommand, ['--order-id', '00123', '--detail']));
    expect(payload).toEqual({
      orders: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalCount: 0, hasMore: false },
      diagnostics: [],
    });
    expect(requests('QueryOrderList')[0].params).toEqual({
      CurrentPage: 1,
      PageSize: 20,
      Nbid: nbid,
      CommodityCodeList: allCommodities,
      OrderId: '00123',
    });
    expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
      'QueryAccountBaseInfoApi',
      'QueryOrderList',
    ]);
  });

  it.each([
    {
      label: 'a refund from paid',
      flags: ['--payment-status', 'paid', '--order-id', '00123', '--detail'],
      row: order({ OrderType: 'REFUND' }),
      listParams: { OrderStatus: 'PAID', OrderId: '00123' },
    },
    {
      label: 'a different exact ID',
      flags: ['--order-id', '00123', '--detail'],
      row: order({ OrderId: '00124' }),
      listParams: { OrderId: '00123' },
    },
  ])('rejects $label before requesting any detail', async ({ flags, row, listParams }) => {
    mockOrders([row]);
    const result = await run(ordersCommand, flags);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: 'PROTOCOL_ERROR', exit_code: 1 },
    });
    expect(requests('QueryOrderList')[0].params).toEqual({
      CurrentPage: 1,
      PageSize: 20,
      Nbid: nbid,
      CommodityCodeList: allCommodities,
      ...listParams,
    });
    expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
      'QueryAccountBaseInfoApi',
      'QueryOrderList',
    ]);
  });

  it('does not publish a detail with a different ID as the requested order', async () => {
    mockOrders([order()], order({ OrderId: '00124' }));
    const payload = json(await run(ordersCommand, ['--order-id', '00123', '--detail']));
    expect(payload.orders[0].orderId).toBe('00123');
    expect(payload.orders[0]).not.toHaveProperty('detail');
    expect(payload.orders[0].detailError).toEqual(expect.any(String));
    expect(payload.diagnostics).toEqual([
      expect.objectContaining({ api: 'QueryOrderDetail', errorCode: 'PROTOCOL_ERROR' }),
    ]);
    expect(requests('QueryOrderDetail')[0].params).toEqual({ OrderId: '00123', Nbid: nbid });
  });

  it.each([
    ['--type', 'refund', '--payment-status', 'paid'],
    ['--order-id', '１２３'],
    ['--order-id', '12345678901234567890'],
    ['--detail'],
  ])(
    'rejects incompatible or malformed flags %j before authentication and APIs',
    async (...flags) => invalid(await run(ordersCommand, flags)),
  );
});

function soloItem(id: string) {
  return {
    orderId: id,
    status: 'ACTIVE',
    startTime: 1793491200000,
    endTime: 1796083200000,
    totalCredits: '100',
    remainingCredits: '0',
  };
}
function teamItem(id: string) {
  return {
    InstanceCode: id,
    Status: 'NORMAL',
    StartTime: 1793491200000,
    EquityList: [
      {
        EquityType: 'CREDITS',
        Unit: 'Credits',
        CycleStartTime: 1793491200000,
        CycleEndTime: 1796083200000,
        CycleTotalValue: '100',
        CycleSurplusValue: '0',
      },
    ],
  };
}
function mockAddons(edition: string, ids: string[][]) {
  const total = ids.flat().length;
  callCsDataApi.mockImplementation(async ({ api: route, data, parse }) => {
    if (route === soloParentApi) return parse({ code: 'SUCCESS', success: true, data: null });
    if (route === soloListApi)
      return parse({
        code: 'SUCCESS',
        success: true,
        commodityCode: soloAddon,
        data: {
          items: ids[Number(data?.pageNum) - 1]!.map(soloItem),
          total,
          pageNum: data?.pageNum,
          pageSize: data?.pageSize,
        },
      });
    throw new Error(`Unexpected read: ${route}`);
  });
  callFlatApi.mockImplementation(async ({ action, params }) => {
    if (action === 'GetUserInstanceSummary') return { Success: true, Data: [] };
    if (action === 'PageQuerySubscriptionPackDetail' && edition === 'team')
      return {
        Success: true,
        Data: {
          Items: ids[Number(params?.PageNo) - 1]!.map(teamItem),
          Total: total,
          PageNo: params?.PageNo,
          PageSize: params?.PageSize,
        },
      };
    throw new Error(`Unexpected read: ${action}`);
  });
}

describe('Registered edition-specific add-on IDs through the real service', () => {
  it.each(['full', 'trusted-short'])(
    'scans every individual page for a %s ID without sending it to the API',
    async (kind) => {
      const full = `${soloAddon}-abcdef01`;
      mockAddons('individual', [
        Array.from({ length: 50 }, (_, i) => `mock-unrelated-${i}`),
        ['untrusted-prefix-abcdef01', full],
      ]);
      const payload = json(
        await run(addonsCommand, [
          '--edition',
          'individual',
          '--addon-id',
          kind === 'full' ? full : 'abcdef01',
          '--page-size',
          '1',
        ]),
      );
      expect(payload).toEqual({
        parent: null,
        items: [
          {
            addonId: full,
            status: 'active',
            startAt: '2026-11-01T00:00:00.000Z',
            endAt: '2026-12-01T00:00:00.000Z',
            totalCredits: '100',
            remainingCredits: '0',
            remainingPct: 0,
          },
        ],
        pagination: { page: 1, pageSize: 1, totalCount: 1, hasMore: false },
        completeness: 'complete',
        diagnostics: [],
      });
      expect(payload).not.toHaveProperty('exitCode');
      const listRequests = callCsDataApi.mock.calls
        .map(([request]) => request)
        .filter((request) => request.api === soloListApi);
      expect(listRequests.map((request) => request.data)).toEqual([
        { commodityCode: soloAddon, status: ['ACTIVE'], pageNum: 1, pageSize: 50 },
        { commodityCode: soloAddon, status: ['ACTIVE'], pageNum: 2, pageSize: 50 },
      ]);
      expect(
        callCsDataApi.mock.calls.find(([request]) => request.api === soloParentApi)?.[0].data,
      ).toEqual({ commodityCode: solo });
      expect(callFlatApi).not.toHaveBeenCalled();
    },
  );

  it.each(['full', 'trusted-short'])(
    'sends a team %s ID as InstanceCode and publishes the full trusted ID',
    async (kind) => {
      const full = `${teamAddon}-abcdef01`;
      const input = kind === 'full' ? full : 'abcdef01';
      mockAddons('team', [[full]]);
      const payload = json(
        await run(addonsCommand, ['--edition', 'team', '--addon-id', input, '--page-size', '1']),
      );
      expect(payload.items).toHaveLength(1);
      expect(payload.items[0]).toMatchObject({
        addonId: full,
        status: 'active',
        remainingCredits: '0',
        remainingPct: 0,
      });
      expect(payload).toMatchObject({
        parent: null,
        pagination: { page: 1, pageSize: 1, totalCount: 1, hasMore: false },
        completeness: 'complete',
        diagnostics: [],
      });
      expect(payload).not.toHaveProperty('exitCode');
      expect(requests('PageQuerySubscriptionPackDetail').map((request) => request.params)).toEqual([
        {
          PageNo: 1,
          PageSize: 1,
          SortType: 'GMT_MODIFIED_DESC',
          InstanceCode: input,
          statusListStr: '["NORMAL","LIMIT"]',
        },
      ]);
      expect(requests('PageQuerySubscriptionPackDetail')[0].product).toBe('ModelStudio');
      expect(requests('GetUserInstanceSummary')[0].params).toEqual({ ProductCode: team });
      expect(callCsDataApi).not.toHaveBeenCalled();
    },
  );

  it.each(['individual', 'team'])(
    'publishes a complete %s empty set without leaking internal exitCode',
    async (edition) => {
      mockAddons(edition, [[]]);
      const payload = json(await run(addonsCommand, ['--edition', edition]));
      expect(payload).toEqual({
        parent: null,
        items: null,
        pagination: { page: 1, pageSize: 10, totalCount: 0, hasMore: false },
        completeness: 'complete',
        diagnostics: [],
      });
      if (edition === 'team')
        expect(requests('PageQuerySubscriptionPackDetail')[0].params).toEqual({
          PageNo: 1,
          PageSize: 10,
          SortType: 'GMT_MODIFIED_DESC',
          statusListStr: '["NORMAL","LIMIT"]',
        });
      else
        expect(
          callCsDataApi.mock.calls.find(([request]) => request.api === soloListApi)?.[0].data,
        ).toEqual({ commodityCode: soloAddon, status: ['ACTIVE'], pageNum: 1, pageSize: 50 });
    },
  );

  it('does not use arbitrary suffix matching for an individual short ID', async () => {
    mockAddons('individual', [['untrusted-prefix-abcdef01']]);
    const payload = json(
      await run(addonsCommand, ['--edition', 'individual', '--addon-id', 'abcdef01']),
    );
    expect(payload.items).toBeNull();
    expect(payload.pagination).toEqual({ page: 1, pageSize: 10, totalCount: 0, hasMore: false });
    expect(payload.completeness).toBe('complete');
    expect(payload.diagnostics).toEqual([]);
    expect(
      callCsDataApi.mock.calls.find(([request]) => request.api === soloListApi)?.[0].data,
    ).toEqual({ commodityCode: soloAddon, status: ['ACTIVE'], pageNum: 1, pageSize: 50 });
  });

  it('rejects an untrusted team suffix as a protocol error rather than accepting the wrong pack', async () => {
    mockAddons('team', [['untrusted-prefix-abcdef01']]);
    const result = await run(addonsCommand, ['--edition', 'team', '--addon-id', 'abcdef01']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    const payload = JSON.parse(result.stdout);
    expect(payload).toMatchObject({
      parent: null,
      items: null,
      completeness: 'partial',
      pagination: { page: 1, pageSize: 10, totalCount: null, hasMore: null },
    });
    expect(payload.diagnostics).toEqual([
      expect.objectContaining({
        scope: 'items',
        api: 'PageQuerySubscriptionPackDetail',
        errorCode: 'PROTOCOL_ERROR',
      }),
    ]);
    expect(payload).not.toHaveProperty('exitCode');
    expect(requests('PageQuerySubscriptionPackDetail')[0].params).toEqual({
      PageNo: 1,
      PageSize: 10,
      SortType: 'GMT_MODIFIED_DESC',
      InstanceCode: 'abcdef01',
      statusListStr: '["NORMAL","LIMIT"]',
    });
  });

  it.each([
    ['--edition', 'individual', '--addon-id', ''],
    ['--edition', 'team', '--addon-id', ' abcdef01'],
  ])('rejects invalid add-on IDs %j before authentication and APIs', async (...flags) =>
    invalid(await run(addonsCommand, flags)),
  );
});

describe('Read command authentication boundaries', () => {
  it.each([
    { name: 'seats', command: seatsCommand },
    { name: 'orders', command: ordersCommand },
    { name: 'individual add-ons', command: [...addonsCommand, '--edition', 'individual'] },
  ])(
    'does not create services or dispatch APIs when authentication fails: $name',
    async ({ command }) => {
      authenticated.mockRejectedValue(
        new CliError({ code: 'AUTH_REQUIRED', message: 'Mock login required.', exitCode: 2 }),
      );
      const result = await run(command);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr)).toMatchObject({
        error: { code: 'AUTH_REQUIRED', exit_code: 2 },
      });
      expect(authenticated).toHaveBeenCalledOnce();
      expect(getClient).not.toHaveBeenCalled();
      expect(callFlatApi).not.toHaveBeenCalled();
      expect(callCsDataApi).not.toHaveBeenCalled();
    },
  );
});
