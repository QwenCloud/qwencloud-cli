import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiClient } from '../../src/api/api-client.js';
import type { BaseClient, RequestOptions } from '../../src/api/base-client.js';
import {
  getBillingOverview,
  getBillingTotalDue,
  currentBillingMonth,
  validateBillingOverviewOptions,
} from '../../src/services/billing-account.js';
import { BillingQueryContext, loadBillingNbid } from '../../src/services/billing-query.js';
import { CliError } from '../../src/utils/errors.js';
import { getBillingFilterOptions } from '../../src/services/billing-filter-options.js';

interface QueryRequest {
  product: string;
  action: string;
  params?: Record<string, unknown>;
  signal?: AbortSignal;
}

function makeApi() {
  const callFlatApi = vi.fn<(request: QueryRequest) => Promise<unknown>>();
  return { api: { callFlatApi } as unknown as ApiClient, callFlatApi };
}

function cycle(
  month: string,
  currency: string,
  amount: unknown,
  pretax: unknown = amount,
  tax: unknown = '0.00',
) {
  return {
    BillingCycle: month,
    Currency: currency,
    TotalPricePostTaxFee: amount,
    TotalPriceSettleFee: pretax,
    TotalPriceTaxFee: tax,
  };
}

function identity() {
  return { Data: { NbId: '2688801000001' } };
}

const months = { from: '2026-10', to: '2026-11', chargeType: 'all' as const };

const failedEmptyOverviewResponses = [
  { failed: true, Data: [] },
  { Success: false, Data: [] },
  { success: false, Data: [] },
  { Code: 'ServiceUnavailable', Data: [] },
  { code: 'ServiceUnavailable', Data: [] },
  { failed: true, Code: 'OPENAPI_NO_DATA', Data: [] },
  { Success: false, Code: 'OPENAPI_NO_DATA', Data: [] },
  { success: false, code: 'OPENAPI_NO_DATA', Data: [] },
  { failed: true, Code: '200', Data: [] },
  { Success: false, Code: '200', Data: [] },
  { success: false, code: '200', Data: [] },
];

function makeOverviewTransport(response: unknown, failedScope: 'postpaid' | 'prepaid' | 'all') {
  const requests: RequestOptions[] = [];
  const baseClient: BaseClient = {
    request: async <T>(request: RequestOptions): Promise<T> => {
      requests.push(request);
      const body = JSON.parse(request.body ?? '{}') as {
        action: string;
        params: Record<string, unknown>;
      };
      let data: unknown;
      if (body.action === 'QueryAccountBaseInfoApi') data = identity();
      else if (failedScope === 'all' || body.params.ChargeType === failedScope) {
        if (response instanceof Error) throw response;
        data = response;
      } else data = { Data: [cycle('202611', 'USD', '10.00', '9.00', '1.00')] };
      return { code: '200', data } as T;
    },
  };
  return { api: createApiClient({ baseClient }), requests };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-05T08:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Trusted billing identity', () => {
  it.each([
    { Success: false, Code: 'Throttling' },
    { Code: 'ServiceUnavailable' },
    { Code: 401 },
    { Code: '401' },
  ])('keeps identity service failures distinct from authentication %j', async (response) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValue(response);
    const ctx = new BillingQueryContext();
    try {
      await expect(loadBillingNbid(api, ctx)).rejects.toMatchObject({
        code: 'PROTOCOL_ERROR',
        exitCode: 1,
      });
    } finally {
      ctx.close();
    }
  });
  it.each([
    { Data: { NbId: '2688801000001' } },
    { NbId: '2688801000001' },
    { Data: { NbId: 2688801000001 } },
  ])('accepts the documented account identity shape %j', async (response) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValue(response);
    const context = new BillingQueryContext();
    await expect(loadBillingNbid(api, context)).resolves.toBe('2688801000001');
    expect(callFlatApi).toHaveBeenCalledWith({
      product: 'AccountCenter',
      action: 'QueryAccountBaseInfoApi',
      params: {},
      signal: context.signal,
    });
    context.close();
  });

  it.each([
    {},
    { Data: {} },
    { Data: { NbId: '' } },
    { Data: { NbId: false } },
    { Data: { NbId: {} } },
  ])('rejects absent or malformed account identity %j', async (response) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValue(response);
    const context = new BillingQueryContext();
    await expect(loadBillingNbid(api, context)).rejects.toMatchObject({ exitCode: 2 });
    expect(callFlatApi).toHaveBeenCalledTimes(1);
    context.close();
  });

  it('rejects conflicting valid identity fields as a protocol error', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValue({
      Data: { NbId: '2688801000001' },
      NbId: '2688801000002',
    });
    const context = new BillingQueryContext();
    await expect(loadBillingNbid(api, context)).rejects.toMatchObject({
      code: 'PROTOCOL_ERROR',
      exitCode: 1,
    });
    expect(callFlatApi).toHaveBeenCalledTimes(1);
    context.close();
  });

  it('does not dispatch a bill query after an identity failure', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockResolvedValue({ Data: {} });
    await expect(getBillingOverview(api, months)).rejects.toMatchObject({ exitCode: 2 });
    expect(callFlatApi).toHaveBeenCalledTimes(1);
    expect(callFlatApi.mock.calls[0]![0].action).toBe('QueryAccountBaseInfoApi');
  });
});

