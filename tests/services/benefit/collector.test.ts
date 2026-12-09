import { describe, expect, it, vi } from 'vitest';
import { collectPages } from '../../../src/services/benefit/collector.js';

describe('benefit page collection', () => {
  it('collects every page in the original server order', async () => {
    const fetchPage = vi.fn(async (page: number) =>
      page === 1
        ? { Data: [{ id: 'later' }, { id: 'earlier' }], TotalCount: 3, CurrentPage: 1 }
        : { Data: [{ id: 'last' }], TotalCount: 3, CurrentPage: 2 },
    );
    const result = await collectPages(fetchPage, { pageSize: 2 });
    expect(result.rows).toEqual([{ id: 'later' }, { id: 'earlier' }, { id: 'last' }]);
    expect(result.totalCount).toBe(3);
    expect(result.completeness).toBe('complete');
    expect(result.error).toBeNull();
    expect(fetchPage.mock.calls).toEqual([[1], [2]]);
  });

  it('accepts a well formed complete empty collection', async () => {
    const fetchPage = vi.fn(async () => ({ Data: [], TotalCount: 0, CurrentPage: 1 }));
    const result = await collectPages(fetchPage, { pageSize: 10 });
    expect(result.rows).toEqual([]);
    expect(result.totalCount).toBe(0);
    expect(result.completeness).toBe('complete');
    expect(result.error).toBeNull();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('preserves same-name records when their lifecycles differ', async () => {
    const result = await collectPages(
      async (page) =>
        page === 1
          ? {
              Data: [{ InstanceName: 'trial', Status: 'valid', EndTime: '2026-12-01' }],
              TotalCount: 2,
              CurrentPage: 1,
            }
          : {
              Data: [{ InstanceName: 'trial', Status: 'expire', EndTime: '2026-10-01' }],
              TotalCount: 2,
              CurrentPage: 2,
            },
      { pageSize: 1 },
    );
    expect(result.rows).toHaveLength(2);
    expect(result.completeness).toBe('complete');
    expect(result.error).toBeNull();
  });

  it('preserves already collected rows and the original request error', async () => {
    const originalError = Object.assign(new Error('connection lost'), { code: 'NETWORK_ERROR' });
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 2) throw originalError;
      return { Data: [{ id: 'retained' }], TotalCount: 2, CurrentPage: 1 };
    });
    const result = await collectPages(fetchPage, { pageSize: 1 });
    expect(result.rows).toEqual([{ id: 'retained' }]);
    expect(result.completeness).toBe('incomplete');
    expect(result.error).toBe(originalError);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it.each([
    { Data: [], TotalCount: 2, CurrentPage: 2 },
    { Data: [{ id: 'next' }], TotalCount: 0, CurrentPage: 2 },
    { Data: [{ id: 'next' }], TotalCount: 3, CurrentPage: 2 },
    { Data: [{ id: 'next' }], TotalCount: 2, CurrentPage: 1 },
    { Data: null, TotalCount: 2, CurrentPage: 2 },
    { TotalCount: 2, CurrentPage: 2 },
  ])('retains prior rows for an invalid later page: %j', async (laterPage) => {
    const result = await collectPages(
      async (page) =>
        page === 1 ? { Data: [{ id: 'retained' }], TotalCount: 2, CurrentPage: 1 } : laterPage,
      { pageSize: 1 },
    );
    expect(result.rows).toEqual([{ id: 'retained' }]);
    expect(result.totalCount).toBe(2);
    expect(result.completeness).toBe('incomplete');
    expect(result.error).not.toBeNull();
  });

  it.each([undefined, null, '2', -1, 1.5, Infinity])(
    'rejects an unknown or invalid total count: %s',
    async (totalCount) => {
      const result = await collectPages(
        async () => ({ Data: [{ id: 'observed' }], TotalCount: totalCount, CurrentPage: 1 }),
        { pageSize: 1 },
      );
      expect(result.completeness).toBe('incomplete');
      expect(result.error).not.toBeNull();
    },
  );

  it('detects a repeated page by its full record fingerprint', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      Data: [{ InstanceName: 'trial', Status: 'valid' }],
      TotalCount: 2,
      CurrentPage: page,
    }));
    const result = await collectPages(fetchPage, { pageSize: 1 });
    expect(result.rows).toHaveLength(1);
    expect(result.completeness).toBe('incomplete');
    expect(result.error).not.toBeNull();
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('uses the coupon ID to detect duplicates without confusing display numbers', async () => {
    const result = await collectPages(
      async (page) => ({
        Data: [{ CouponId: 'same-id', CouponNo: page === 1 ? 'first-no' : 'second-no' }],
        TotalCount: 2,
        CurrentPage: page,
      }),
      { pageSize: 1, uniqueKey: (row) => String(row.CouponId) },
    );
    expect(result.rows).toEqual([{ CouponId: 'same-id', CouponNo: 'first-no' }]);
    expect(result.completeness).toBe('incomplete');
    expect(result.error).not.toBeNull();
  });

  it('stops at its page budget and preserves the available records', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      Data: [{ id: String(page) }],
      TotalCount: 3,
      CurrentPage: page,
    }));
    const result = await collectPages(fetchPage, { pageSize: 1, maxPages: 2 });
    expect(result.rows).toEqual([{ id: '1' }, { id: '2' }]);
    expect(result.completeness).toBe('incomplete');
    expect(result.error).not.toBeNull();
    expect(fetchPage.mock.calls).toEqual([[1], [2]]);
  });

  it('rejects a response page size that conflicts with the requested size', async () => {
    const result = await collectPages(
      async () => ({ Data: [{ id: 'observed' }], TotalCount: 1, CurrentPage: 1, PageSize: 20 }),
      { pageSize: 10 },
    );
    expect(result.completeness).toBe('incomplete');
    expect(result.error).not.toBeNull();
  });
});
