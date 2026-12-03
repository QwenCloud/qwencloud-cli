/**
 * View-model unit tests for the billing limit card.
 */
import { describe, it, expect } from 'vitest';
import { buildBillingLimitViewModel } from '../../../src/view-models/billing/index.js';
import type { UsageLimit } from '../../../src/types/billing-extra.js';

const ctx = { currency: 'USD', locale: 'en-US', columns: 100 };

function makeLimit(overrides: Partial<UsageLimit> = {}): UsageLimit {
  return {
    status: 'normal',
    limitAmount: '1000.00',
    currency: 'USD',
    alertThreshold: '80',
    ...overrides,
  } as UsageLimit;
}

describe('buildBillingLimitViewModel', () => {
  it('returns the three card fields in display order', () => {
    const vm = buildBillingLimitViewModel(makeLimit(), ctx);
    expect(vm.fields.map((f) => f.label)).toEqual(['Status', 'Limit', 'Alert threshold']);
  });

  it('retains the exact amount and exposes the account currency separately', () => {
    const vm = buildBillingLimitViewModel(makeLimit(), { ...ctx, currency: 'CNY' });
    const limitField = vm.fields.find((f) => f.label === 'Limit');
    expect(limitField?.value).toBe('1000.00');
    expect(vm.currency).toBe('USD');
  });

  it.each(['9007199254740993.123456789012', '-0.000000000001', '12.3400', '0'])(
    'preserves the exact decimal amount %s',
    (limitAmount) => {
      const vm = buildBillingLimitViewModel(makeLimit({ limitAmount }), ctx);
      expect(vm.fields[1].value).toBe(limitAmount);
    },
  );

  it.each(['1e3', 'invalid', 'Infinity', ' '])('rejects invalid decimal text %s', (limitAmount) => {
    expect(buildBillingLimitViewModel(makeLimit({ limitAmount }), ctx).fields[1].value).toBe('—');
  });

  it('formats a 0 alert threshold as "0%" rather than em-dash', () => {
    const vm = buildBillingLimitViewModel(makeLimit({ alertThreshold: '0' }), ctx);
    const t = vm.fields.find((f) => f.label === 'Alert threshold');
    expect(t?.value).toMatch(/^0(\.0+)?%$/);
  });

  it('uses em-dash for a null limit amount', () => {
    const vm = buildBillingLimitViewModel(makeLimit({ limitAmount: null }), ctx);
    const limitField = vm.fields.find((f) => f.label === 'Limit');
    expect(limitField?.value).toContain('—');
  });
});