describe('Billing response failure boundaries', () => {
  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      failedEmptyOverviewResponses.map((response) => ({ chargeType, response })),
    ),
  )(
    'keeps $chargeType unknown for an empty failure after real unwrapping %#',
    async ({ chargeType, response }) => {
      const scope = chargeType === 'payg' ? 'postpaid' : 'prepaid';
      const { api, requests } = makeOverviewTransport(response, scope);
      const result = await getBillingOverview(api, months);
      expect(result.cycles).toHaveLength(1);
      expect(result.cycles[0]).toMatchObject({
        billingMonth: '2026-11',
        currency: 'USD',
        paygAmount: chargeType === 'payg' ? null : '10.00',
        subscriptionAmount: chargeType === 'subscription' ? null : '10.00',
        totalAmount: '10.00',
        pretaxPayableAmount: '9.00',
        taxAmount: '1.00',
      });
      expect(result.cycles[0]).not.toHaveProperty('emptyChargeTypes');
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            api: `ListSettleBillTotalSummary/${scope}`,
            errorCode: 'PROTOCOL_ERROR',
          }),
        ]),
      );
      expect(requests).toHaveLength(4);
    },
  );

  it.each(
    (['all', 'payg', 'subscription'] as const).flatMap((chargeType) =>
      [
        { failed: true, Data: [] },
        { Code: 'ServiceUnavailable', Data: [] },
        { failed: true, code: 'OPENAPI_NO_DATA', Data: [] },
      ].map((response) => ({ chargeType, response })),
    ),
  )('fails when all selected $chargeType queries fail %#', async ({ chargeType, response }) => {
    const { api, requests } = makeOverviewTransport(response, 'all');
    await expect(getBillingOverview(api, { ...months, chargeType })).rejects.toMatchObject({
      exitCode: 1,
    });
    expect(requests).toHaveLength(chargeType === 'all' ? 4 : 2);
  });

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      [{ failed: true }, { Success: false }, { success: false }].map((status) => ({
        chargeType,
        status,
      })),
    ),
  )(
    'does not swallow explicit no-data failures for $chargeType %#',
    async ({ chargeType, status }) => {
      const error = Object.assign(
        new CliError({
          code: 'OPENAPI_NO_DATA',
          message: 'The summary query failed.',
          exitCode: 1,
        }),
        status,
      );
      const scope = chargeType === 'payg' ? 'postpaid' : 'prepaid';
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action, params }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity();
        if (params?.ChargeType === scope) throw error;
        return { Data: [cycle('202611', 'USD', '10.00', '9.00', '1.00')] };
      });
      const result = await getBillingOverview(api, months);
      expect(
        result.cycles[0][chargeType === 'payg' ? 'paygAmount' : 'subscriptionAmount'],
      ).toBeNull();
      expect(result.cycles[0]).toMatchObject({
        totalAmount: '10.00',
        pretaxPayableAmount: '9.00',
        taxAmount: '1.00',
      });
      expect(result.cycles[0]).not.toHaveProperty('emptyChargeTypes');
      expect(
        result.diagnostics?.some((diagnostic) => diagnostic.errorCode !== 'INCOMPLETE_AMOUNT'),
      ).toBe(true);
      await expect(getBillingOverview(api, { ...months, chargeType })).rejects.toMatchObject({
        exitCode: 1,
      });
    },
  );

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['array', 'response', 'error'].map((empty) => ({ chargeType, empty })),
    ),
  )(
    'accepts a genuine empty $chargeType response after real unwrapping: $empty',
    async ({ chargeType, empty }) => {
      const response =
        empty === 'error'
          ? new CliError({ code: 'OPENAPI_NO_DATA', message: 'No summary data.', exitCode: 1 })
          : empty === 'response'
            ? { Code: 'OPENAPI_NO_DATA' }
            : { Data: [] };
      const { api, requests } = makeOverviewTransport(
        response,
        chargeType === 'payg' ? 'postpaid' : 'prepaid',
      );
      const result = await getBillingOverview(api, months);
      expect(
        result.cycles[0][chargeType === 'payg' ? 'paygAmount' : 'subscriptionAmount'],
      ).toBeNull();
      expect(result.cycles[0]).toHaveProperty('emptyChargeTypes', [chargeType]);
      expect(result.cycles[0]).toMatchObject({
        totalAmount: '10.00',
        pretaxPayableAmount: '9.00',
        taxAmount: '1.00',
      });
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ errorCode: 'INCOMPLETE_AMOUNT' }),
      ]);
      expect(requests).toHaveLength(4);
    },
  );

  it.each([
    { Success: false, Code: 'OPENAPI_NO_DATA' },
    { success: false, code: 'OPENAPI_NO_DATA' },
  ])('does not turn explicit summary failure into empty success: %j', async (response) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity() : response,
    );
    await expect(getBillingOverview(api, months)).rejects.toMatchObject({
      code: 'BILLING_QUERY_FAILED',
      exitCode: 1,
    });
    expect(callFlatApi).toHaveBeenCalledTimes(4);
  });

  it.each([
    { response: { Success: false, Code: 'BailianGateway.Login.NotLogined' }, exitCode: 2 },
    { response: { success: false, code: 'BailianGateway.Login.NotLogined' }, exitCode: 2 },
    { response: { Code: 401 }, exitCode: 1 },
    { response: { Code: '401' }, exitCode: 1 },
  ])(
    'classifies explicit login failures and ordinary business codes: %j',
    async ({ response, exitCode }) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi' ? identity() : response,
      );
      await expect(getBillingOverview(api, months)).rejects.toMatchObject({ exitCode });
      await expect(getBillingTotalDue(api)).rejects.toMatchObject({ exitCode });
      await expect(getBillingFilterOptions(api, 'LINE_ITEM_CATEGORY')).rejects.toMatchObject({
        exitCode,
      });
    },
  );

  it('reports absent split rows while retaining the authoritative total and unknown splits', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity()
        : { Data: params?.ChargeType === '' ? [cycle('202611', 'USD', '10.00')] : [] },
    );
    const result = await getBillingOverview(api, months);
    expect(result.cycles[0]).toMatchObject({
      totalAmount: '10.00',
      paygAmount: null,
      subscriptionAmount: null,
    });
    expect(result.diagnostics).toEqual([
      {
        api: 'ListSettleBillTotalSummary',
        errorCode: 'INCOMPLETE_AMOUNT',
        errorMessage: 'The paygAmount summary row for 2026-11 USD is missing.',
      },
      {
        api: 'ListSettleBillTotalSummary',
        errorCode: 'INCOMPLETE_AMOUNT',
        errorMessage: 'The subscriptionAmount summary row for 2026-11 USD is missing.',
      },
    ]);
  });
});

