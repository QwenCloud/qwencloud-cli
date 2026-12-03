import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../src/api/api-client.js';
import { querySubscriptionOrders } from '../../src/services/subscription-orders.js';
import type { ListOrdersOptions } from '../../src/types/subscription.js';
import { CliError } from '../../src/utils/errors.js';
import { GatewayBusinessError } from '../../src/api/request-adapter.js';
import {
  buildSubscriptionOrdersViewModel,
  formatSubscriptionOrdersJson,
} from '../../src/view-models/subscription/orders.js';

interface Request {
  product: string;
  action: string;
  params?: Record<string, unknown>;
  signal?: AbortSignal;
}

function makeApi() {
  const callFlatApi = vi.fn<(request: Request) => Promise<unknown>>();
  return { api: { callFlatApi } as unknown as ApiClient, callFlatApi };
}

const defaultOptions: ListOrdersOptions = { page: 1, pageSize: 20 };
const commodity = 'sfm_tokenplansolo_public_intl';
const identity = { Data: { NbId: '2688801000001' } };

function order(overrides: Record<string, unknown> = {}) {
  return {
    OrderId: 'mock-order-001',
    OrderType: 'BUY',
    OrderStatus: 'PAID',
    GmtCreate: '2026-10-01T10:00:00Z',
    GmtPay: '2026-10-01T10:01:00Z',
    PayAmount: '99.00',
    TradeAmount: '108.30',
    SettTaxAmount: '8.10',
    OriginalAmount: '120.00',
    DiscountAmount: '10.00',
    CouponAmount: '1.70',
    Currency: 'USD',
    SettCurrency: 'USD',
    CommodityCode: commodity,
    CommodityName: 'Individual Token Plan',
    ...overrides,
  };
}

