import type { Capacity, Coupon, Diagnostic, QuotaInstance } from '../../types/benefit.js';
import { couponAmountText, decimal } from '../../utils/benefit-values.js';
import { dateValue, object, string } from '../../services/benefit/common.js';

export function parseCapacity(raw: unknown): Capacity {
  const value = object(raw) ?? {};
  return {
    baseValue: decimal(value.BaseValue),
    baseUnit: string(value.BaseUnit),
    showValue: decimal(value.ShowValue),
    showUnit: string(value.ShowUnit),
  };
}
export function parseBenefitInstance(raw: Record<string, unknown>): QuotaInstance {
  const template = object(raw.Template) ?? {};
  return {
    instanceName: string(raw.InstanceName),
    templateCode: string(template.Code) ?? '',
    modelCode: string(template.Name),
    status:
      raw.Status === 'valid'
        ? 'eligible'
        : raw.Status === 'expire'
          ? 'expired'
          : raw.Status === 'exhaust'
            ? 'exhausted'
            : null,
    rawStatus: raw.Status ?? null,
    startTime: dateValue(raw.StartTime),
    endTime: dateValue(raw.EndTime),
    rawStartTime: raw.StartTime ?? null,
    rawEndTime: raw.EndTime ?? null,
    initCapacity: parseCapacity(raw.InitCapacity),
    currCapacity: parseCapacity(raw.CurrCapacity),
    quota: { remaining: null, total: null, used: null, unit: null },
    raw,
  };
}
export const couponStatuses = {
  active: 'AVAILABLE',
  'fully-redeemed': 'EXHAUSTED',
  expired: 'EXPIRED',
  voided: 'ABANDONED',
} as const;
export const couponTypes = {
  voucher: 'VOUCHER',
  'full-reduction': 'CERTAIN',
  discount: 'DISCOUNT',
} as const;
export function parseBenefitCoupon(
  raw: Record<string, unknown>,
  diagnostics: Diagnostic[],
): Coupon {
  const type =
    (Object.keys(couponTypes) as (keyof typeof couponTypes)[]).find(
      (key) => couponTypes[key] === raw.CouponType,
    ) ?? null;
  const status =
    (Object.keys(couponStatuses) as (keyof typeof couponStatuses)[]).find(
      (key) => couponStatuses[key] === raw.Status,
    ) ?? null;
  const id =
    typeof raw.CouponId === 'number' && Number.isSafeInteger(raw.CouponId)
      ? String(raw.CouponId)
      : string(raw.CouponId);
  const orders =
    Array.isArray(raw.YhOrderTypes) && raw.YhOrderTypes.every((v) => typeof v === 'string')
      ? (raw.YhOrderTypes as string[])
      : null;
  const amount = decimal(raw.Amount),
    remainAmount = decimal(raw.RemainAmount),
    startTime = dateValue(raw.StartTime, true),
    endTime = dateValue(raw.EndTime, true),
    currency = string(raw.Currency);
  const moneyLimitKnown =
    string(raw.MoneyLimit) !== null ||
    (typeof raw.MoneyLimit === 'number' &&
      Number.isFinite(raw.MoneyLimit) &&
      Math.abs(raw.MoneyLimit) <= Number.MAX_SAFE_INTEGER);
  const complete =
    moneyLimitKnown &&
    type !== null &&
    status !== null &&
    id !== null &&
    (amount !== null || couponAmountText(raw.Amount) !== null) &&
    (remainAmount !== null || couponAmountText(raw.RemainAmount) !== null) &&
    startTime !== null &&
    endTime !== null &&
    orders !== null &&
    currency !== null &&
    string(raw.CouponNo) !== null;
  if (!complete)
    diagnostics.push({
      code: 'COUPON_FIELD_UNKNOWN',
      message: 'Some coupon fields are missing or invalid.',
    });
  return {
    couponNo: string(raw.CouponNo),
    couponId: id,
    type,
    rawType: raw.CouponType ?? null,
    status,
    rawStatus: raw.Status ?? null,
    amount,
    rawAmount: raw.Amount ?? null,
    remainAmount,
    rawRemainAmount: raw.RemainAmount ?? null,
    currency,
    moneyLimit: raw.MoneyLimit ?? null,
    applicableOrderTypes: orders,
    startTime,
    endTime,
    rawStartTime: raw.StartTime ?? null,
    rawEndTime: raw.EndTime ?? null,
    fieldCompleteness: complete ? 'complete' : 'incomplete',
    raw,
  };
}