describe('Monthly billed consumption', () => {
  it.each([
    { chargeType: 'payg' as const, backendChargeType: 'postpaid', amountField: 'paygAmount' },
    {
      chargeType: 'subscription' as const,
      backendChargeType: 'prepaid',
      amountField: 'subscriptionAmount',
    },
  ])(
    'queries only the selected $chargeType scope and retains its explicit zero',
    async ({ chargeType, backendChargeType, amountField }) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) =>
        action === 'QueryAccountBaseInfoApi'
          ? identity()
          : { Data: [cycle('202611', 'USD', '0.00', '0.00', '0.00')] },
      );
      const result = await getBillingOverview(api, { ...months, chargeType });
      expect(result.cycles).toHaveLength(1);
      expect(result.cycles[0]).toMatchObject({
        billingMonth: '2026-11',
        currency: 'USD',
        [amountField]: '0.00',
      });
      expect(callFlatApi).toHaveBeenCalledTimes(2);
      expect(callFlatApi.mock.calls[1]![0].params?.ChargeType).toBe(backendChargeType);
    },
  );

  it.each(['response', 'throw'] as const)(
    'retains public null and missing-row diagnostics for a documented empty split: %s',
    async (source) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action, params }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity();
        if (params?.ChargeType === 'prepaid') {
          if (source === 'throw') {
            throw new CliError({ code: 'OPENAPI_NO_DATA', message: 'No bill data', exitCode: 1 });
          }
          return { Success: true, Code: 'OPENAPI_NO_DATA' };
        }
        return { Data: [cycle('202611', 'USD', '10.00', '9.00', '1.00')] };
      });
      const result = await getBillingOverview(api, months);
      expect(result.cycles).toHaveLength(1);
      expect(result.cycles[0]).toMatchObject({
        billingMonth: '2026-11',
        currency: 'USD',
        paygAmount: '10.00',
        subscriptionAmount: null,
        totalAmount: '10.00',
        pretaxPayableAmount: '9.00',
        taxAmount: '1.00',
      });
      expect(result.diagnostics).toEqual([
        {
          api: 'ListSettleBillTotalSummary',
          errorCode: 'INCOMPLETE_AMOUNT',
          errorMessage: 'The subscriptionAmount summary row for 2026-11 USD is missing.',
        },
      ]);
    },
  );

  it.each([
    { Success: false, Code: 'OPENAPI_NO_DATA' },
    { success: false, code: 'OPENAPI_NO_DATA' },
  ])('retains a failed split as unknown alongside successful rows: %j', async (response) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      if (params?.ChargeType === 'prepaid') return response;
      return { Data: [cycle('202611', 'USD', '10.00', '9.00', '1.00')] };
    });
    const result = await getBillingOverview(api, months);
    expect(result.cycles[0]).toMatchObject({ subscriptionAmount: null, totalAmount: '10.00' });
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          api: 'ListSettleBillTotalSummary/prepaid',
          errorCode: 'PROTOCOL_ERROR',
        }),
      ]),
    );
  });

  it.each([
    {
      options: { ...months, chargeType: 'bad' },
      message: '--charge-type must be all, payg or subscription.',
    },
    { options: { ...months, from: '2026-13' }, message: 'Months must be valid YYYY-MM values.' },
    {
      options: { ...months, from: '2025-03' },
      message: 'Monthly queries support April 2025 through the current month (UTC).',
    },
    {
      options: { ...months, from: '2026-11', to: '2026-10' },
      message: '--from must not be later than --to.',
    },
  ])('identifies the argument error before querying: $message', async ({ options, message }) => {
    const { api, callFlatApi } = makeApi();
    await expect(getBillingOverview(api, options as typeof months)).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      exitCode: 4,
      message,
    });
    expect(callFlatApi).not.toHaveBeenCalled();
  });
  it('builds the UTC month independently of localized formatting', () => {
    expect(currentBillingMonth(new Date('2026-10-31T23:59:00Z'))).toBe('2026-10');
    expect(currentBillingMonth(new Date('2026-11-01T00:00:00Z'))).toBe('2026-11');
    const parts = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockReturnValue([
      { type: 'month', value: '11' },
      { type: 'literal', value: '/' },
      { type: 'year', value: '2026' },
    ]);
    try {
      expect(currentBillingMonth()).toBe('2026-11');
    } finally {
      parts.mockRestore();
    }
  });
  it('joins every month and currency by identity rather than array position', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      if (params?.ChargeType === '')
        return {
          Data: [
            cycle('202610', 'EUR', '2.10', '2.00', '0.10'),
            cycle('202610', 'USD', '108.30', '100.20', '8.10'),
            cycle('202611', 'USD', '0.30', '0.30', '0.00'),
          ],
        };
      if (params?.ChargeType === 'postpaid')
        return {
          Data: [
            cycle('202611', 'USD', '0.10'),
            cycle('202610', 'USD', '28.20'),
            cycle('202610', 'EUR', '1.10'),
          ],
        };
      return {
        Data: [
          cycle('202610', 'USD', '80.10'),
          cycle('202610', 'EUR', '1.00'),
          cycle('202611', 'USD', '0.20'),
        ],
      };
    });
    const result = await getBillingOverview(api, months);
    expect(result.cycles).toEqual([
      {
        billingMonth: '2026-11',
        currency: 'USD',
        paygAmount: '0.10',
        subscriptionAmount: '0.20',
        totalAmount: '0.30',
        pretaxPayableAmount: '0.30',
        taxAmount: '0.00',
      },
      {
        billingMonth: '2026-10',
        currency: 'EUR',
        paygAmount: '1.10',
        subscriptionAmount: '1.00',
        totalAmount: '2.10',
        pretaxPayableAmount: '2.00',
        taxAmount: '0.10',
      },
      {
        billingMonth: '2026-10',
        currency: 'USD',
        paygAmount: '28.20',
        subscriptionAmount: '80.10',
        totalAmount: '108.30',
        pretaxPayableAmount: '100.20',
        taxAmount: '8.10',
      },
    ]);
    expect(result.period).toEqual({ from: '2026-10', to: '2026-11' });
    expect(callFlatApi).toHaveBeenCalledTimes(4);
    for (const [request] of callFlatApi.mock.calls.slice(1)) {
      expect(request).toMatchObject({
        product: 'BssOpenAPI-V3',
        action: 'ListSettleBillTotalSummary',
        params: { Nbid: '2688801000001', StartBillingCycle: '202610', EndBillingCycle: '202611' },
      });
      expect(request.params?.ChargeType).not.toBe('all');
    }
    expect(callFlatApi.mock.calls.slice(1).map(([request]) => request.params?.ChargeType)).toEqual([
      '',
      'postpaid',
      'prepaid',
    ]);
  });

  it('retains the backend total and tax fields when the split equation disagrees', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      return {
        Data: [
          params?.ChargeType === ''
            ? cycle('202611', 'USD', '108.00', '100.00', '8.00')
            : cycle('202611', 'USD', '40.00'),
        ],
      };
    });
    const result = await getBillingOverview(api, months);
    expect(result.cycles).toEqual([
      {
        billingMonth: '2026-11',
        currency: 'USD',
        paygAmount: '40.00',
        subscriptionAmount: '40.00',
        totalAmount: '108.00',
        pretaxPayableAmount: '100.00',
        taxAmount: '8.00',
      },
    ]);
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('keeps precise large monetary strings and signed values', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      const amount =
        params?.ChargeType === ''
          ? '9007199254740993.01'
          : params?.ChargeType === 'postpaid'
            ? '9007199254740994.26'
            : '-1.25';
      return { Data: [cycle('202611', 'USD', amount, '9007199254740993.01', '0.00')] };
    });
    const result = await getBillingOverview(api, months);
    expect(result.cycles[0]).toMatchObject({
      totalAmount: '9007199254740993.01',
      paygAmount: '9007199254740994.26',
      subscriptionAmount: '-1.25',
    });
  });

  it('retains useful totals when one split request fails', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      if (params?.ChargeType === 'postpaid') throw new Error('Mock unavailable split');
      return {
        Data: [cycle('202611', 'USD', params?.ChargeType === '' ? '8.00' : '3.00', '7.00', '1.00')],
      };
    });
    const result = await getBillingOverview(api, months);
    expect(result.cycles[0]).toEqual({
      billingMonth: '2026-11',
      currency: 'USD',
      paygAmount: null,
      subscriptionAmount: '3.00',
      totalAmount: '8.00',
      pretaxPayableAmount: '7.00',
      taxAmount: '1.00',
    });
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('does not infer an unavailable all total or tax from successful split values', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      if (params?.ChargeType === '') throw new Error('Mock unavailable total');
      return {
        Data: [cycle('202611', 'USD', params?.ChargeType === 'postpaid' ? '2.00' : '3.00')],
      };
    });
    const result = await getBillingOverview(api, months);
    expect(result.cycles[0]).toEqual({
      billingMonth: '2026-11',
      currency: 'USD',
      paygAmount: '2.00',
      subscriptionAmount: '3.00',
      totalAmount: null,
      pretaxPayableAmount: null,
      taxAmount: null,
    });
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('leaves missing tax and malformed amount fields unknown without erasing valid fields', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      if (params?.ChargeType === '')
        return {
          Data: [{ ...cycle('202611', 'USD', '10.00', '10.00'), TotalPriceTaxFee: undefined }],
        };
      return { Data: [cycle('202611', 'USD', params?.ChargeType === 'postpaid' ? 'bad' : '4.00')] };
    });
    const result = await getBillingOverview(api, months);
    expect(result.cycles[0]).toMatchObject({
      totalAmount: '10.00',
      pretaxPayableAmount: '10.00',
      taxAmount: null,
      paygAmount: null,
      subscriptionAmount: '4.00',
    });
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('preserves unknown currency without assigning the default currency', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity()
        : {
            Data:
              params?.ChargeType === ''
                ? [{ BillingCycle: '202611', TotalPricePostTaxFee: '10.00' }]
                : [],
          },
    );
    const result = await getBillingOverview(api, months);
    expect(result.cycles).toEqual([
      {
        billingMonth: '2026-11',
        currency: null,
        paygAmount: null,
        subscriptionAmount: null,
        totalAmount: null,
        pretaxPayableAmount: null,
        taxAmount: null,
      },
    ]);
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('diagnoses duplicate conflicting keys without summing two copies', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      if (params?.ChargeType === '')
        return { Data: [cycle('202611', 'USD', '10.00'), cycle('202611', 'USD', '11.00')] };
      return { Data: [cycle('202611', 'USD', '4.00')] };
    });
    const result = await getBillingOverview(api, months);
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]).toMatchObject({
      totalAmount: null,
      paygAmount: '4.00',
      subscriptionAmount: '4.00',
    });
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it('keeps a complete empty response empty without synthetic zero months', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity() : { Data: [] },
    );
    expect((await getBillingOverview(api, months)).cycles).toEqual([]);
  });

  it('treats the documented no-data error as an empty bill', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      throw new CliError({ code: 'OPENAPI_NO_DATA', message: 'No bill data', exitCode: 1 });
    });
    expect((await getBillingOverview(api, months)).cycles).toEqual([]);
  });

  it('rejects total network failure and does not fabricate an empty success', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      throw new CliError({ code: 'NETWORK_ERROR', message: 'Mock transport failure', exitCode: 3 });
    });
    await expect(getBillingOverview(api, months)).rejects.toMatchObject({ exitCode: 3 });
  });

  it('rejects a successful-looking response missing its required data array', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity() : { Success: true },
    );
    await expect(getBillingOverview(api, months)).rejects.toMatchObject({ exitCode: 1 });
  });
  it('rejects an explicit failing business code even when a data array is present', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity()
        : { Success: true, Code: 'FAILED', Data: [cycle('202611', 'USD', '1.00')] },
    );
    await expect(getBillingOverview(api, months)).rejects.toMatchObject({ exitCode: 1 });
  });

  it.each([
    { from: '2026-02', to: '2026-01', chargeType: 'all' as const },
    { from: '2026-13', to: '2026-13', chargeType: 'all' as const },
    { from: '2025-03', to: '2026-11', chargeType: 'all' as const },
    { from: '2026-12', to: '2026-12', chargeType: 'all' as const },
  ])('rejects invalid or unsupported month range before any request %j', async (options) => {
    const { api, callFlatApi } = makeApi();
    await expect(getBillingOverview(api, options)).rejects.toMatchObject({ exitCode: 4 });
    expect(callFlatApi).not.toHaveBeenCalled();
  });

  it('accepts an explicit current billing month and all-charge presentation', () => {
    expect(
      validateBillingOverviewOptions({ from: '2026-11', to: '2026-11', chargeType: 'all' }),
    ).toMatchObject({
      from: '2026-11',
      to: '2026-11',
      chargeType: 'all',
    });
  });

  it('honors cancellation without publishing late totals', async () => {
    const { api, callFlatApi } = makeApi();
    const controller = new AbortController();
    let finish: (value: unknown) => void = () => {};
    callFlatApi.mockImplementation(async ({ action }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      return new Promise<unknown>((resolve) => {
        finish = resolve;
      });
    });
    const pending = getBillingOverview(api, { ...months, signal: controller.signal });
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await assertion;
    finish({ Data: [cycle('202611', 'USD', '999.00')] });
  });

  it('fails the whole overview when any channel exhausts the shared raw-record budget', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action, params }) => {
      if (action === 'QueryAccountBaseInfoApi') return identity();
      return {
        Data:
          params?.ChargeType === ''
            ? Array.from({ length: 20_001 }, () => cycle('202611', 'USD', '1.00'))
            : [],
      };
    });
    await expect(getBillingOverview(api, months)).rejects.toMatchObject({ exitCode: 1 });
  });
});

