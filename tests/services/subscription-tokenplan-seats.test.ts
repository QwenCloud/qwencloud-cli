/** Unit tests for SubscriptionTokenPlanService.listTokenPlanSeats. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ApiClient } from '../../src/api/api-client.js';

// ────────────────────────────────────────────────────────────────────
// Type stubs aligned with the iteration scope (Field Mapping / JSON Output)
// ────────────────────────────────────────────────────────────────────

interface SeatCycle {
  startTime: string;
  endTime: string;
  totalValue: string;
  surplusValue: string;
  unit: string;
}

interface SeatConfig {
  planType: string;
  creditValue: number;
  seatNum: number;
  quotaCycle: string;
}

interface SeatItem {
  instanceCode: string;
  specType: string;
  status: string;
  memberId: string;
  assignable: boolean;
  assignment: string;
  payMode: string;
  productType: string;
  cycle: SeatCycle | null;
  config: SeatConfig | null;
}

interface SeatsPage {
  current: number;
  size: number;
  total: number;
}

interface SeatsFilter {
  specType: string | null;
}

interface SeatsDiagnostic {
  api: string;
  errorCode: string;
  errorMessage: string;
}

interface TokenPlanSeatsResult {
  page: SeatsPage;
  filter: SeatsFilter;
  items: SeatItem[];
  diagnostics: SeatsDiagnostic[];
}

interface ListTokenPlanSeatsOptions {
  specType?: 'pro' | 'standard';
  page?: number;
  pageSize?: number;
}

// ────────────────────────────────────────────────────────────────────
// Mock infrastructure
// ────────────────────────────────────────────────────────────────────

interface MockApiClient {
  callFlatApi: ReturnType<typeof vi.fn>;
}

function makeMockApiClient(): MockApiClient {
  return { callFlatApi: vi.fn() };
}

/**
 * Build a Config string the way the upstream wire serializes it: the outer
 * JSON.stringify produces a JSON-encoded string whose contents are themselves
 * JSON. The Service must JSON.parse twice to recover the object.
 */
function makeWireConfig(inner: Record<string, unknown>): string {
  return JSON.stringify(JSON.stringify(inner));
}

interface RawEquity {
  EquityType?: string;
  CycleStartTime?: string;
  CycleEndTime?: string;
  CycleTotalValue?: string;
  CycleSurplusValue?: string;
  TotalValue?: string;
  SurplusValue?: string;
  Unit?: string;
}

interface RawSeat {
  SeatId?: string;
  AssignedStatus?: string;
  AccountId?: string;
  AccountName?: string;
  ProductCode?: string;
  InstanceCode?: string;
  SpecType?: string;
  Status?: string;
  MemberId?: string;
  Assignable?: boolean;
  PayMode?: string;
  ProductType?: string;
  EquityList?: RawEquity[];
  Config?: string;
}

function makeRawSeat(overrides: Partial<RawSeat> = {}): RawSeat {
  return {
    InstanceCode: 'subs-03a5xxxx9x2g',
    SeatId: overrides.InstanceCode ?? 'mock-seat-identifier',
    AssignedStatus: 'ASSIGNED',
    AccountId: 'acc_12345678abcdefgh9012',
    AccountName: 'Mock member',
    ProductCode: 'sfm_tokenplanteams_dp_intl',
    SpecType: 'pro',
    Status: 'NORMAL',
    MemberId: 'acc_12345678abcdefgh9012',
    Assignable: true,
    PayMode: 'Subscription',
    ProductType: 'TokenPlan',
    EquityList: [
      {
        EquityType: 'CREDITS',
        CycleStartTime: '2026-06-14T00:00:00+08:00',
        CycleEndTime: '2026-07-14T00:00:00+08:00',
        CycleTotalValue: '100000.00000000',
        CycleSurplusValue: '91284.56267396',
        Unit: 'Credits',
      },
    ],
    Config: makeWireConfig({
      plan_type: 'pro',
      credit_value: 100000,
      seat_num: 1,
      quota_cycle: 'monthly',
    }),
    ...overrides,
  };
}

function makeRawResponse(seats: RawSeat[], total: number = seats.length): Record<string, unknown> {
  return {
    Success: true,
    Data: { Items: seats, SubscriptionList: seats, Total: total, TotalCount: total },
  };
}

// ────────────────────────────────────────────────────────────────────
// Test suite
// ────────────────────────────────────────────────────────────────────

