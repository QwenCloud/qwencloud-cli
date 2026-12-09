import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEventListeners } from 'node:events';
import { BenefitCouponService } from '../../src/services/benefit-coupon-service.js';
import type { CouponStatus, CouponType } from '../../src/types/benefit.js';
import { coupon, makeBenefitApi, OBSERVED_AT, page } from '../helpers/benefit-fixtures.js';

describe('benefit account coupon service', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(OBSERVED_AT);
  });
  afterEach(() => vi.useRealTimers());

  it('defaults to available sfm coupons and omits the coupon type filter', async () => {
    const api = makeBenefitApi(() => page([coupon()]));
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(api.requests[0]).toMatchObject({
      product: 'BssOpenAPI-V3',
      action: 'DescribeCoupon',
      params: {
        ProductCode: 'sfm',
        IncludeShare: false,
        PageSize: 10,
        CurrentPage: 1,
        Status: 'AVAILABLE',
      },
    });
    expect(api.requests[0]?.params).not.toHaveProperty('CouponType');
    expect(result.error).toBeNull();
    expect(result.data.filters).toEqual({ status: 'active', type: null });
    expect(result.data).toMatchObject({
      productCode: 'sfm',
      includeShare: false,
      observedAt: OBSERVED_AT,
      collectionCompleteness: 'complete',
      summary: { observedCount: 1 },
    });
    expect(result.data.items[0]).toMatchObject({
      couponNo: 'INTL-TRIAL-001',
      couponId: '10001',
      amount: '10',
      remainAmount: '10',
      currency: 'USD',
      applicableOrderTypes: [],
      moneyLimit: '-',
      status: 'active',
      type: 'voucher',
    });
  });

  it('forwards cancellation to the coupon API request', async () => {
    const controller = new AbortController();
    const api = makeBenefitApi(() => page([]));
    const result = await new BenefitCouponService(api.apiClient).list({
      signal: controller.signal,
    });
    expect(result.error).toBeNull();
    expect(api.requests[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('stops a blocked coupon request on an external abort and leaves no retry or listener', async () => {
    const controller = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const api = makeBenefitApi(({ signal }) => {
      requestSignal = signal;
      return new Promise<unknown>(() => {});
    });
    const pending = new BenefitCouponService(api.apiClient).list({ signal: controller.signal });
    await vi.waitFor(() => expect(requestSignal).toBeInstanceOf(AbortSignal));
    controller.abort();
    const result = await pending;
    expect(result.error).toMatchObject({ exitCode: 130 });
    expect(result.data.collectionCompleteness).toBe('incomplete');
    expect(requestSignal?.aborted).toBe(true);
    expect(api.requests).toHaveLength(1);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it.each<[CouponStatus, string]>([
    ['active', 'AVAILABLE'],
    ['fully-redeemed', 'EXHAUSTED'],
    ['expired', 'EXPIRED'],
    ['voided', 'ABANDONED'],
  ])('maps the %s status to its API value', async (status, rawStatus) => {
    const api = makeBenefitApi(() => page([coupon({ Status: rawStatus })]));
    const result = await new BenefitCouponService(api.apiClient).list({ status });
    expect(api.requests[0]?.params?.Status).toBe(rawStatus);
    expect(result.data.items[0]?.status).toBe(status);
    expect(result.data.items[0]?.rawStatus).toBe(rawStatus);
  });

  it.each<[CouponType, string]>([
    ['voucher', 'VOUCHER'],
    ['full-reduction', 'CERTAIN'],
    ['discount', 'DISCOUNT'],
  ])('maps the %s type without inferring discount percentages', async (type, rawType) => {
    const api = makeBenefitApi(() => page([coupon({ CouponType: rawType, Amount: '8.5' })]));
    const result = await new BenefitCouponService(api.apiClient).list({ status: 'expired', type });
    expect(api.requests[0]?.params).toMatchObject({ Status: 'EXPIRED', CouponType: rawType });
    expect(result.data.filters).toEqual({ status: 'expired', type });
    expect(result.data.items[0]).toMatchObject({ type, rawType, amount: '8.5', rawAmount: '8.5' });
  });

  it('reads every selected page and preserves server order and display-number duplicates', async () => {
    const first = Array.from({ length: 10 }, (_, index) =>
      coupon({
        CouponId: `id-${index}`,
        CouponNo: 'SHARED-DISPLAY',
        EndTime: '2026-12-01T00:00:00.000Z',
      }),
    );
    const last = coupon({
      CouponId: 'id-last',
      CouponNo: 'SHARED-DISPLAY',
      EndTime: '2026-11-01T00:00:00.000Z',
    });
    const api = makeBenefitApi(({ params }) =>
      params?.CurrentPage === 1 ? page(first, 1, 11) : page([last], 2, 11),
    );
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.error).toBeNull();
    expect(result.data.items).toHaveLength(11);
    expect(result.data.items[0]?.couponId).toBe('id-0');
    expect(result.data.items[9]?.couponId).toBe('id-9');
    expect(result.data.items[10]?.couponId).toBe('id-last');
    expect(result.data.totalCount).toBe(11);
    expect(result.data.summary.observedCount).toBe(11);
    expect(api.requests.map((request) => request.params?.CurrentPage)).toEqual([1, 2]);
  });

  it('normalizes millisecond and offset dates to UTC and preserves the original values', async () => {
    const startTime = Date.parse('2026-11-01T00:00:00.000Z');
    const endTime = '2026-12-01T08:00:00+08:00';
    const api = makeBenefitApi(() => page([coupon({ StartTime: startTime, EndTime: endTime })]));
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.data.items[0]).toMatchObject({
      startTime: '2026-11-01T00:00:00.000Z',
      endTime: '2026-12-01T00:00:00.000Z',
      rawStartTime: startTime,
      rawEndTime: endTime,
    });
  });

  it('keeps real zero, placeholders, other currency, and order limits distinct', async () => {
    const api = makeBenefitApi(() =>
      page([
        coupon({
          Amount: 0,
          RemainAmount: '0.000',
          Currency: 'EUR',
          MoneyLimit: '20',
          YhOrderTypes: ['NEW', 'RENEW'],
        }),
        coupon({
          CouponId: '10002',
          Amount: '-',
          RemainAmount: null,
          Currency: null,
          MoneyLimit: null,
          YhOrderTypes: null,
        }),
      ]),
    );
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.error).toBeNull();
    expect(result.data.items[0]).toMatchObject({
      amount: '0',
      remainAmount: '0',
      rawAmount: 0,
      rawRemainAmount: '0.000',
      currency: 'EUR',
      moneyLimit: '20',
      applicableOrderTypes: ['NEW', 'RENEW'],
    });
    expect(result.data.items[1]).toMatchObject({
      amount: null,
      remainAmount: null,
      currency: null,
      applicableOrderTypes: null,
      fieldCompleteness: 'incomplete',
    });
  });

  it.each<[unknown, 'complete' | 'incomplete']>([
    [null, 'incomplete'],
    [undefined, 'incomplete'],
    [{ unexpected: 'value' }, 'incomplete'],
    [0, 'complete'],
    ['-', 'complete'],
  ])('keeps money limit %j field completeness %s', async (moneyLimit, completeness) => {
    const api = makeBenefitApi(() => page([coupon({ MoneyLimit: moneyLimit })]));
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.error).toBeNull();
    expect(result.data.items[0]?.fieldCompleteness).toBe(completeness);
    if (completeness === 'complete') expect(result.data.items[0]?.moneyLimit).toBe(moneyLimit);
  });

  it('marks a missing money limit unknown without fabricating zero', async () => {
    const raw = coupon();
    delete raw.MoneyLimit;
    const api = makeBenefitApi(() => page([raw]));
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.data.items[0]?.fieldCompleteness).toBe('incomplete');
    expect(result.data.items[0]?.moneyLimit).not.toBe(0);
  });

  it('does not infer unknown type, status, or invalid date fields', async () => {
    const api = makeBenefitApi(() =>
      page([
        coupon({
          CouponType: 'NEW_TYPE',
          Status: 'PENDING',
          StartTime: 'not-a-date',
          EndTime: null,
          Amount: '0',
          RemainAmount: '0',
        }),
      ]),
    );
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.data.items[0]).toMatchObject({
      type: null,
      rawType: 'NEW_TYPE',
      status: null,
      rawStatus: 'PENDING',
      startTime: null,
      endTime: null,
      rawStartTime: 'not-a-date',
      rawEndTime: null,
      fieldCompleteness: 'incomplete',
    });
  });

  it('retains already observed coupons and the original page failure', async () => {
    const failure = Object.assign(new Error('coupon page unavailable'), { code: 'NETWORK_ERROR' });
    const first = Array.from({ length: 10 }, (_, index) => coupon({ CouponId: `id-${index}` }));
    const api = makeBenefitApi(({ params }) => {
      if (params?.CurrentPage === 2) throw failure;
      return page(first, 1, 11);
    });
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.error).toBe(failure);
    expect(result.data.items).toHaveLength(10);
    expect(result.data.totalCount).toBe(11);
    expect(result.data.collectionCompleteness).toBe('incomplete');
    expect(result.data.diagnostics.length).toBeGreaterThan(0);
    expect(api.requests).toHaveLength(2);
  });

  it.each([
    { Data: [], TotalCount: 11, CurrentPage: 2 },
    { Data: [], TotalCount: 0, CurrentPage: 2 },
    { Data: null, TotalCount: 11, CurrentPage: 2 },
  ])('rejects an invalid terminal page without losing prior coupons: %j', async (lastPage) => {
    const first = Array.from({ length: 10 }, (_, index) => coupon({ CouponId: `id-${index}` }));
    const api = makeBenefitApi(({ params }) =>
      params?.CurrentPage === 1 ? page(first, 1, 11) : lastPage,
    );
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.error).not.toBeNull();
    expect(result.data.items).toHaveLength(10);
    expect(result.data.totalCount).toBe(11);
    expect(result.data.collectionCompleteness).toBe('incomplete');
  });

  it('detects a repeated coupon ID even if its display number changes', async () => {
    const first = Array.from({ length: 10 }, (_, index) => coupon({ CouponId: `id-${index}` }));
    const api = makeBenefitApi(({ params }) =>
      params?.CurrentPage === 1
        ? page(first, 1, 11)
        : page([coupon({ CouponId: 'id-0', CouponNo: 'CHANGED-NO' })], 2, 11),
    );
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.error).not.toBeNull();
    expect(result.data.items).toHaveLength(10);
    expect(result.data.collectionCompleteness).toBe('incomplete');
  });

  it('returns a complete ordinary empty state without quota guidance', async () => {
    const api = makeBenefitApi(() => page([]));
    const result = await new BenefitCouponService(api.apiClient).list();
    expect(result.error).toBeNull();
    expect(result.data.items).toEqual([]);
    expect(result.data.totalCount).toBe(0);
    expect(result.data.collectionCompleteness).toBe('complete');
    expect(result.data.guidance).toBeNull();
  });
});