describe('Unpaid billed balances', () => {
  it.each(['response', 'throw'])(
    'treats exact repayment no-data as an empty result: %s',
    async (source) => {
      const { api, callFlatApi } = makeApi();
      callFlatApi.mockImplementation(async ({ action }) => {
        if (action === 'QueryAccountBaseInfoApi') return identity();
        if (source === 'throw')
          throw Object.assign(new Error('No records'), { code: 'OPENAPI_NO_DATA' });
        return { Success: true, Code: 'OPENAPI_NO_DATA' };
      });
      await expect(getBillingTotalDue(api)).resolves.toEqual({ balances: [] });
    },
  );
  it('does not turn a failing response carrying a no-data code into success', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity()
        : { Success: false, Code: 'OPENAPI_NO_DATA' },
    );
    await expect(getBillingTotalDue(api)).rejects.toMatchObject({ exitCode: 1 });
  });
  it('adds each currency exactly and publishes only the public balance fields', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity()
        : {
            Data: {
              FundAccountId: 'mock-fund-account',
              RepaymentInfoList: [
                {
                  Currency: 'USD',
                  CanWriteoffAmount: '0.10',
                  CanUseInnerAmount: '999.00',
                  FundAccountId: 'mock-row-account',
                },
                { Currency: 'EUR', CanWriteoffAmount: '-1.25' },
                { Currency: 'USD', CanWriteoffAmount: '0.20' },
              ],
            },
          },
    );
    const result = await getBillingTotalDue(api);
    expect(result).toEqual({
      balances: [
        { currency: 'USD', unpaidAmount: '0.30' },
        { currency: 'EUR', unpaidAmount: '-1.25' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('mock-fund-account');
    expect(JSON.stringify(result)).not.toContain('CanUseInnerAmount');
    expect(result).not.toHaveProperty('asOf');
    expect(callFlatApi).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        product: 'BssOpenAPI-V3',
        action: 'QueryRepaymentInfo',
        params: { Nbid: '2688801000001' },
      }),
    );
  });

  it('preserves a real zero amount and an empty list as different successful states', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity()
        : { Data: { RepaymentInfoList: [{ Currency: 'USD', CanWriteoffAmount: 0 }] } },
    );
    expect(await getBillingTotalDue(api)).toEqual({
      balances: [{ currency: 'USD', unpaidAmount: '0.00' }],
    });
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity() : { Data: { RepaymentInfoList: [] } },
    );
    expect(await getBillingTotalDue(api)).toEqual({ balances: [] });
  });

  it('keeps a mixed valid and invalid currency balance unknown while retaining other currencies', async () => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi'
        ? identity()
        : {
            Data: {
              RepaymentInfoList: [
                { Currency: 'USD', CanWriteoffAmount: '1.00' },
                { Currency: 'USD', CanWriteoffAmount: '' },
                { Currency: 'EUR', CanWriteoffAmount: '2.50' },
              ],
            },
          },
    );
    const result = await getBillingTotalDue(api);
    expect(result.balances).toEqual([
      { currency: 'USD', unpaidAmount: null },
      { currency: 'EUR', unpaidAmount: '2.50' },
    ]);
    expect(result.diagnostics?.length).toBeGreaterThan(0);
  });

  it.each([
    {},
    { Data: {} },
    { Data: { RepaymentInfoList: {} } },
    { Data: { RepaymentInfoList: null } },
    { failed: true, Code: '200', Data: { RepaymentInfoList: [] } },
  ])('rejects failed responses or missing or malformed repayment arrays %j', async (response) => {
    const { api, callFlatApi } = makeApi();
    callFlatApi.mockImplementation(async ({ action }) =>
      action === 'QueryAccountBaseInfoApi' ? identity() : response,
    );
    await expect(getBillingTotalDue(api)).rejects.toMatchObject({ exitCode: 1 });
  });

  it('rejects cancellation before any identity or repayment request', async () => {
    const { api, callFlatApi } = makeApi();
    const controller = new AbortController();
    controller.abort();
    await expect(getBillingTotalDue(api, controller.signal)).rejects.toMatchObject({
      exitCode: 130,
    });
    expect(callFlatApi).not.toHaveBeenCalled();
  });
});

it('accepts the shared overview history boundary without restricting it to twelve months', () => {
  const options = { from: '2025-04', to: '2026-11', chargeType: 'all' as const };
  expect(validateBillingOverviewOptions(options)).toEqual(options);
  expect(() => validateBillingOverviewOptions({ ...options, from: '2025-03' })).toThrow(
    'April 2025',
  );
});
