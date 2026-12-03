import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../src/api/api-client.js';
import { SubscriptionTokenPlanService } from '../../src/services/subscription-tokenplan-service.js';

interface Request {
  product: string;
  action: string;
  params?: Record<string, unknown>;
  signal?: AbortSignal;
}
const code = 'sfm_tokenplanteams_dp_intl';
function seat(id: string, overrides: Record<string, unknown> = {}) {
  return {
    InstanceCode: `mock-instance-${id}`,
    SeatId: `mock-seat-${id}`,
    ProductCode: code,
    SpecType: 'pro',
    Status: 'NORMAL',
    AssignedStatus: 'ASSIGNED',
    AccountId: `mock-member-${id}`,
    AccountName: `Mock member ${id}`,
    EquityList: [
      {
        EquityType: 'CREDITS',
        CycleStartTime: '2026-10-01T00:00:00Z',
        CycleEndTime: '2026-11-01T00:00:00Z',
        CycleTotalValue: '100.50',
        CycleSurplusValue: '25.25',
        Unit: 'Credits',
      },
    ],
    ...overrides,
  };
}
function page(items: Record<string, unknown>[], total = items.length, pageNo = 1, pageSize = 20) {
  return {
    Success: true,
    Data: { Items: items, Total: total, PageNo: pageNo, PageSize: pageSize },
  };
}
function makeApi() {
  const callFlatApi = vi.fn<(request: Request) => Promise<unknown>>();
  const api = { callFlatApi } as unknown as ApiClient;
  return { api, callFlatApi, service: new SubscriptionTokenPlanService(api) };
}
const orgEmpty = { Success: true, Data: { OrgMemberships: [] } };
const config = (type: string, amount: number) =>
  JSON.stringify(
    JSON.stringify({ plan_type: type, credit_value: amount, seat_num: 1, quota_cycle: 'monthly' }),
  );

