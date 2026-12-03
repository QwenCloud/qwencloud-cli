import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, CallFlatApiOptions } from '../../src/api/api-client.js';
import { transformUsageLimit } from '../../src/api/adapters/billing-adapter.js';
import { buildBillingLimitViewModel } from '../../src/view-models/billing/limit.js';
import { integerOption } from '../../src/utils/integer-option.js';
import { isCompleteSinglePage } from '../../src/view-models/pagination.js';
import { getBillingOverview } from '../../src/services/billing-account.js';
import { formatBillingOverviewJson } from '../../src/view-models/billing/overview.js';
import {
  getPaygBreakdown,
  validateBillingPaygOptions,
} from '../../src/services/billing-payg-service.js';
import { loadTokenPlanSeats } from '../../src/services/tokenplan-seat-details.js';
import {
  buildSubscriptionOrdersViewModel,
  formatSubscriptionOrdersJson,
} from '../../src/view-models/subscription/orders.js';
import { commercialOutputLines } from '../../src/ui/commercialOutput.js';
import { subscriptionOrderSpec } from '../../src/ui/SubscriptionOrders.js';
import type { SubscriptionOrders } from '../../src/types/subscription.js';
import { buildTokenPlanSeatsViewModel } from '../../src/view-models/subscription/tokenplan-seats.js';
import type { TokenPlanSeatsResult } from '../../src/types/tokenplan-subscription.js';

afterEach(() => vi.restoreAllMocks());

describe('Preserved international collection boundaries', () => {
  it.each(['REFUNDED', 'RELEASE'])(
    'retains unknown Credits without warnings for an ended %s marker',
    async (status) => {
      const callFlatApi = vi
        .fn<(options: CallFlatApiOptions) => Promise<unknown>>()
        .mockImplementation(async (options) =>
          options.action === 'GetSubscriptionSeatDetails'
            ? {
                Success: true,
                Data: {
                  PageNo: 1,
                  PageSize: 20,
                  Total: 1,
                  Items: [
                    {
                      InstanceCode: 'mock-ended-instance',
                      ProductCode: 'sfm_tokenplanteams_dp_intl',
                      SpecType: 'pro',
                      Status: status,
                      EquityList: [{ EquityType: 'CREDITS', Unit: 'Credits' }],
                    },
                  ],
                },
              }
            : { Success: true, Data: { OrgMemberships: [] } },
        );
      const result = await loadTokenPlanSeats({ callFlatApi } as unknown as ApiClient);
      expect(result.items[0]).toMatchObject({ totalCredits: null, remainingCredits: null });
      expect(result.diagnostics.some((item) => item.errorCode === 'IncompleteCredits')).toBe(false);
    },
  );
  it('keeps explicitly null amounts diagnostic on an ended seat', async () => {
    const callFlatApi = vi
      .fn<(options: CallFlatApiOptions) => Promise<unknown>>()
      .mockImplementation(async (options) =>
        options.action === 'GetSubscriptionSeatDetails'
          ? {
              Success: true,
              Data: {
                PageNo: 1,
                PageSize: 20,
                Total: 1,
                Items: [
                  {
                    InstanceCode: 'mock-ended-instance',
                    ProductCode: 'sfm_tokenplanteams_dp_intl',
                    SpecType: 'pro',
                    Status: 'REFUNDED',
                    EquityList: [
                      {
                        EquityType: 'CREDITS',
                        Unit: 'Credits',
                        CycleTotalValue: null,
                        CycleSurplusValue: null,
                      },
                    ],
                  },
                ],
              },
            }
          : { Success: true, Data: { OrgMemberships: [] } },
      );
    const result = await loadTokenPlanSeats({ callFlatApi } as unknown as ApiClient);
    expect(result.diagnostics.some((item) => item.errorCode === 'IncompleteCredits')).toBe(true);
  });
  it('preserves first-seen monthly models and a separate tax group after aggregation', async () => {
    const callFlatApi = vi
      .fn<(options: CallFlatApiOptions) => Promise<unknown>>()
      .mockImplementation(async (options) =>
        options.action === 'QueryAccountBaseInfoApi'
          ? { Data: { NbId: '2688801000001' } }
          : {
              Success: true,
              Data: [
                {
                  HashKey: 'mock-z',
                  BillingMonth: '2026-10',
                  BaseModel: 'z-model',
                  Currency: 'USD',
                  RequireAmount: '1.20',
                  LineItemCategory: 'Usage',
                  BillQuantity: '0',
                },
                {
                  HashKey: 'mock-a',
                  BillingMonth: '2026-10',
                  BaseModel: 'a-model',
                  Currency: 'USD',
                  RequireAmount: '2.30',
                  LineItemCategory: 'Usage',
                  BillQuantity: '0',
                },
                {
                  HashKey: 'mock-z-second',
                  BillingMonth: '2026-10',
                  BaseModel: 'z-model',
                  Currency: 'USD',
                  RequireAmount: '0.10',
                  LineItemCategory: 'Usage',
                  BillQuantity: '0',
                },
                {
                  HashKey: 'mock-tax',
                  BillingMonth: '2026-10',
                  Currency: 'USD',
                  RequireAmount: '0.40',
                  LineItemCategory: 'TaxFee',
                  BillQuantity: '0',
                },
              ],
              TotalCount: 4,
              MaxResults: 100,
            },
      );
    const result = await getPaygBreakdown(
      { callFlatApi } as unknown as ApiClient,
      { granularity: 'month', from: '2026-10', to: '2026-10' },
      new Date('2026-11-17T10:00:00Z'),
    );
    expect(result.items.map((item) => item.model)).toEqual(['z-model', 'a-model', null]);
    expect(result.items[0]).toMatchObject({
      pretaxPayableAmount: '1.30',
      taxAmount: null,
      payableAmount: null,
    });
    expect(result.items[2]).toMatchObject({
      pretaxPayableAmount: null,
      taxAmount: '0.40',
      payableAmount: null,
    });
    expect(result.items[1]).toMatchObject({ currency: 'USD', pretaxPayableAmount: '2.30' });
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('totalsScope');
  });
});