describe('SubscriptionTokenPlanService.listTokenPlanSeats — orchestration', () => {
  let apiClient: MockApiClient;
  let service: {
    listTokenPlanSeats: (opts?: ListTokenPlanSeatsOptions) => Promise<TokenPlanSeatsResult>;
  };

  beforeEach(async () => {
    apiClient = makeMockApiClient();
    apiClient.callFlatApi = vi.fn(async () => makeRawResponse([makeRawSeat()], 1));
    const mod = await import('../../src/services/subscription-tokenplan-service.js');
    const ServiceClass = mod.SubscriptionTokenPlanService;
    const dependency = {
      callFlatApi: async (request: { action: string; params?: Record<string, unknown> }) => {
        if (request.action === 'UacGetAccountDetail')
          return { Success: true, Data: { OrgMemberships: [] } };
        const response = await apiClient.callFlatApi(request);
        if (
          request.action === 'GetSubscriptionSeatDetails' &&
          response &&
          typeof response === 'object'
        ) {
          const root = response as Record<string, unknown>;
          const data = root.Data;
          if (data && typeof data === 'object' && !Array.isArray(data)) {
            return {
              ...root,
              Data: { ...data, PageNo: request.params?.PageNo, PageSize: request.params?.PageSize },
            };
          }
        }
        return response;
      },
    };
    service = new ServiceClass(dependency as unknown as ApiClient) as unknown as typeof service;
  });

  // ──────── Happy path ────────

  it('returns full seats page when API succeeds', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse(
        [
          makeRawSeat({ InstanceCode: 'subs-A', SpecType: 'pro' }),
          makeRawSeat({ InstanceCode: 'subs-B', SpecType: 'standard' }),
        ],
        2,
      ),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items).toHaveLength(2);
    expect(result.page.total).toBe(2);
    expect(result.diagnostics).toEqual([]);
    expect(result.items[0].instanceCode).toBe('subs-A');
    expect(result.items[1].instanceCode).toBe('subs-B');
  });

  it('strips the declared Data envelope before mapping', async () => {
    // If the service forgets to read response.Data, items would be empty.
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse([makeRawSeat({ InstanceCode: 'subs-only' })], 1),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items).toHaveLength(1);
    expect(result.items[0].instanceCode).toBe('subs-only');
  });

  it('maps every documented seat field to camelCase DTO', async () => {
    apiClient.callFlatApi = vi.fn(async () => makeRawResponse([makeRawSeat()], 1));
    const result = await service.listTokenPlanSeats();
    const seat = result.items[0];
    expect(seat.instanceCode).toBe('subs-03a5xxxx9x2g');
    expect(seat.specType).toBe('pro');
    expect(seat.status).toBe('NORMAL');
    expect(seat.memberId).toBe('acc_12345678abcdefgh9012');
    expect(seat.assignable).toBe(true);
    expect(seat.assignment).toBe('Assigned');
    expect(seat.payMode).toBe('Subscription');
    expect(seat.productType).toBe('TokenPlan');
  });

  it('passes through MemberId verbatim at the service layer (no masking)', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse([makeRawSeat({ MemberId: 'acc_12345678abcdefgh9012' })], 1),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].memberId).toBe('acc_12345678abcdefgh9012');
    // No ellipsis or truncation at service boundary
    expect(result.items[0].memberId).not.toContain('…');
  });

  // ──────── Pagination parameter handling ────────

  it('uses defaults page=1, pageSize=20 when no options passed', async () => {
    await service.listTokenPlanSeats();
    const call = apiClient.callFlatApi.mock.calls[0]?.[0] as {
      params?: Record<string, unknown>;
    };
    expect(call.params?.PageNo).toBe(1);
    expect(call.params?.PageSize).toBe(20);
    const result = await service.listTokenPlanSeats();
    expect(result.page.current).toBe(1);
    expect(result.page.size).toBe(20);
  });

  it('rejects or rewrites page=0 to satisfy the BSS pageNo>=1 contract', async () => {
    await service.listTokenPlanSeats({ page: 0 });
    const call = apiClient.callFlatApi.mock.calls[0]?.[0] as {
      params?: Record<string, unknown>;
    };
    const sentPageNo = call.params?.PageNo as number;
    expect(sentPageNo).toBeGreaterThanOrEqual(1);
  });

  it('clamps pageSize > 100 down to the documented upper bound 100', async () => {
    await service.listTokenPlanSeats({ pageSize: 500 });
    const call = apiClient.callFlatApi.mock.calls[0]?.[0] as {
      params?: Record<string, unknown>;
    };
    expect(call.params?.PageSize).toBe(100);
  });

  it('passes page and pageSize through unchanged when within valid range', async () => {
    apiClient.callFlatApi = vi.fn(async () => makeRawResponse([makeRawSeat()], 101));
    await service.listTokenPlanSeats({ page: 3, pageSize: 50 });
    const call = apiClient.callFlatApi.mock.calls[0]?.[0] as {
      params?: Record<string, unknown>;
    };
    expect(call.params?.PageNo).toBe(3);
    expect(call.params?.PageSize).toBe(50);
  });

  it('echoes the resolved page/size into the result.page object', async () => {
    apiClient.callFlatApi = vi.fn(async () => makeRawResponse([makeRawSeat()], 31));
    const result = await service.listTokenPlanSeats({ page: 2, pageSize: 30 });
    expect(result.page.current).toBe(2);
    expect(result.page.size).toBe(30);
    expect(result.page.total).toBe(31);
  });

  // ──────── Filter parameter ────────

  it('passes specType=pro to the upstream API when filter is set', async () => {
    await service.listTokenPlanSeats({ specType: 'pro' });
    const call = apiClient.callFlatApi.mock.calls[0]?.[0] as {
      params?: Record<string, unknown>;
    };
    expect(call.params?.SeatType).toBe('pro');
  });

  it('omits specType (or sends null) when filter is unset', async () => {
    await service.listTokenPlanSeats();
    const call = apiClient.callFlatApi.mock.calls[0]?.[0] as {
      params?: Record<string, unknown>;
    };
    expect(call.params).not.toHaveProperty('SeatType');
  });

  it('reflects the filter value into result.filter.specType', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse([makeRawSeat({ SpecType: 'pro' })], 1),
    );
    const result = await service.listTokenPlanSeats({ specType: 'pro' });
    expect(result.filter.specType).toBe('pro');
  });

  it('records null filter when no specType passed', async () => {
    const result = await service.listTokenPlanSeats();
    expect(result.filter.specType).toBeNull();
  });

  // ──────── Empty response ────────

  it('returns empty items + total=0 when API yields no SubscriptionList', async () => {
    apiClient.callFlatApi = vi.fn(async () => makeRawResponse([], 0));
    const result = await service.listTokenPlanSeats();
    expect(result.items).toEqual([]);
    expect(result.page.total).toBe(0);
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects a successful-looking response missing its required Items array', async () => {
    apiClient.callFlatApi = vi.fn(async () => ({ Success: true, Data: { Total: 0 } }));
    await expect(service.listTokenPlanSeats()).rejects.toMatchObject({ exitCode: 1 });
  });

  // ──────── Config double-JSON parse ────────

  it('double-parses the Config wire string into a camelCase object', async () => {
    apiClient.callFlatApi = vi.fn(async () => makeRawResponse([makeRawSeat()], 1));
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].config).toEqual({
      planType: 'pro',
      creditValue: 100000,
      seatNum: 1,
      quotaCycle: 'monthly',
    });
  });

  it('keeps an absent optional Config unknown without a diagnostic', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse([makeRawSeat({ InstanceCode: 'subs-empty', Config: '' })], 1),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].config).toBeNull();
    expect(result.diagnostics).toEqual([]);
  });

  it('returns config=null + diagnostic when outer Config is non-JSON garbage', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse([makeRawSeat({ InstanceCode: 'subs-bad', Config: 'not-a-json-string' })], 1),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].config).toBeNull();
    expect(result.diagnostics.some((d) => /subs-bad/.test(d.errorMessage))).toBe(true);
  });

  it('returns config=null + diagnostic when inner JSON is malformed', async () => {
    // Outer is valid JSON-encoded string, but inner content is not JSON.
    const malformedInner = JSON.stringify('{not-valid-inner');
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse([makeRawSeat({ InstanceCode: 'subs-inner', Config: malformedInner })], 1),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].config).toBeNull();
    expect(result.diagnostics.some((d) => /subs-inner/.test(d.errorMessage))).toBe(true);
  });

  it('does not abort batch when one row has a bad Config (others survive)', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse(
        [
          makeRawSeat({ InstanceCode: 'subs-good' }),
          makeRawSeat({ InstanceCode: 'subs-bad', Config: 'garbage' }),
          makeRawSeat({ InstanceCode: 'subs-good2' }),
        ],
        3,
      ),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items).toHaveLength(3);
    expect(result.items[0].config).not.toBeNull();
    expect(result.items[1].config).toBeNull();
    expect(result.items[2].config).not.toBeNull();
  });

  // ──────── EquityList handling ────────

  it('maps the unique declared Credits equity to cycle when present', async () => {
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].cycle).toEqual({
      startTime: '2026-06-14T00:00:00+08:00',
      endTime: '2026-07-14T00:00:00+08:00',
      totalValue: '100000.00000000',
      surplusValue: '91284.56267396',
      unit: 'Credits',
    });
  });

  it('selects Credits when another equity appears first', async () => {
    const credits: RawEquity = {
      EquityType: 'CREDITS',
      CycleStartTime: '2026-06-14T00:00:00+08:00',
      CycleEndTime: '2026-07-14T00:00:00+08:00',
      CycleTotalValue: '1000.00000000',
      CycleSurplusValue: '100.00000000',
      Unit: 'Credits',
    };
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse([
        makeRawSeat({
          EquityList: [
            {
              EquityType: 'REQUESTS',
              CycleStartTime: '2026-05-14T00:00:00+08:00',
              CycleEndTime: '2026-06-14T00:00:00+08:00',
              CycleTotalValue: '999',
              CycleSurplusValue: '888',
            },
            credits,
          ],
        }),
      ]),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].cycle).toEqual({
      startTime: '2026-06-14T00:00:00+08:00',
      endTime: '2026-07-14T00:00:00+08:00',
      totalValue: '1000.00000000',
      surplusValue: '100.00000000',
      unit: 'Credits',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it.each(['REQUESTS', undefined])(
    'returns an unknown cycle when the equity type is %s',
    async (equityType) => {
      apiClient.callFlatApi = vi.fn(async () =>
        makeRawResponse([
          makeRawSeat({
            InstanceCode: 'subs-other-equity',
            EquityList: [
              {
                EquityType: equityType,
                CycleTotalValue: '999',
                CycleSurplusValue: '888',
              },
            ],
          }),
        ]),
      );
      const result = await service.listTokenPlanSeats();
      expect(result.items[0].cycle).toBeNull();
      expect(result.diagnostics).toEqual([
        {
          api: 'GetSubscriptionSeatDetails',
          errorCode: 'EquityListEmpty',
          errorMessage: 'Seat Credits entitlement is unavailable. Instance: "subs-other-equity".',
        },
        {
          api: 'GetSubscriptionSeatDetails',
          errorCode: 'IncompleteCredits',
          errorMessage: 'Seat Credits amounts could not be verified.',
        },
      ]);
    },
  );

  const incompleteCredits = {
    api: 'GetSubscriptionSeatDetails',
    errorCode: 'IncompleteCredits',
    errorMessage: 'Seat Credits amounts could not be verified.',
  };

  it.each([
    {
      total: '1000',
      surplus: '100',
      expectedTotal: '1000',
      expectedSurplus: '100',
      expectedDiagnostics: [],
    },
    {
      total: '1000',
      surplus: undefined,
      expectedTotal: '1000',
      expectedSurplus: null,
      expectedDiagnostics: [incompleteCredits],
    },
    {
      total: undefined,
      surplus: '100',
      expectedTotal: null,
      expectedSurplus: '100',
      expectedDiagnostics: [incompleteCredits],
    },
    {
      total: undefined,
      surplus: undefined,
      expectedTotal: null,
      expectedSurplus: null,
      expectedDiagnostics: [incompleteCredits],
    },
    {
      total: '0',
      surplus: '0',
      expectedTotal: '0',
      expectedSurplus: '0',
      expectedDiagnostics: [],
    },
  ])(
    'uses only cycle amounts when total=$total and surplus=$surplus',
    async ({ total, surplus, expectedTotal, expectedSurplus, expectedDiagnostics }) => {
      apiClient.callFlatApi = vi.fn(async () =>
        makeRawResponse([
          makeRawSeat({
            EquityList: [
              {
                EquityType: 'CREDITS',
                CycleTotalValue: total,
                CycleSurplusValue: surplus,
                TotalValue: '10000',
                SurplusValue: '8000',
              },
            ],
          }),
        ]),
      );
      const result = await service.listTokenPlanSeats();
      expect(result.items[0].cycle).toEqual({
        startTime: null,
        endTime: null,
        totalValue: expectedTotal,
        surplusValue: expectedSurplus,
        unit: 'Credits',
      });
      expect(result.diagnostics).toEqual(expectedDiagnostics);
    },
  );

  it('returns cycle=null + diagnostic when EquityList is empty array', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse([makeRawSeat({ InstanceCode: 'subs-no-equity', EquityList: [] })], 1),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].cycle).toBeNull();
    expect(result.diagnostics.some((d) => /subs-no-equity/.test(d.errorMessage))).toBe(true);
  });

  it('returns cycle=null when EquityList property is missing entirely', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse(
        [makeRawSeat({ InstanceCode: 'subs-undef-equity', EquityList: undefined })],
        1,
      ),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].cycle).toBeNull();
  });

  it('preserves missing cycle amounts as unknown', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse(
        [
          makeRawSeat({
            InstanceCode: 'subs-partial',
            EquityList: [
              {
                EquityType: 'CREDITS',
                CycleStartTime: '2026-06-14T00:00:00+08:00',
                // CycleEndTime / CycleTotalValue / CycleSurplusValue absent
                Unit: 'Credits',
              },
            ],
          }),
        ],
        1,
      ),
    );
    const result = await service.listTokenPlanSeats();
    expect(result.items[0].cycle).toEqual({
      startTime: '2026-06-14T00:00:00+08:00',
      endTime: null,
      totalValue: null,
      surplusValue: null,
      unit: 'Credits',
    });
    expect(result.diagnostics).toEqual([incompleteCredits]);
  });

  // ──────── Amount precision ────────

  it('preserves CycleTotalValue / CycleSurplusValue as strings (full precision)', async () => {
    apiClient.callFlatApi = vi.fn(async () =>
      makeRawResponse(
        [
          makeRawSeat({
            EquityList: [
              {
                EquityType: 'CREDITS',
                CycleStartTime: '2026-06-14T00:00:00+08:00',
                CycleEndTime: '2026-07-14T00:00:00+08:00',
                CycleTotalValue: '100000.00000000',
                CycleSurplusValue: '91284.56267396',
                Unit: 'Credits',
              },
            ],
          }),
        ],
        1,
      ),
    );
    const result = await service.listTokenPlanSeats();
    const cycle = result.items[0].cycle!;
    expect(typeof cycle.totalValue).toBe('string');
    expect(typeof cycle.surplusValue).toBe('string');
    expect(cycle.totalValue).toBe('100000.00000000');
    expect(cycle.surplusValue).toBe('91284.56267396');
  });

  // ──────── API failure ────────

  it('surfaces network errors as a thrown rejection (caller handles)', async () => {
    apiClient.callFlatApi = vi.fn(async () => {
      throw new Error('Network error');
    });
    await expect(service.listTokenPlanSeats()).rejects.toMatchObject({ exitCode: 3 });
  });

  it('throws when API returns Success=false envelope (strict contract)', async () => {
    // Per C23-1 the BSS Type A envelope surfaces business errors at top level
    // (Code/Message). Under the strict contract the service must reject so the
    // caller can map the error rather than consume an empty SubscriptionList.
    apiClient.callFlatApi = vi.fn(async () => ({
      Code: 'InternalError',
      Message: 'Backend unavailable',
      Success: false,
    }));
    await expect(service.listTokenPlanSeats()).rejects.toMatchObject({ exitCode: 1 });
  });

  // ──────── Param identity ────────

  it('targets the declared seat details service and keeps historical statuses in scope', async () => {
    await service.listTokenPlanSeats();
    const call = apiClient.callFlatApi.mock.calls[0]?.[0] as {
      product?: string;
      action?: string;
    };
    expect(call.product).toBe('ModelStudio');
    expect(call.action).toBe('GetSubscriptionSeatDetails');
    expect((call as { params?: Record<string, unknown> }).params).not.toHaveProperty(
      'StatusListStr',
    );
  });

  it('uses the English default and stable seat ordering', async () => {
    await service.listTokenPlanSeats();
    const call = apiClient.callFlatApi.mock.calls[0]?.[0] as {
      params?: Record<string, unknown>;
    };
    expect(call.params?.Locale).toBe('en-US');
    expect(call.params?.SortType).toBe('GMT_MODIFIED_DESC');
  });
});