describe('Canonical team seat queries', () => {
  it.each([
    { status: 'all' as const, states: undefined },
    { status: 'active' as const, states: ['CREATING', 'NORMAL', 'LIMIT'] },
    { status: 'expired' as const, states: ['RELEASE', 'STOP'] },
    { status: 'refunded' as const, states: ['REFUNDED'] },
  ])('passes status=$status through paging and assignment scans', async ({ status, states }) => {
    const rows = (states ?? ['NORMAL', 'REFUNDED']).map((Status, i) => seat(String(i), { Status }));
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'UacDescribeMembership') return orgEmpty;
      if (action !== 'GetSubscriptionSeatDetails') return { Success: true, Data: [] };
      if (states) expect(params?.StatusListStr).toBe(JSON.stringify(states));
      else expect(params).not.toHaveProperty('StatusListStr');
      const p = Number(params?.PageNo),
        size = Number(params?.PageSize);
      return page(rows.slice((p - 1) * size, p * size), rows.length, p, size);
    });
    const result = await service.listTokenPlanSeats({ status, pageSize: 1 });
    expect(result.page.total).toBe(rows.length);
    expect(result.filter.status).toBe(status);
    const scanned = await service.listTokenPlanSeats({
      status,
      assignment: 'assigned',
      pageSize: 1,
    });
    expect(scanned.page.total).toBe(rows.length);
    expect(scanned.items).toHaveLength(1);
  });
  it('preserves each current or historical seat window without borrowing legacy or Credits dates', async () => {
    const rows = [
      seat('active', { OrgId: 'mock-org', StartTime: 1794355200000, EndTime: 1794441600000 }),
      seat('refunded', { Status: 'REFUNDED', StartTime: 1793491200000, EndTime: 1796083200000 }),
      seat('released', { Status: 'RELEASE', StartTime: 1793491200000, EndTime: 1796083200000 }),
      seat('missing', { OrgId: 'mock-org' }),
      seat('partial', { StartTime: null, EndTime: 1794441600000 }),
    ];
    const before = structuredClone(rows);
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'GetSubscriptionSeatDetails') return page(rows);
      if (action === 'UacGetAccountDetail')
        return { Success: true, Data: { OrgMemberships: [{ OrgId: 'mock-org' }] } };
      if (action === 'QuerySubscription')
        return {
          Success: true,
          Data: {
            SubscriptionStartTime: '2026-11-11T00:00:00.000Z',
            SubscriptionEndTime: '2026-11-12T00:00:00.000Z',
            Items: [{ SeatType: 'PRO' }],
          },
        };
      return {
        Success: true,
        Data: {
          SubscriptionList: rows.map((row) => ({
            ...row,
            StartTime: 1793491200000,
            EndTime: 1796083200000,
            PayMode: 'verified legacy mode',
          })),
          TotalCount: rows.length,
        },
      };
    });
    const result = await service.listTokenPlanSeats();
    expect(result.items).toMatchObject([
      { seatStartAt: '2026-11-11T00:00:00.000Z', seatEndAt: '2026-11-12T00:00:00.000Z' },
      { seatStartAt: '2026-11-01T00:00:00.000Z', seatEndAt: '2026-12-01T00:00:00.000Z' },
      { seatStartAt: '2026-11-01T00:00:00.000Z', seatEndAt: '2026-12-01T00:00:00.000Z' },
      { seatStartAt: null, seatEndAt: null },
      { seatStartAt: null, seatEndAt: '2026-11-12T00:00:00.000Z' },
    ]);
    expect(result.items[0]).toMatchObject({
      subscriptionStartAt: '2026-11-11T00:00:00.000Z',
      subscriptionEndAt: '2026-11-12T00:00:00.000Z',
      totalCredits: '100.50',
      remainingCredits: '25.25',
      cycle: { startTime: '2026-10-01T00:00:00Z', endTime: '2026-11-01T00:00:00Z' },
    });
    expect(result.items[3]).toMatchObject({
      subscriptionStartAt: null,
      subscriptionEndAt: null,
      payMode: 'verified legacy mode',
      totalCredits: '100.50',
      remainingCredits: '25.25',
      cycle: { startTime: '2026-10-01T00:00:00Z', endTime: '2026-11-01T00:00:00Z' },
    });
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'QuerySubscription'),
    ).toHaveLength(1);
    expect(result.diagnostics).toEqual([]);
    expect(rows).toStrictEqual(before);
  });

  it('accepts the maximum valid Unix millisecond when both endpoints are equal', async () => {
    const row = seat('maximum', { StartTime: 8640000000000000, EndTime: 8640000000000000 });
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'GetSubscriptionSeatDetails'
        ? page([row])
        : action === 'UacGetAccountDetail'
          ? orgEmpty
          : { Success: true, Data: { SubscriptionList: [row], TotalCount: 1 } },
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0]).toMatchObject({
      seatStartAt: '+275760-09-13T00:00:00.000Z',
      seatEndAt: '+275760-09-13T00:00:00.000Z',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it.each([
    {
      StartTime: 0,
      EndTime: 0,
      start: '1970-01-01T00:00:00.000Z',
      end: '1970-01-01T00:00:00.000Z',
    },
    {
      StartTime: '2026-11-01T08:00:00+08:00',
      EndTime: '2026-12-01T08:00:00+08:00',
      start: '2026-11-01T00:00:00.000Z',
      end: '2026-12-01T00:00:00.000Z',
    },
  ])(
    'preserves a verified epoch or offset ISO seat window %#',
    async ({ StartTime, EndTime, start, end }) => {
      const row = seat('verified', { StartTime, EndTime });
      const { service, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'GetSubscriptionSeatDetails'
          ? page([row])
          : action === 'UacGetAccountDetail'
            ? orgEmpty
            : { Success: true, Data: { SubscriptionList: [row], TotalCount: 1 } },
      );
      const result = await service.listTokenPlanSeats();
      expect(result.items[0]).toMatchObject({ seatStartAt: start, seatEndAt: end });
      expect(result.diagnostics).toEqual([]);
    },
  );

  it.each([
    -1,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    8640000000000001,
    '',
    '1793491200000',
    '2026-11-01',
    '2026-11-01T00:00:00',
    '2026-11-31T00:00:00.000Z',
    '2026-02-29T00:00:00.000Z',
    '2026-11-01T24:00:00.000Z',
  ])('keeps malformed endpoint %j unknown with its own safe diagnostic', async (bad) => {
    const rows = [
      seat('start', { StartTime: bad, EndTime: 1796083200000 }),
      seat('end', { StartTime: 1793491200000, EndTime: bad }),
    ];
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'GetSubscriptionSeatDetails'
        ? page(rows)
        : action === 'UacGetAccountDetail'
          ? orgEmpty
          : { Success: true, Data: { SubscriptionList: rows, TotalCount: rows.length } },
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items).toMatchObject([
      { seatStartAt: null, seatEndAt: '2026-12-01T00:00:00.000Z', totalCredits: '100.50' },
      { seatStartAt: '2026-11-01T00:00:00.000Z', seatEndAt: null, remainingCredits: '25.25' },
    ]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        api: 'GetSubscriptionSeatDetails',
        errorCode: 'SeatTimeUnavailable',
      }),
    );
  });

  it('keeps reversed seat windows unknown with a safe diagnostic', async () => {
    const row = seat('reversed', { StartTime: 1796083200000, EndTime: 1793491200000 });
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'GetSubscriptionSeatDetails'
        ? page([row])
        : action === 'UacGetAccountDetail'
          ? orgEmpty
          : { Success: true, Data: { SubscriptionList: [row], TotalCount: 1 } },
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0]).toMatchObject({ seatStartAt: null, seatEndAt: null });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        api: 'GetSubscriptionSeatDetails',
        errorCode: 'SeatTimeUnavailable',
      }),
    );
  });

  it.each(['SUCCESS', '200'])(
    'accepts legacy success code %s while retaining the canonical seat identity',
    async (Code) => {
      const { service, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'GetSubscriptionSeatDetails'
          ? page([seat('a')])
          : {
              Code,
              Data: {
                SubscriptionList: [
                  { InstanceCode: 'mock-instance-a', PayMode: 'Mock legacy mode' },
                ],
                TotalCount: 1,
              },
            },
      );
      const result = await service.listTokenPlanSeats();
      expect(result.items[0]).toMatchObject({
        seatId: 'mock-seat-a',
        instanceCode: 'mock-instance-a',
        payMode: 'Mock legacy mode',
        remainingCredits: '25.25',
      });
    },
  );

  it.each(['network', 'shape', 'service'])(
    'degrades a %s legacy lookup failure after obtaining primary seats',
    async (failure) => {
      const { service, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'GetSubscriptionSeatDetails') return page([seat('a')]);
        if (failure === 'network') throw new Error('Mock network unavailable');
        return failure === 'shape' ? { Code: 'Success', Data: {} } : { Code: 'ServiceUnavailable' };
      });
      const result = await service.listTokenPlanSeats();
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        instanceCode: 'mock-instance-a',
        remainingCredits: '25.25',
      });
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ api: 'GetSubscriptionDetail' }),
      );
    },
  );

  it('retains the complete filtered primary set when legacy, context and member lookups exhaust the request budget', async () => {
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action !== 'GetSubscriptionSeatDetails')
        throw new Error('Optional request must not dispatch after the budget');
      const current = Number(params?.PageNo);
      return page(
        Array.from({ length: 100 }, (_, index) =>
          seat(`${current}-${index}`, {
            OrgId: 'mock-org',
            AccountName: undefined,
            AccountId:
              current === 200 && index === 99 ? 'mock-target' : `mock-member-${current}-${index}`,
          }),
        ),
        20_000,
        current,
        100,
      );
    });
    const result = await service.listTokenPlanSeats({ memberId: 'mock-target', pageSize: 1 });
    expect(callFlatApi).toHaveBeenCalledTimes(200);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      instanceCode: 'mock-instance-200-99',
      memberId: 'mock-target',
      memberDisplayName: null,
      remainingCredits: '25.25',
      subscriptionStartAt: null,
    });
    expect(result.pagination).toEqual({ page: 1, pageSize: 1, totalCount: 1, hasMore: false });
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ api: 'GetSubscriptionDetail' }),
        expect.objectContaining({ api: 'QuerySubscription' }),
        expect.objectContaining({ api: 'UacListOrgMembersWithSeat' }),
      ]),
    );
  });

  it('propagates cancellation during an optional legacy request', async () => {
    const { service, callFlatApi } = makeApi();
    const controller = new AbortController();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'GetSubscriptionSeatDetails') return page([seat('a')]);
      controller.abort();
      return { Code: 'Success', Data: { SubscriptionList: [], TotalCount: 0 } };
    });
    await expect(service.listTokenPlanSeats({ signal: controller.signal })).rejects.toMatchObject({
      exitCode: 130,
    });
  });
  it('keeps SeatId separate and associates legacy-only fields by InstanceCode despite reversed response order', async () => {
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'UacGetAccountDetail') return orgEmpty;
      if (action === 'GetSubscriptionSeatDetails')
        return page([seat('a'), seat('b', { SpecType: 'standard' })]);
      return {
        Data: {
          SubscriptionList: [
            {
              InstanceCode: 'mock-instance-b',
              PayMode: 'Legacy B',
              ProductType: 'Legacy product B',
              Assignable: false,
              Config: config('standard', 25000),
            },
            {
              InstanceCode: 'mock-instance-a',
              PayMode: 'Legacy A',
              ProductType: 'Legacy product A',
              Assignable: true,
              Config: config('pro', 100000),
            },
          ],
          TotalCount: 2,
          CurrentPage: 1,
          PageSize: 100,
        },
      };
    });
    const result = await service.listTokenPlanSeats();
    expect(result.items[0]).toMatchObject({
      instanceCode: 'mock-instance-a',
      seatId: 'mock-seat-a',
      payMode: 'Legacy A',
      productType: 'Legacy product A',
      assignable: true,
      config: { planType: 'pro', creditValue: 100000, seatNum: 1, quotaCycle: 'monthly' },
    });
    expect(result.items[1]).toMatchObject({
      instanceCode: 'mock-instance-b',
      seatId: 'mock-seat-b',
      payMode: 'Legacy B',
      productType: 'Legacy product B',
      assignable: false,
      config: { planType: 'standard', creditValue: 25000, seatNum: 1, quotaCycle: 'monthly' },
    });
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'GetSubscriptionDetail'),
    ).toHaveLength(1);
  });

  it('does not replace explicit unknown canonical Credits with a valid legacy balance', async () => {
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'UacGetAccountDetail') return orgEmpty;
      if (action === 'GetSubscriptionSeatDetails')
        return page([
          seat('a', {
            EquityList: [
              {
                EquityType: 'TOKENS',
                EquityCode: 'CREDITS',
                CycleTotalValue: '900',
                CycleSurplusValue: '800',
              },
            ],
          }),
        ]);
      return {
        Data: {
          SubscriptionList: [
            {
              InstanceCode: 'mock-instance-a',
              Config: config('pro', 100000),
              EquityList: [
                { EquityType: 'CREDITS', CycleTotalValue: '500', CycleSurplusValue: '400' },
              ],
            },
          ],
          TotalCount: 1,
        },
      };
    });
    const result = await service.listTokenPlanSeats();
    expect(result.items[0]).toMatchObject({
      totalCredits: null,
      remainingCredits: null,
      cycle: null,
      config: { planType: 'pro' },
    });
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  it('uses explicit assignment metadata instead of deriving it from a member name or ID', async () => {
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'UacGetAccountDetail'
        ? orgEmpty
        : action === 'GetSubscriptionSeatDetails'
          ? page([
              seat('a', {
                AssignedStatus: 'UNASSIGNED',
                AccountName: 'Stale member name',
                AccountId: 'stale-member',
              }),
            ])
          : { Data: { SubscriptionList: [], TotalCount: 0 } },
    );
    expect((await service.listTokenPlanSeats()).items[0]).toMatchObject({
      assignmentStatus: 'unassigned',
      assignment: 'Unassigned',
    });
  });

  it('collects every candidate page before applying an exact member filter and pagination', async () => {
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'UacGetAccountDetail') return orgEmpty;
      if (action === 'GetSubscriptionDetail')
        return { Data: { SubscriptionList: [], TotalCount: 0 } };
      return Number(params?.PageNo) === 1
        ? page(
            Array.from({ length: 100 }, (_, index) => seat(String(index))),
            101,
            1,
            100,
          )
        : page([seat('final', { AccountId: 'mock-target-member' })], 101, 2, 100);
    });
    const result = await service.listTokenPlanSeats({
      memberId: 'mock-target-member',
      page: 1,
      pageSize: 1,
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      instanceCode: 'mock-instance-final',
      memberId: 'mock-target-member',
    });
    expect(result.pagination).toEqual({ page: 1, pageSize: 1, totalCount: 1, hasMore: false });
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'GetSubscriptionSeatDetails'),
    ).toHaveLength(2);
  });

  it('rejects filtering when a candidate assignment is unknown rather than returning a precise empty list', async () => {
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'UacGetAccountDetail'
        ? orgEmpty
        : page([seat('a', { AssignedStatus: undefined })], 1, 1, 100),
    );
    await expect(service.listTokenPlanSeats({ assignment: 'assigned' })).rejects.toMatchObject({
      exitCode: 1,
    });
  });

  it('retains STOP and unknown historical status records in the public seats list', async () => {
    const { service, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'UacGetAccountDetail'
        ? orgEmpty
        : action === 'GetSubscriptionSeatDetails'
          ? page([seat('stop', { Status: 'STOP' }), seat('unknown', { Status: 'FUTURE_STATUS' })])
          : { Data: { SubscriptionList: [], TotalCount: 0 } },
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items.map((item) => item.instanceCode)).toEqual([
      'mock-instance-stop',
      'mock-instance-unknown',
    ]);
    expect(
      callFlatApi.mock.calls.find(
        ([request]) => request.action === 'GetSubscriptionSeatDetails',
      )?.[0].params,
    ).not.toHaveProperty('StatusListStr');
  });
});