describe('International billing and subscription contracts', () => {
  it('shows every selected seat filter without changing JSON values', () => {
    const result: TokenPlanSeatsResult = {
      items: [],
      diagnostics: [],
      page: { current: 1, size: 20, total: 0 },
      filter: { specType: 'pro', assignment: 'assigned', memberId: 'mock-member-1234567890' },
    };
    expect(buildTokenPlanSeatsViewModel(result, 'text').header?.filter).toBe(
      'seat-type=pro · status=all · assignment=assigned · member-id=mock-member-1234567890',
    );
    expect(buildTokenPlanSeatsViewModel(result, 'json').filter).toEqual(result.filter);
  });
  it.each([undefined, null, '', '  '])('keeps an absent threshold unknown: %j', (threshold) => {
    const raw = { Status: 'INACTIVE', Currency: 'USD', AlertThreshold: threshold } as Parameters<
      typeof transformUsageLimit
    >[0];
    const value = transformUsageLimit(raw);
    expect(value).toEqual({
      status: 'INACTIVE',
      currency: 'USD',
      limitAmount: null,
      alertThreshold: null,
    });
    expect(
      buildBillingLimitViewModel(value, { currency: 'USD', locale: 'en-US', columns: 100 })
        .fields[2].value,
    ).toBe('—');
  });
  it.each([0, '0', 80, '80'])('retains an explicit threshold: %j', (threshold) => {
    const value = transformUsageLimit({
      Status: 'NORMAL',
      Currency: 'USD',
      LimitAmount: '1000.00',
      AlertThreshold: threshold,
    });
    expect(value.alertThreshold).toBe(String(threshold));
    expect(
      buildBillingLimitViewModel(value, { currency: 'USD', locale: 'en-US', columns: 100 })
        .fields[2].value,
    ).toBe(String(threshold) + '%');
  });
  it.each(['0', '-1', '1.2', '2abc', '2\n', ' 2', '2 ', '1e2', '0x10', '9007199254740992', '101'])(
    'rejects an explicit invalid integer: %j',
    (value) => {
      expect(() => integerOption(value, '--page-size', 20, 100)).toThrow(
        expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 4 }),
      );
    },
  );
  it('uses defaults only when integer options are omitted', () => {
    expect(integerOption(undefined, '--page', 1, 10000)).toBe(1);
    expect(integerOption('100', '--page-size', 20, 100)).toBe(100);
    expect(integerOption('10000', '--page', 1, 10000)).toBe(10000);
  });
  it.each([
    [{ page: 1, pageSize: 20, itemCount: 20, totalCount: 20, hasMore: false }, true],
    [{ page: 1, pageSize: 20, itemCount: 0, totalCount: 0 }, true],
    [{ page: 2, pageSize: 20, itemCount: 1, totalCount: 21, hasMore: false }, false],
    [{ page: 1, pageSize: 20, itemCount: 10, totalCount: 20 }, false],
    [{ page: 1, pageSize: 20, itemCount: 20, totalCount: null }, false],
    [{ page: 1, pageSize: 20, itemCount: 20, totalCount: 20, hasMore: true }, false],
    [{ page: 1, pageSize: 20, itemCount: 20, totalCount: 20, hasMore: null }, false],
    [{ page: 1, pageSize: 20.5, itemCount: 20, totalCount: 20 }, false],
  ] as const)(
    'uses static output only for a verified complete first page: %j',
    (input, expected) => {
      expect(isCompleteSinglePage(input)).toBe(expected);
    },
  );
  it('uses the complete current UTC month even on its 31st day', () => {
    expect(
      validateBillingPaygOptions({ granularity: 'day' }, new Date('2026-10-31T23:30:00Z')),
    ).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    expect(
      validateBillingPaygOptions(
        { granularity: 'day', to: '2026-10-30' },
        new Date('2026-10-31T23:30:00Z'),
      ),
    ).toMatchObject({ from: '2026-10-25', to: '2026-10-30' });
  });
  it.each(['payg', 'subscription'] as const)(
    'queries only the selected %s amounts and associated taxes',
    async (chargeType) => {
      const callFlatApi = vi
        .fn<(options: CallFlatApiOptions) => Promise<unknown>>()
        .mockImplementation(async (options) =>
          options.action === 'QueryAccountBaseInfoApi'
            ? { Data: { NbId: '2688801000001' } }
            : {
                Success: true,
                Data: [
                  {
                    BillingCycle: '202510',
                    Currency: 'USD',
                    TotalPricePostTaxFee: '108.123400',
                    TotalPriceSettleFee: '100.000000',
                    TotalPriceTaxFee: '8.123400',
                  },
                ],
              },
        );
      const api = { callFlatApi } as unknown as ApiClient;
      const result = await getBillingOverview(api, { from: '2025-10', to: '2025-10', chargeType });
      expect(callFlatApi).toHaveBeenCalledTimes(2);
      expect(callFlatApi.mock.calls[1][0]).toMatchObject({
        product: 'BssOpenAPI-V3',
        action: 'ListSettleBillTotalSummary',
        params: { ChargeType: chargeType === 'payg' ? 'postpaid' : 'prepaid' },
      });
      const json = formatBillingOverviewJson(result, chargeType);
      expect(json.chargeType).toBe(chargeType);
      expect(json.cycles[0]).toMatchObject({
        pretaxPayableAmount: '100.00',
        taxAmount: '8.1234',
        [chargeType === 'payg' ? 'paygAmount' : 'subscriptionAmount']: '108.1234',
      });
      expect(json.cycles[0]).not.toHaveProperty(
        chargeType === 'payg' ? 'subscriptionAmount' : 'paygAmount',
      );
      expect(json.cycles[0]).not.toHaveProperty('totalAmount');
    },
  );
  it.each(['payg', 'subscription'] as const)(
    'does not turn a failed selected %s query into success',
    async (chargeType) => {
      const callFlatApi = vi
        .fn<(options: CallFlatApiOptions) => Promise<unknown>>()
        .mockImplementation(async (options) =>
          options.action === 'QueryAccountBaseInfoApi'
            ? { Data: { NbId: '2688801000001' } }
            : { Success: false, Code: 'ServiceUnavailable' },
        );
      await expect(
        getBillingOverview({ callFlatApi } as unknown as ApiClient, {
          from: '2025-10',
          to: '2025-10',
          chargeType,
        }),
      ).rejects.toMatchObject({ code: 'BILLING_QUERY_FAILED', exitCode: 1 });
    },
  );
  it.each([24926.61224, '24926.6122400000000001', 0, -0])(
    'accepts verified fractional seat credits without losing string precision: %j',
    async (remaining) => {
      const callFlatApi = vi
        .fn<(options: CallFlatApiOptions) => Promise<unknown>>()
        .mockImplementation(async (options) =>
          options.action === 'GetSubscriptionSeatDetails'
            ? {
                Success: true,
                Data: {
                  PageNo: 1,
                  PageSize: 20,
                  Total: 1,
                  Items: [
                    {
                      InstanceCode: 'mock-instance',
                      SeatId: 'mock-seat',
                      ProductCode: 'sfm_tokenplanteams_dp_intl',
                      SpecType: 'pro',
                      Status: 'NORMAL',
                      AssignedStatus: 'UNASSIGNED',
                      EquityList: [
                        {
                          EquityType: 'CREDITS',
                          Unit: 'Credits',
                          CycleTotalValue: 25000,
                          CycleSurplusValue: remaining,
                        },
                      ],
                    },
                  ],
                },
              }
            : { Success: true, Data: { OrgMemberships: [] } },
        );
      const result = await loadTokenPlanSeats({ callFlatApi } as unknown as ApiClient);
      expect(result.items[0].remainingCredits).toBe(String(remaining));
      expect(result.diagnostics.some((item) => item.errorCode === 'IncompleteCredits')).toBe(false);
    },
  );
  it.each([-1, Number.POSITIVE_INFINITY, 9007199254740992, 0.0000000000001])(
    'keeps invalid numeric Credits diagnostic: %j',
    async (remaining) => {
      const callFlatApi = vi
        .fn<(options: CallFlatApiOptions) => Promise<unknown>>()
        .mockImplementation(async (options) =>
          options.action === 'GetSubscriptionSeatDetails'
            ? {
                Success: true,
                Data: {
                  PageNo: 1,
                  PageSize: 20,
                  Total: 1,
                  Items: [
                    {
                      InstanceCode: 'mock-instance',
                      ProductCode: 'sfm_tokenplanteams_dp_intl',
                      SpecType: 'pro',
                      Status: 'NORMAL',
                      AssignedStatus: 'UNASSIGNED',
                      EquityList: [
                        {
                          EquityType: 'CREDITS',
                          Unit: 'Credits',
                          CycleTotalValue: 25000,
                          CycleSurplusValue: remaining,
                        },
                      ],
                    },
                  ],
                },
              }
            : { Success: true, Data: { OrgMemberships: [] } },
        );
      const result = await loadTokenPlanSeats({ callFlatApi } as unknown as ApiClient);
      expect(result.items[0].remainingCredits).toBeNull();
      expect(result.diagnostics.some((item) => item.errorCode === 'IncompleteCredits')).toBe(true);
    },
  );
  it('expands international order details while preserving machine names and timestamps', () => {
    const source: SubscriptionOrders = {
      orders: [
        {
          orderId: 'mock-order',
          orderType: 'BUY',
          status: 'PAID',
          orderTime: '2026-11-17T11:00:00+08:00',
          currency: 'USD',
          amount: '108.30',
          subscriptionName: 'Token Plan Team Edition - Add-On Pack',
          planOrSeatName: 'Token Plan Team Edition - Add-On Pack ×1',
          createdAt: '2026-11-17T11:00:00+08:00',
          paidAt: '2026-11-17T11:01:00+08:00',
          pretaxPayableAmount: '100.20',
          taxAmount: '8.10',
          payableAmount: '108.30',
          paymentCurrency: 'USD',
          detail: {
            orderId: 'mock-order',
            orderType: 'BUY',
            status: 'PAID',
            orderTime: '2026-11-17T11:00:00+08:00',
            amount: '108.30',
            items: [],
            invoiceUrl: null,
            instanceIds: ['mock-full-instance-12345678901234567890'],
          },
        },
      ],
      pagination: { page: 1, pageSize: 20, total: 1, hasMore: false },
    };
    const vm = buildSubscriptionOrdersViewModel(source);
    const out = commercialOutputLines(subscriptionOrderSpec(vm), 60).join('\n');
    expect(out).toContain('ORDER DETAILS — mock-order');
    expect(out).toContain('Plan/Seat Name: Add-On Pack ×1');
    expect(out).toContain('Created At: 2026-11-17 03:00:00');
    expect(out).toContain('Pretax: 100.20 USD');
    expect(out).toContain('Tax: 8.10 USD');
    expect(out).toContain('mock-full-instance-12345678901234567890');
    expect(out).toContain('Times: UTC (UTC+0).');
    expect(out).not.toContain('+00:00');
    const json = formatSubscriptionOrdersJson(source);
    expect((json.orders as Array<Record<string, unknown>>)[0]).toMatchObject({
      planOrSeatName: 'Token Plan Team Edition - Add-On Pack ×1',
      createdAt: '2026-11-17T11:00:00+08:00',
      pretaxPayableAmount: '100.20',
      taxAmount: '8.10',
    });
  });
});
