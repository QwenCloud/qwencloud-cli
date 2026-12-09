import type { ApiClient } from '../api/api-client.js';
import type { CouponOptions, CouponResult, Operation } from '../types/benefit.js';
import {
  couponStatuses,
  couponTypes,
  parseBenefitCoupon,
} from '../api/adapters/benefit-adapter.js';
import { invalidArgError } from '../utils/errors.js';
import { collectPages } from './benefit/collector.js';
import { abortable, checkSignal, requestBudget, string } from './benefit/common.js';

export class BenefitCouponService {
  constructor(private readonly api: ApiClient) {}
  async list(options: CouponOptions = {}): Promise<Operation<CouponResult>> {
    const status = options.status ?? 'active';
    if (
      !Object.hasOwn(couponStatuses, status) ||
      (options.type !== undefined && !Object.hasOwn(couponTypes, options.type))
    )
      throw invalidArgError('Invalid coupon status or type.');
    const timer = requestBudget(options.signal),
      observedAt = new Date().toISOString();
    try {
      const collection = await collectPages(
        (page) => {
          checkSignal(timer.signal);
          return abortable(
            this.api.callFlatApi<unknown>({
              product: 'BssOpenAPI-V3',
              action: 'DescribeCoupon',
              params: {
                ProductCode: 'sfm',
                IncludeShare: false,
                PageSize: 10,
                CurrentPage: page,
                Status: couponStatuses[status],
                ...(options.type ? { CouponType: couponTypes[options.type] } : {}),
              },
              signal: timer.signal,
            }),
            timer.signal,
          );
        },
        {
          pageSize: 10,
          uniqueKey: (row) =>
            typeof row.CouponId === 'number' && Number.isSafeInteger(row.CouponId)
              ? String(row.CouponId)
              : string(row.CouponId),
        },
      );
      const diagnostics = collection.diagnostics;
      const items = collection.rows.map((row) => parseBenefitCoupon(row, diagnostics));
      return {
        data: {
          items,
          filters: { status, type: options.type ?? null },
          productCode: 'sfm',
          includeShare: false,
          totalCount: collection.totalCount,
          summary: { observedCount: items.length },
          collectionCompleteness: collection.completeness,
          diagnostics,
          guidance: null,
          observedAt,
        },
        error: collection.error,
      };
    } finally {
      timer.dispose();
    }
  }
}