function list(rows: Record<string, unknown>[], total = rows.length) {
  return { Data: rows, TotalCount: total, PageSize: 20, CurrentPage: 1 };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-05T08:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('International subscription order queries', () => {
  it.each([
    { status: 'UNPAID', time: '2026-11-02T20:01:00+08:00', paidAt: null, display: '—' },
    { status: 'UNPAID', time: 1793620860000, paidAt: null, display: '—' },
    {
      status: 'PAID',
      time: '2026-11-02T20:01:00+08:00',
      paidAt: '2026-11-02T20:01:00+08:00',
      display: '2026-11-02 12:01:00',
    },
    {
      status: 'PAID',
      time: 1793620860000,
      paidAt: '2026-11-02T12:01:00.000Z',
      display: '2026-11-02 12:01:00',
    },
    { status: 'PAID', time: undefined, paidAt: null, display: '—' },
    { status: 'PAID', time: null, paidAt: null, display: '—' },
    { status: 'PAID', time: '', paidAt: null, display: '—' },
    { status: 'PAID', time: '  ', paidAt: null, display: '—' },
    { status: 'PAID', time: '2026-11-02 20:01:00', paidAt: null, display: '—' },
    {
      status: 'CANCELED',
      time: '2026-11-02T20:01:00+08:00',
      paidAt: '2026-11-02T20:01:00+08:00',
      display: '2026-11-02 12:01:00',
    },
    {
      status: 'FUTURE_STATUS',
      time: '2026-11-02T20:01:00+08:00',
      paidAt: '2026-11-02T20:01:00+08:00',
      display: '2026-11-02 12:01:00',
    },
  ])(
    'keeps payment time semantics for $status with $time',
    async ({ status, time, paidAt, display }) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'QueryOrderList')
          return list([order({ OrderStatus: status, GmtPay: time })]);
        return { Data: { OrderId: 'mock-order-001' } };
      });
      const result = await querySubscriptionOrders(api, defaultOptions);
      expect(result.orders[0]).toMatchObject({
        status,
        paidAt,
        createdAt: '2026-10-01T10:00:00Z',
        orderTime: '2026-10-01T10:00:00Z',
      });
      expect(formatSubscriptionOrdersJson(result)).toHaveProperty('orders.0.paidAt', paidAt);
      expect(buildSubscriptionOrdersViewModel(result).items[0].paidAtDisplay).toBe(display);
    },
  );

  it('keeps the legacy payment-time fallback even when unpaid payment time is suppressed', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'QueryOrderList'
          ? list([order({ GmtCreate: undefined, OrderStatus: undefined, Status: 'UNPAID' })])
          : { Data: { OrderId: 'mock-order-001' } },
    );
    const result = await querySubscriptionOrders(api, defaultOptions);
    expect(result.orders[0]).toMatchObject({
      paymentStatus: 'unpaid',
      paidAt: null,
      createdAt: null,
      orderTime: '2026-10-01T10:01:00Z',
    });
    expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
      'orders.0.orderTime',
      '2026-10-01T10:01:00Z',
    );
    expect(buildSubscriptionOrdersViewModel(result).items[0].paidAtDisplay).toBe('—');
  });

  it.each(['gateway error', 'Code envelope', 'code envelope'])(
    'maps only the explicit InvalidOrderId %s to a sanitized argument error',
    async (shape) => {
      const backendMessage =
        'The parameter OrderId in the request is invalid. Mock backend diagnostic.';
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (shape === 'gateway error')
          throw new GatewayBusinessError('InvalidOrderId', backendMessage);
        return shape === 'Code envelope'
          ? { Success: false, Code: 'InvalidOrderId', Message: backendMessage }
          : { success: false, code: 'InvalidOrderId', message: backendMessage };
      });
      const failure = await querySubscriptionOrders(api, {
        ...defaultOptions,
        orderId: 'demo-order-001',
      }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
        message: expect.stringMatching(/(?:OrderId|--order-id|订单号)/),
      });
      expect(failure).toHaveProperty(
        'message',
        expect.not.stringContaining('Mock backend diagnostic'),
      );
      expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'QueryOrderList',
      ]);
    },
  );

  it('does not classify an unknown gateway business code by its order-ID error text', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      throw new GatewayBusinessError(
        'MockBusinessFailure',
        'The parameter OrderId in the request is invalid.',
      );
    });
    await expect(
      querySubscriptionOrders(api, { ...defaultOptions, orderId: 'demo-order-001' }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', exitCode: 1 });
    expect(callFlatApi).toHaveBeenCalledTimes(2);
  });

  it.each(['Code', 'code'])(
    'preserves the protocol-error classification of another failed %s envelope',
    async (field) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity
          : { Success: false, [field]: 'MockBusinessFailure', Message: 'InvalidOrderId' },
      );
      await expect(
        querySubscriptionOrders(api, { ...defaultOptions, orderId: 'demo-order-001' }),
      ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
      expect(callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it('does not infer InvalidOrderId from a failed envelope that has no business code', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : {
            Success: false,
            Message: 'InvalidOrderId: The parameter OrderId in the request is invalid.',
          },
    );
    await expect(
      querySubscriptionOrders(api, { ...defaultOptions, orderId: 'demo-order-001' }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', exitCode: 1 });
    expect(callFlatApi).toHaveBeenCalledTimes(2);
  });

  it.each([
    { code: 'AUTH_REQUIRED', exitCode: 2 },
    { code: 'NETWORK_ERROR', exitCode: 3 },
  ] as const)('keeps $code classification for order queries', async ({ code, exitCode }) => {
    const { api, callFlatApi } = makeApi();
    const error = new CliError({ code, message: 'Mock order query failure', exitCode });
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      throw error;
    });
    await expect(
      querySubscriptionOrders(api, { ...defaultOptions, orderId: 'demo-order-001' }),
    ).rejects.toMatchObject({ code, exitCode });
    expect(callFlatApi).toHaveBeenCalledTimes(2);
  });

  it('sends REFUND and preserves the returned paid refund classification', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'QueryOrderList'
          ? list([order({ OrderType: 'REFUND' })])
          : {},
    );
    const result = await querySubscriptionOrders(api, { ...defaultOptions, type: 'refund' });
    expect(callFlatApi.mock.calls[1]?.[0].params).toMatchObject({ OrderType: 'REFUND' });
    expect(result.orders[0]).toMatchObject({
      orderType: 'REFUND',
      transactionType: 'refund',
      paymentStatus: 'paid',
    });
  });
  it('rejects refund plus paid before resolving the account identity', async () => {
    const { api, callFlatApi } = makeApi();
    await expect(
      querySubscriptionOrders(api, { ...defaultOptions, type: 'refund', paymentStatus: 'paid' }),
    ).rejects.toMatchObject({ exitCode: 4 });
    expect(callFlatApi).not.toHaveBeenCalled();
  });
  it('rejects a refund in a paid response before requesting order details', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : list([order({ OrderType: 'REFUND' })]),
    );
    await expect(
      querySubscriptionOrders(api, { ...defaultOptions, paymentStatus: 'paid' }),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
      'QueryAccountBaseInfoApi',
      'QueryOrderList',
    ]);
  });
  it('retains legacy amount while exposing precise independent settlement and catalogue amounts', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'QueryOrderList') return list([order()]);
      return {
        Data: { OrderId: 'mock-order-001', FeaturesMap: { TOKEN_PLAN_PRICE_CYCLE: 'MONTH' } },
      };
    });
    const result = await querySubscriptionOrders(api, defaultOptions);
    expect(result.orders[0]).toMatchObject({
      orderId: 'mock-order-001',
      amount: '99.00',
      payableAmount: '108.30',
      pretaxPayableAmount: '100.20',
      taxAmount: '8.10',
      listPrice: '120.00',
      discountAmount: '10.00',
      couponAmount: '1.70',
      currency: 'USD',
      paymentCurrency: 'USD',
      subscriptionName: 'Individual Token Plan',
      billingTerm: 'monthly',
      createdAt: '2026-10-01T10:00:00Z',
      paidAt: '2026-10-01T10:01:00Z',
    });
    expect(result.pagination).toMatchObject({
      page: 1,
      pageSize: 20,
      total: 1,
      totalCount: 1,
      hasMore: false,
    });
    expect(callFlatApi.mock.calls[0]![0].action).toBe('QueryAccountBaseInfoApi');
  });

  it('uses settlement currency independently of the catalogue currency', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'QueryOrderList'
          ? list([order({ Currency: 'EUR', SettCurrency: 'USD', OriginalAmount: '90.00' })])
          : { Data: { OrderId: 'mock-order-001' } },
    );
    const result = await querySubscriptionOrders(api, defaultOptions);
    expect(result.orders[0]).toMatchObject({
      listPrice: '90.00',
      listPriceCurrency: 'EUR',
      paymentCurrency: 'USD',
      payableAmount: '108.30',
      pretaxPayableAmount: '100.20',
      taxAmount: '8.10',
    });
  });

  it('keeps missing taxes unknown instead of treating the settlement as pretax', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'QueryOrderList'
          ? list([order({ SettTaxAmount: undefined })])
          : { Data: { OrderId: 'mock-order-001' } },
    );
    const result = await querySubscriptionOrders(api, defaultOptions);
    expect(result.orders[0]).toMatchObject({
      payableAmount: '108.30',
      taxAmount: null,
      pretaxPayableAmount: null,
    });
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('preserves high precision through exact subtraction and keeps unpaid timestamps null', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'QueryOrderList'
          ? list([
              order({
                TradeAmount: '9007199254740993.03',
                SettTaxAmount: '0.02',
                GmtPay: undefined,
                OrderStatus: 'UNPAID',
              }),
            ])
          : { Data: { OrderId: 'mock-order-001' } },
    );
    expect((await querySubscriptionOrders(api, defaultOptions)).orders[0]).toMatchObject({
      payableAmount: '9007199254740993.03',
      taxAmount: '0.02',
      pretaxPayableAmount: '9007199254740993.01',
      paidAt: null,
    });
  });

  it('retains all legacy amount fallback sources independently of new tax fields', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : list([
            order({ OrderId: 'mock-pay', OrderType: 'UPGRADE', PayAmount: '1.01' }),
            order({
              OrderId: 'mock-trade',
              OrderType: 'UPGRADE',
              PayAmount: undefined,
              TradeAmount: '2.02',
            }),
            order({
              OrderId: 'mock-cash',
              OrderType: 'UPGRADE',
              PayAmount: undefined,
              TradeAmount: undefined,
              CashAmount: '3.03',
            }),
            order({
              OrderId: 'mock-original',
              OrderType: 'UPGRADE',
              PayAmount: undefined,
              TradeAmount: undefined,
              OriginalAmount: '4.04',
            }),
            order({
              OrderId: 'mock-posttax',
              OrderType: 'UPGRADE',
              PayAmount: undefined,
              TradeAmount: undefined,
              OriginalAmount: undefined,
              PostTaxAmount: '5.05',
            }),
            order({
              OrderId: 'mock-pretax',
              OrderType: 'UPGRADE',
              PayAmount: undefined,
              TradeAmount: undefined,
              OriginalAmount: undefined,
              PretaxAmount: '6.06',
            }),
            order({
              OrderId: 'mock-amount',
              OrderType: 'UPGRADE',
              PayAmount: undefined,
              TradeAmount: undefined,
              OriginalAmount: undefined,
              Amount: '7.07',
            }),
          ]),
    );
    const result = await querySubscriptionOrders(api, defaultOptions);
    expect(result.orders.map((row) => row.amount)).toEqual([
      '1.01',
      '2.02',
      '3.03',
      '4.04',
      '5.05',
      '6.06',
      '7.07',
    ]);
  });

  it('sends one-sided UTC creation dates and all selected filters without adding the absent date', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : list([]),
    );
    await querySubscriptionOrders(api, {
      ...defaultOptions,
      from: '2026-10-01',
      type: 'renew',
      paymentStatus: 'paid',
      commodityCodeList: commodity,
    });
    const request = callFlatApi.mock.calls[1]![0];
    expect(request).toMatchObject({
      product: 'BssOpenAPI-V3',
      action: 'QueryOrderList',
      params: {
        Nbid: '2688801000001',
        CurrentPage: 1,
        PageSize: 20,
        CommodityCodeList: commodity,
        startDate: Date.parse('2026-10-01T00:00:00.000Z'),
        OrderType: 'RENEW',
        OrderStatus: 'PAID',
      },
    });
    expect(request.params).not.toHaveProperty('endDate');
  });

  it('rejects a row outside an exact order ID filter', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : list([order({ OrderId: 'mock-order-001-more' })]),
    );
    await expect(
      querySubscriptionOrders(api, { ...defaultOptions, orderId: 'mock-order-001' }),
    ).rejects.toMatchObject({ exitCode: 1 });
  });

  it('rejects a row outside the requested payment status instead of accepting an unfiltered list', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : list([order({ OrderStatus: 'UNPAID' })]),
    );
    await expect(
      querySubscriptionOrders(api, { ...defaultOptions, paymentStatus: 'paid' }),
    ).rejects.toMatchObject({ exitCode: 1 });
  });

  it.each([{}, { Data: [] }, { Data: [], TotalCount: -1 }, { Data: {}, TotalCount: 1 }])(
    'rejects malformed required list envelopes %j',
    async (response) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi' ? identity : response,
      );
      await expect(querySubscriptionOrders(api, defaultOptions)).rejects.toMatchObject({
        exitCode: 1,
      });
    },
  );

  it.each([
    { label: 'empty current page', rows: [] },
    {
      label: 'short non-final page',
      rows: Array.from({ length: 19 }, (_, index) =>
        order({ OrderId: `mock-current-${index + 1}`, OrderType: 'UPGRADE' }),
      ),
    },
  ])('rejects an incomplete fixed-size order page: $label', async ({ rows }) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity : list(rows, 25),
    );
    await expect(querySubscriptionOrders(api, defaultOptions)).rejects.toMatchObject({
      code: 'PROTOCOL_ERROR',
      exitCode: 1,
    });
    expect(callFlatApi).toHaveBeenCalledTimes(2);
  });

  it.each([
    { page: 1, total: 25, length: 20, hasMore: true },
    { page: 2, total: 25, length: 5, hasMore: false },
    { page: 3, total: 25, length: 0, hasMore: false },
    { page: 1, total: 0, length: 0, hasMore: false },
  ])(
    'retains complete and legal empty order pages: $page/$total/$length',
    async ({ page: requestedPage, total, length, hasMore }) => {
      const { api, callFlatApi } = makeApi();
      const rows = Array.from({ length }, (_, index) =>
        order({ OrderId: `mock-page-${requestedPage}-${index + 1}`, OrderType: 'UPGRADE' }),
      );
      callFlatApi.mockImplementation(async ({ action, params }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'QueryOrderList')
          return { ...list(rows, total), CurrentPage: requestedPage };
        return { Data: { OrderId: params?.OrderId } };
      });
      const result = await querySubscriptionOrders(api, {
        ...defaultOptions,
        page: requestedPage,
      });
      expect(result.orders).toHaveLength(length);
      expect(result.pagination).toEqual({
        page: requestedPage,
        pageSize: 20,
        total,
        totalCount: total,
        hasMore,
      });
      expect(
        callFlatApi.mock.calls.filter(([request]) => request.action === 'QueryAccountBaseInfoApi'),
      ).toHaveLength(1);
      expect(
        callFlatApi.mock.calls.filter(([request]) => request.action === 'QueryOrderList'),
      ).toHaveLength(1);
    },
  );

  it('queries refund details using the exact list UID and the direct response shape', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'QueryOrderList')
        return list([order({ OrderType: 'REFUND', Uid: 2688801000002 })]);
      return {
        OrderId: 'mock-order-001',
        TradeAmount: '-4.25',
        SettTaxAmount: '-0.25',
        SettCurrency: 'USD',
      };
    });
    const result = await querySubscriptionOrders(api, {
      ...defaultOptions,
      orderId: 'mock-order-001',
      detail: true,
    });
    expect(callFlatApi).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        action: 'QueryRefundOrderDetail',
        params: { orderId: 'mock-order-001', uid: '2688801000002', Nbid: '2688801000001' },
      }),
    );
    expect(result.orders[0]?.detail).toMatchObject({
      orderId: 'mock-order-001',
      amount: '-4.25',
      payableAmount: '-4.25',
      pretaxPayableAmount: '-4.00',
      taxAmount: '-0.25',
    });
    expect(result.orders[0]).not.toHaveProperty('Uid');
  });

  describe('Detail monetary sources', () => {
    async function queryDetail(
      listFields: Record<string, unknown> = {},
      detailFields: Record<string, unknown> = {},
      refund = false,
      failed = false,
    ) {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'QueryOrderList')
          return list([
            order({
              OriginalAmount: undefined,
              DiscountAmount: undefined,
              CouponAmount: undefined,
              OrderType: refund ? 'REFUND' : 'BUY',
              Uid: '2688801000002',
              ...listFields,
            }),
          ]);
        if (failed) throw new Error('Mock detail unavailable');
        const raw = order({ Currency: 'EUR', SettCurrency: 'GBP', ...detailFields });
        return refund ? raw : { Data: raw };
      });
      return querySubscriptionOrders(api, {
        ...defaultOptions,
        orderId: 'mock-order-001',
        detail: true,
      });
    }

    it('supplements absent catalogue, discount and coupon values with their source currencies', async () => {
      const result = await queryDetail();
      expect(result.orders[0]).toMatchObject({
        listPrice: null,
        discountAmount: null,
        couponAmount: null,
        payableAmount: '108.30',
        paymentCurrency: 'USD',
      });
      expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
        'orders.0',
        expect.objectContaining({
          listPrice: '120.00',
          listPriceCurrency: 'EUR',
          discountAmount: '10.00',
          discountAmountCurrency: 'GBP',
          couponAmount: '1.70',
          couponAmountCurrency: 'GBP',
          payableAmount: '108.30',
        }),
      );
    });

    it('selects each amount independently, retaining known zero and twelve-decimal precision', async () => {
      const result = await queryDetail({
        OriginalAmount: '100.123456789012',
        DiscountAmount: '0',
        Currency: 'JPY',
      });
      expect(result.orders[0]?.detail).toMatchObject({
        listPrice: '100.123456789012',
        listPriceCurrency: 'JPY',
        discountAmount: '0.00',
        discountAmountCurrency: 'USD',
        couponAmount: '1.70',
        couponAmountCurrency: 'GBP',
      });
    });

    it.each([undefined, null, 'invalid'])(
      'does not borrow detail currency for a known list amount with currency %s',
      async (currency) => {
        const result = await queryDetail({
          OriginalAmount: '120',
          DiscountAmount: '0',
          CouponAmount: '1.70',
          Currency: currency,
          SettCurrency: currency,
        });
        expect(result.orders[0]?.detail).toMatchObject({
          listPrice: '120.00',
          listPriceCurrency: null,
          discountAmount: '0.00',
          discountAmountCurrency: null,
          couponAmount: '1.70',
          couponAmountCurrency: null,
        });
      },
    );

    it.each([undefined, null, 'invalid'])(
      'does not borrow list currency for detail amounts with currency %s',
      async (currency) => {
        const result = await queryDetail({}, { Currency: currency, SettCurrency: currency });
        expect(result.orders[0]?.detail).toMatchObject({
          listPrice: '120.00',
          listPriceCurrency: null,
          discountAmount: '10.00',
          discountAmountCurrency: null,
          couponAmount: '1.70',
          couponAmountCurrency: null,
        });
      },
    );

    it.each([undefined, null, '', 'invalid'])(
      'keeps missing or invalid detail amounts %s unknown',
      async (amount) => {
        const result = await queryDetail(
          {},
          {
            OriginalAmount: amount,
            DiscountAmount: amount,
            CouponAmount: amount,
          },
        );
        expect(result.orders[0]?.detail).toMatchObject({
          listPrice: null,
          discountAmount: null,
          couponAmount: null,
        });
        const detailDiagnostics =
          result.diagnostics?.filter((entry) => entry.api === 'QueryOrderDetail') ?? [];
        expect(detailDiagnostics.length).toBe(amount === 'invalid' ? 3 : 0);
      },
    );

    it('retains exact zero and precision from the detail without filling unknown payable', async () => {
      const result = await queryDetail(
        { TradeAmount: undefined },
        {
          OriginalAmount: '120.123456789012',
          DiscountAmount: '0.000000000001',
          CouponAmount: '0',
        },
      );
      expect(result.orders[0]?.detail).toMatchObject({
        listPrice: '120.123456789012',
        discountAmount: '0.000000000001',
        couponAmount: '0.00',
        amount: null,
        payableAmount: null,
      });
    });

    it.each([false, true])(
      'masks supplemental amounts when the list hidden flag is %s',
      async (listHidden) => {
        const result = await queryDetail(
          { NeedHidePriceAndButton: listHidden },
          { NeedHidePriceAndButton: !listHidden },
        );
        expect(result.orders[0]?.detail).toMatchObject({
          listPrice: null,
          discountAmount: null,
          couponAmount: null,
          amount: null,
          payableAmount: null,
        });
        expect(JSON.stringify(formatSubscriptionOrdersJson(result))).not.toMatch(
          /120\.00|10\.00|1\.70|108\.30/,
        );
      },
    );

    it('retains the base order and an explicit error when details fail', async () => {
      const result = await queryDetail({}, {}, false, true);
      expect(result.orders[0]?.detail).toBeUndefined();
      expect(result.orders[0]?.detailError).toBeTruthy();
      expect(result.orders[0]?.payableAmount).toBe('108.30');
    });

    it.each([
      { trade: '-4.25', tax: '-0.25', expected: '-4.25', pretax: '-4.00' },
      { trade: '0', tax: '0', expected: '0.00', pretax: '0.00' },
      {
        trade: '-0.000000000001',
        tax: '0',
        expected: '-0.000000000001',
        pretax: '-0.000000000001',
      },
      { trade: undefined, tax: undefined, expected: null, pretax: null },
      { trade: 'invalid', tax: '0', expected: null, pretax: null },
    ])(
      'uses final refund payable for both detail amount fields: $trade',
      async ({ trade, tax, expected, pretax }) => {
        const result = await queryDetail(
          { OriginalAmount: '999', Currency: 'JPY' },
          {
            TradeAmount: trade,
            SettTaxAmount: tax,
            Currency: 'USD',
            SettCurrency: 'USD',
            OriginalAmount: '5',
            DiscountAmount: '0',
            CouponAmount: '0',
          },
          true,
        );
        expect(result.orders[0]).toMatchObject({
          payableAmount: expected,
          pretaxPayableAmount: pretax,
          listPrice: '5.00',
          listPriceCurrency: 'USD',
          detail: {
            amount: expected,
            payableAmount: expected,
            pretaxPayableAmount: pretax,
            listPrice: '5.00',
            listPriceCurrency: 'USD',
            discountAmount: '0.00',
            discountAmountCurrency: 'USD',
            couponAmount: '0.00',
            couponAmountCurrency: 'USD',
          },
        });
        expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
          'orders.0.payableAmount',
          expected,
        );
      },
    );

    it('keeps unknown refund amounts and currencies independent of the original order', async () => {
      const result = await queryDetail(
        { OriginalAmount: '999', Currency: 'JPY' },
        {
          OriginalAmount: undefined,
          DiscountAmount: undefined,
          CouponAmount: undefined,
          TradeAmount: '-4.25',
          Currency: undefined,
          SettCurrency: undefined,
        },
        true,
      );
      expect(result.orders[0]).toMatchObject({
        listPrice: null,
        listPriceCurrency: null,
        paymentCurrency: null,
        payableAmount: null,
      });
      expect(result.orders[0]?.detail).toMatchObject({
        listPrice: null,
        listPriceCurrency: null,
        amount: null,
        payableAmount: null,
      });
    });

    it('masks the final refund amount when its detail requires hiding', async () => {
      const result = await queryDetail(
        {},
        { TradeAmount: '-4.25', NeedHidePriceAndButton: true },
        true,
      );
      expect(result.orders[0]).toMatchObject({
        payableAmount: null,
        priceHidden: true,
        detail: { amount: null, payableAmount: null, priceHidden: true },
      });
      expect(JSON.stringify(formatSubscriptionOrdersJson(result))).not.toContain('-4.25');
    });
  });

  it.each([
    {
      listIds: ['mock-pack-one'],
      detailIds: ['mock-pack-one', 'mock-pack-two'],
      quantity: 2,
      expected: 'extrabundle ×2',
    },
    {
      listIds: ['mock-pack-one'],
      detailIds: ['mock-pack-one', 'mock-pack-two'],
      quantity: null,
      expected: 'Token Plan Team Edition - Add-On Pack ×2',
    },
    {
      listIds: ['mock-pack-one', 'mock-pack-two', 'mock-pack-three'],
      detailIds: null,
      quantity: null,
      expected: 'Token Plan Team Edition - Add-On Pack ×3',
    },
    { listIds: ['mock-pack-one'], detailIds: [], quantity: 0, expected: 'extrabundle ×0' },
  ])(
    'uses verified add-on details without losing a list fallback: $expected',
    async ({ listIds, detailIds, quantity, expected }) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'QueryOrderList')
          return list([
            order({
              CommodityCode: 'sfm_tokenplanteamsaddon_dp_intl',
              CommodityName: 'Token Plan Team Edition - Add-On Pack',
              InstanceIds: listIds,
            }),
          ]);
        return {
          Data: {
            OrderId: 'mock-order-001',
            ...(quantity !== null
              ? {
                  FeaturesMap: {
                    TOKEN_PLAN_SUBSCRIPTION_SPEC: {
                      subscription_spec: [
                        {
                          plan_type: { value: 'extrabundle', name: 'extrabundle' },
                          seat_num: { value: String(quantity) },
                        },
                      ],
                    },
                  },
                }
              : {}),
            ...(detailIds !== null
              ? {
                  OrderLines: detailIds.map((InstanceId) => ({
                    InstanceId,
                    ...(quantity !== null ? { plan_type: 'extrabundle' } : {}),
                  })),
                }
              : {}),
          },
        };
      });
      const result = await querySubscriptionOrders(api, {
        ...defaultOptions,
        orderId: 'mock-order-001',
        detail: true,
      });
      expect(result.orders[0]?.planOrSeatName).toBe(expected);
      expect(formatSubscriptionOrdersJson(result)).toHaveProperty(
        'orders.0.planOrSeatName',
        expected,
      );
      if (detailIds?.length) expect(result.orders[0]?.detail?.instanceIds).toEqual(detailIds);
      if (quantity !== null)
        expect(result.orders[0]?.detail?.seatEntries?.[0]?.quantity).toBe(quantity);
    },
  );

  it.each(
    ['array', 'mapping'].flatMap((shape) =>
      ['detail', 'original', 'inferred'].flatMap((source) =>
        ['complete', 'duplicate', 'partial'].map((association) => ({ shape, source, association })),
      ),
    ),
  )(
    'verifies multi-type refund counts without losing IDs: $shape/$source/$association',
    async ({ shape, source, association }) => {
      const spec = {
        subscription_spec: [
          { plan_type: { value: 'standard', name: 'Standard' }, seat_num: '7' },
          { plan_type: { value: 'pro', name: 'Pro' }, seat_num: '4' },
        ],
      };
      const lines = [
        {
          InstanceId: 'typed-standard',
          InstanceIds: ['typed-standard'],
          InstanceComponents: [{ code: 'plan_type', value: 'standard', name: 'Standard' }],
        },
        {
          ProductPurchases: [
            {
              InstanceId: 'typed-pro',
              InstanceComponents: [{ code: 'plan_type', value: 'pro', name: 'Pro' }],
            },
          ],
        },
        ...(association === 'complete'
          ? []
          : [
              {
                InstanceId: association === 'duplicate' ? 'typed-standard' : 'untyped-seat',
              },
            ]),
      ];
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'QueryOrderList')
          return list([
            order({
              OrderType: 'REFUND',
              Uid: 'mock-refund-uid',
              CommodityCode: 'sfm_tokenplanteams_dp_intl',
              FeaturesMap: source === 'original' ? { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec } : {},
            }),
          ]);
        return {
          OrderId: 'mock-order-001',
          TradeAmount: '-4.25',
          SettTaxAmount: '-0.25',
          SettCurrency: 'USD',
          FeaturesMap: source === 'detail' ? { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec } : {},
          OrderLines:
            shape === 'array'
              ? lines
              : Object.fromEntries(lines.map((line, index) => [String(index), line])),
        };
      });
      const result = await querySubscriptionOrders(api, {
        ...defaultOptions,
        orderId: 'mock-order-001',
        detail: true,
      });
      const partial = association === 'partial';
      const entries = [
        {
          seatType: 'standard',
          seatName: 'Standard',
          quantity: partial ? null : 1,
          instanceIds: ['typed-standard'],
        },
        {
          seatType: 'pro',
          seatName: 'Pro',
          quantity: partial ? null : 1,
          instanceIds: ['typed-pro'],
        },
      ];
      const allIds = partial
        ? ['typed-standard', 'typed-pro', 'untyped-seat']
        : ['typed-standard', 'typed-pro'];
      expect(result.orders[0].detail?.seatEntries).toEqual(entries);
      expect(result.orders[0].detail?.instanceIds).toEqual(allIds);
      expect(result.orders[0]).toMatchObject({
        payableAmount: '-4.25',
        pretaxPayableAmount: '-4.00',
        taxAmount: '-0.25',
        paymentCurrency: 'USD',
      });
      expect(result.orders[0].detail).toMatchObject({
        amount: '-4.25',
        payableAmount: '-4.25',
        pretaxPayableAmount: '-4.00',
        taxAmount: '-0.25',
        paymentCurrency: 'USD',
      });
      const json = formatSubscriptionOrdersJson(result);
      expect(json).toHaveProperty('orders.0.seatEntries', entries);
      expect(json).toHaveProperty('orders.0.instanceIds', allIds);
      const view = buildSubscriptionOrdersViewModel(result).items[0];
      expect(view.planOrSeatNameDisplay).toBe(partial ? 'Standard, Pro' : 'Standard ×1, Pro ×1');
      expect(view.detailFields).toContainEqual({
        label: 'Seat 1',
        value: partial ? 'Standard' : 'Standard ×1',
      });
      expect(view.detailFields).toContainEqual({
        label: 'Seat 2',
        value: partial ? 'Pro' : 'Pro ×1',
      });
      if (partial) {
        expect(view.detailFields).toContainEqual({ label: 'Instance ID', value: 'untyped-seat' });
        expect(result.diagnostics).toContainEqual(
          expect.objectContaining({
            api: 'QueryRefundOrderDetail',
            errorCode: 'INCOMPLETE_FIELDS',
          }),
        );
      } else {
        expect(
          result.diagnostics?.filter((entry) => entry.api === 'QueryRefundOrderDetail') ?? [],
        ).toEqual([]);
      }
    },
  );

  it.each(
    ['array', 'mapping'].flatMap((shape) =>
      ['single', 'multiple', 'mismatch'].map((association) => ({ shape, association })),
    ),
  )(
    'keeps untyped refund fallback bounded: $shape/$association',
    async ({ shape, association }) => {
      const multiple = association === 'multiple';
      const lines = [
        { InstanceId: 'seat-a', ...(association === 'mismatch' ? { plan_type: 'pro' } : {}) },
        { InstanceId: 'seat-a', ...(association === 'mismatch' ? { plan_type: 'pro' } : {}) },
        { InstanceId: 'seat-b', ...(association === 'mismatch' ? { plan_type: 'pro' } : {}) },
      ];
      const spec = {
        subscription_spec: [
          { plan_type: { value: 'standard', name: 'Standard' }, seat_num: '7' },
          ...(multiple ? [{ plan_type: { value: 'pro', name: 'Pro' }, seat_num: '4' }] : []),
        ],
      };
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity
          : action === 'QueryOrderList'
            ? list([
                order({
                  OrderType: 'REFUND',
                  Uid: 'mock-refund-uid',
                  CommodityCode: 'sfm_tokenplanteams_dp_intl',
                }),
              ])
            : {
                OrderId: 'mock-order-001',
                TradeAmount: '-4.25',
                SettTaxAmount: '-0.25',
                SettCurrency: 'USD',
                FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
                OrderLines:
                  shape === 'array'
                    ? lines
                    : Object.fromEntries(lines.map((line, index) => [String(index), line])),
              },
      );
      const result = await querySubscriptionOrders(api, {
        ...defaultOptions,
        orderId: 'mock-order-001',
        detail: true,
      });
      const entries =
        association === 'single'
          ? [
              {
                seatType: 'standard',
                seatName: 'Standard',
                quantity: 2,
                instanceIds: ['seat-a', 'seat-b'],
              },
            ]
          : [
              { seatType: 'standard', seatName: 'Standard', quantity: null, instanceIds: null },
              ...(multiple
                ? [{ seatType: 'pro', seatName: 'Pro', quantity: null, instanceIds: null }]
                : []),
            ];
      expect(result.orders[0].detail?.seatEntries).toEqual(entries);
      expect(result.orders[0].detail?.instanceIds).toEqual(['seat-a', 'seat-b']);
      expect(formatSubscriptionOrdersJson(result)).toHaveProperty('orders.0.seatEntries', entries);
      expect(buildSubscriptionOrdersViewModel(result).items[0].planOrSeatNameDisplay).toBe(
        association === 'single' ? 'Standard ×2' : multiple ? 'Standard, Pro' : 'Standard',
      );
      if (association === 'single') expect(result.diagnostics ?? []).toEqual([]);
      else
        expect(result.diagnostics).toContainEqual(
          expect.objectContaining({
            api: 'QueryRefundOrderDetail',
            errorCode: 'INCOMPLETE_FIELDS',
          }),
        );
    },
  );

  it.each(['detail', 'original', 'properties'])(
    'counts repeated refund seat specifications once using %s specifications',
    async (source) => {
      const { api, callFlatApi } = makeApi();
      const repeatedSpec = {
        subscription_spec: [
          { plan_type: { value: 'pro', name: 'Pro' }, seat_num: { value: '1' } },
          { plan_type: { value: 'PRO', name: 'Pro' }, seat_num: { value: '1' } },
        ],
      };
      const propertiesSpec = [
        [
          { code: 'plan_type', value: 'pro', name: 'Pro' },
          { code: 'seat_num', value: '1' },
        ],
        [
          { code: 'plan_type', value: 'PRO', name: 'Pro' },
          { code: 'seat_num', value: '1' },
        ],
      ];
      const spec = JSON.stringify(source === 'properties' ? propertiesSpec : repeatedSpec);
      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity;
        if (action === 'QueryOrderList')
          return list([
            order({
              OrderType: 'REFUND',
              Uid: '2688801000002',
              CommodityCode: 'sfm_tokenplanteams_dp_intl',
              FeaturesMap: source === 'original' ? { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec } : {},
            }),
          ]);
        return {
          OrderId: 'mock-order-001',
          TradeAmount: '-4.25',
          SettTaxAmount: '-0.25',
          SettCurrency: 'USD',
          FeaturesMap: source === 'original' ? {} : { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
          OrderLines: [
            {
              ProductPurchases: [
                {
                  InstanceId: 'mock-seat-a',
                  InstanceComponents: [{ code: 'plan_type', value: 'pro', name: 'Pro' }],
                },
              ],
            },
            {
              ProductPurchases: [
                {
                  InstanceId: 'mock-seat-b',
                  InstanceComponents: [{ code: 'plan_type', value: 'PRO', name: 'Pro' }],
                },
                {
                  InstanceId: 'mock-seat-a',
                  InstanceComponents: [{ code: 'plan_type', value: 'pro', name: 'Pro' }],
                },
              ],
            },
          ],
        };
      });
      const result = await querySubscriptionOrders(api, {
        ...defaultOptions,
        orderId: 'mock-order-001',
        detail: true,
      });
      const expectedSeats = [
        {
          seatType: 'pro',
          seatName: 'Pro',
          quantity: 2,
          instanceIds: ['mock-seat-a', 'mock-seat-b'],
        },
      ];
      expect(result.orders[0]?.planOrSeatName).toBe('Pro ×2');
      expect(result.orders[0]?.detail?.seatEntries).toEqual(expectedSeats);
      expect(result.orders[0]?.detail).toMatchObject({
        payableAmount: '-4.25',
        pretaxPayableAmount: '-4.00',
        taxAmount: '-0.25',
      });
      const json = formatSubscriptionOrdersJson(result);
      expect(json).toHaveProperty('orders.0.seatEntries', expectedSeats);
      expect(buildSubscriptionOrdersViewModel(result).items[0]?.productDisplay).toContain('Pro ×2');
    },
  );

  it.each([
    {
      label: 'untyped unique seat group',
      purchases: [{ InstanceId: 'mock-seat-a' }, { InstanceId: 'mock-seat-b' }],
      incomplete: false,
      quantity: 2,
      instanceIds: ['mock-seat-a', 'mock-seat-b'],
    },
    {
      label: 'mismatched seat group',
      purchases: [
        {
          InstanceId: 'mock-seat-a',
          InstanceComponents: [{ code: 'plan_type', value: 'standard' }],
        },
      ],
      incomplete: false,
      quantity: null,
      instanceIds: null,
    },
    {
      label: 'absent instance identities',
      purchases: [{ InstanceComponents: [{ code: 'plan_type', value: 'pro' }] }],
      incomplete: false,
      quantity: null,
      instanceIds: null,
    },
    {
      label: 'incomplete untyped specification',
      purchases: [{ InstanceId: 'mock-seat-a' }],
      incomplete: true,
      quantity: null,
      instanceIds: null,
    },
  ])(
    'retains verified or unknown refund quantities for $label',
    async ({ purchases, incomplete, quantity, instanceIds }) => {
      const { api, callFlatApi } = makeApi();
      const spec = JSON.stringify({
        subscription_spec: [
          {
            plan_type: { value: 'pro', name: 'Pro' },
            seat_num: { value: incomplete ? 'unknown' : '1' },
          },
          { plan_type: { value: 'pro', name: 'Pro' }, seat_num: { value: '1' } },
        ],
      });
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity
          : action === 'QueryOrderList'
            ? list([
                order({
                  OrderType: 'REFUND',
                  Uid: '2688801000002',
                  CommodityCode: 'sfm_tokenplanteams_dp_intl',
                }),
              ])
            : {
                OrderId: 'mock-order-001',
                FeaturesMap: { TOKEN_PLAN_SUBSCRIPTION_SPEC: spec },
                OrderLines: [{ ProductPurchases: purchases }],
              },
      );
      const result = await querySubscriptionOrders(api, {
        ...defaultOptions,
        orderId: 'mock-order-001',
        detail: true,
      });
      expect(result.orders[0]?.detail?.seatEntries).toEqual([
        { seatType: 'pro', seatName: 'Pro', quantity, instanceIds },
      ]);
      expect(result.orders[0]?.planOrSeatName).toBe(quantity === null ? 'Pro' : 'Pro ×2');
      if (quantity === null)
        expect(result.diagnostics).toContainEqual(
          expect.objectContaining({ errorCode: 'INCOMPLETE_FIELDS' }),
        );
    },
  );

  it('retains separate quantities for repeated non-refund seat specifications', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'QueryOrderList'
          ? list([order({ CommodityCode: 'sfm_tokenplanteams_dp_intl' })])
          : {
              Data: {
                OrderId: 'mock-order-001',
                FeaturesMap: {
                  TOKEN_PLAN_SUBSCRIPTION_SPEC: JSON.stringify({
                    subscription_spec: [
                      { plan_type: { value: 'pro', name: 'Pro' }, seat_num: { value: '1' } },
                      { plan_type: { value: 'pro', name: 'Pro' }, seat_num: { value: '2' } },
                    ],
                  }),
                },
              },
            },
    );
    const result = await querySubscriptionOrders(api, {
      ...defaultOptions,
      orderId: 'mock-order-001',
      detail: true,
    });
    expect(result.orders[0]?.detail?.seatEntries).toEqual([
      { seatType: 'pro', seatName: 'Pro', quantity: 1, instanceIds: null },
      { seatType: 'pro', seatName: 'Pro', quantity: 2, instanceIds: null },
    ]);
  });

  it.each([
    { label: 'direct hidden flag', metadata: { NeedHidePriceAndButton: true } },
    { label: 'string hidden flag', metadata: { NeedHidePriceAndButton: 'true' } },
    { label: 'numeric hidden flag', metadata: { NeedHidePriceAndButton: 1 } },
    { label: 'truthy non-boolean flag', metadata: { NeedHidePriceAndButton: 'false' } },
    {
      label: 'nested JSON order lines',
      metadata: {
        OrderLines: JSON.stringify({
          OrderLines: [{ ProductPurchases: [{ NeedHidePriceAndButton: true }] }],
        }),
      },
    },
  ])('masks every monetary field and nested detail from $label', async ({ metadata }) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'QueryOrderList') return list([order(metadata)]);
      return {
        Data: {
          ...order(),
          ...metadata,
          Items: [{ Name: 'Mock item', Quantity: 1, Amount: '739.91' }],
          CardNumber: 'mock-card-material',
        },
      };
    });
    const result = await querySubscriptionOrders(api, {
      ...defaultOptions,
      orderId: 'mock-order-001',
      detail: true,
    });
    expect(result.orders[0]).toMatchObject({
      priceHidden: true,
      amount: null,
      payableAmount: null,
      pretaxPayableAmount: null,
      taxAmount: null,
      listPrice: null,
      discountAmount: null,
      couponAmount: null,
    });
    expect(result.orders[0]?.detail).toMatchObject({
      priceHidden: true,
      amount: null,
      payableAmount: null,
      pretaxPayableAmount: null,
      taxAmount: null,
      listPrice: null,
      discountAmount: null,
      couponAmount: null,
    });
    expect(JSON.stringify(result)).not.toContain('739.91');
    expect(JSON.stringify(result)).not.toContain('mock-card-material');
    expect(JSON.stringify(result)).not.toContain('rawDetail');
    expect(result.diagnostics ?? []).not.toContainEqual(
      expect.objectContaining({ errorCode: 'PRICE_HIDDEN' }),
    );
  });

  it('keeps visible prices when the hiding flag is boolean false', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'QueryOrderList') return list([order({ NeedHidePriceAndButton: false })]);
      return { Data: { OrderId: 'mock-order-001' } };
    });
    const result = await querySubscriptionOrders(api, defaultOptions);
    expect(result.orders[0]).toMatchObject({
      priceHidden: false,
      amount: '99.00',
      payableAmount: '108.30',
    });
  });

  it('extracts term and every stable seat instance from all product lines', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'QueryOrderList')
        return list([
          order({ CommodityCode: 'sfm_tokenplanteams_dp_intl', CommodityName: 'Team Token Plan' }),
        ]);
      return {
        Data: {
          OrderId: 'mock-order-001',
          FeaturesMap: { TOKEN_PLAN_PRICE_CYCLE: { value: 'QUARTER' } },
          OrderLines: [
            {
              ProductPurchases: [
                {
                  InstanceId: 'mock-seat-a',
                  InstanceComponents: [{ code: 'plan_type', value: 'pro', name: 'Pro' }],
                },
              ],
            },
            {
              ProductPurchases: [
                {
                  InstanceId: 'mock-seat-b',
                  InstanceComponents: [{ code: 'plan_type', value: 'standard', name: 'Standard' }],
                },
              ],
            },
          ],
        },
      };
    });
    const result = await querySubscriptionOrders(api, {
      ...defaultOptions,
      orderId: 'mock-order-001',
      detail: true,
    });
    expect(result.orders[0]?.billingTerm).toBe('quarterly');
    expect(result.orders[0]?.detail?.instanceIds).toEqual(['mock-seat-a', 'mock-seat-b']);
    expect(result.orders[0]?.detail?.seatEntries).toEqual([
      { seatType: 'pro', seatName: 'Pro', quantity: 1, instanceIds: ['mock-seat-a'] },
      { seatType: 'standard', seatName: 'Standard', quantity: 1, instanceIds: ['mock-seat-b'] },
    ]);
  });

  it('does not derive a subscription term from dates or price when authoritative term data is missing', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'QueryOrderList'
          ? list([order()])
          : { Data: { OrderId: 'mock-order-001', BeginTime: '2026-10-01', EndTime: '2026-11-01' } },
    );
    expect((await querySubscriptionOrders(api, defaultOptions)).orders[0]?.billingTerm).toBeNull();
  });

  it('isolates detail failures to the row while retaining the valid base list', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity;
      if (action === 'QueryOrderList') return list([order()]);
      throw new Error('Mock detail unavailable');
    });
    const result = await querySubscriptionOrders(api, defaultOptions);
    expect(result.orders[0]).toMatchObject({
      orderId: 'mock-order-001',
      amount: '99.00',
      payableAmount: '108.30',
      billingTerm: null,
    });
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('resolves identity and details independently for each page query', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity
        : action === 'QueryOrderList'
          ? list([order()])
          : {
              Data: { OrderId: 'mock-order-001', FeaturesMap: { TOKEN_PLAN_PRICE_CYCLE: 'YEAR' } },
            },
    );
    await querySubscriptionOrders(api, defaultOptions);
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'QueryAccountBaseInfoApi'),
    ).toHaveLength(1);
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'QueryOrderDetail'),
    ).toHaveLength(1);
    await querySubscriptionOrders(api, defaultOptions);
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'QueryAccountBaseInfoApi'),
    ).toHaveLength(2);
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'QueryOrderDetail'),
    ).toHaveLength(2);
  });

  it('cancels without dispatching any dependency when the caller already stopped', async () => {
    const { api, callFlatApi } = makeApi();
    const controller = new AbortController();
    controller.abort();
    await expect(
      querySubscriptionOrders(api, { ...defaultOptions, signal: controller.signal }),
    ).rejects.toMatchObject({ exitCode: 130 });
    expect(callFlatApi).not.toHaveBeenCalled();
  });

  it('fails before the base list and detail when no trusted account identity is available', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValue({ Data: {} });
    await expect(querySubscriptionOrders(api, defaultOptions)).rejects.toMatchObject({
      exitCode: 2,
    });
    expect(callFlatApi).toHaveBeenCalledTimes(1);
    expect(callFlatApi.mock.calls[0]![0].action).toBe('QueryAccountBaseInfoApi');
  });
});
