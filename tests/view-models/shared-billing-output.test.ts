import { commercialOutputLines } from '../../src/ui/commercialOutput.js';
import { subscriptionOrderSpec } from '../../src/ui/SubscriptionOrders.js';
import { tokenPlanAddonSpec } from '../../src/ui/TokenPlanAddons.js';
import { site } from '../../src/site.js';
import { describe, expect, it } from 'vitest';
import { formatPaginationSummary } from '../../src/view-models/pagination.js';
import {
  buildSubscriptionOrdersViewModel,
  formatSubscriptionOrdersJson,
} from '../../src/view-models/subscription/orders.js';
import { buildTokenPlanAddonsViewModel } from '../../src/view-models/subscription/tokenplan-addons.js';
import { buildTokenPlanSeatsViewModel } from '../../src/view-models/subscription/tokenplan-seats.js';
import type { SubscriptionOrder, SubscriptionOrders } from '../../src/types/subscription.js';
import type { TokenPlanAddonsResult } from '../../src/types/tokenplan-addons.js';
import type { TokenPlanSeatsResult } from '../../src/types/tokenplan-subscription.js';

function orders(overrides: Partial<SubscriptionOrder> = {}): SubscriptionOrders {
  return {
    orders: [
      {
        orderId: 'mock-order',
        orderType: 'BUY',
        orderTime: '2026-11-01 09:00',
        amount: '150.00',
        currency: 'USD',
        status: 'PAID',
        payableAmount: '-150.123456789012',
        pretaxPayableAmount: '-140.123456789012',
        taxAmount: '-10.00',
        paymentCurrency: 'EUR',
        createdAt: '2026-11-01T00:30:00+08:00',
        paidAt: null,
        ...overrides,
      },
    ],
    pagination: { page: 1, pageSize: 20, total: 1 },
  };
}

describe('Shared list summaries', () => {
  it.each([
    [
      { page: 2, pageSize: 20, totalCount: 47, itemCount: 7 },
      'Page 2/3 | Page size 20 | Showing 7 of 47 | Has more: yes',
    ],
    [
      { page: 4, pageSize: 20, totalCount: 47, itemCount: 0 },
      'Page 4/3 | Page size 20 | Showing 0 of 47 | Has more: no',
    ],
    [
      { page: 1, pageSize: 10, totalCount: null, itemCount: 2, hasMore: null },
      'Page 1/unknown | Page size 10 | Showing 2 of unknown | Has more: unknown',
    ],
    [
      { page: 1, pageSize: 20, totalCount: 0, itemCount: 0 },
      'Page 1/1 | Page size 20 | Showing 0 of 0 | Has more: no',
    ],
  ])('reports the committed page without estimating returned items', (data, expected) => {
    expect(formatPaginationSummary(data)).toBe(expected);
  });

  it('keeps seat JSON fields intact while reporting actual rows in human output', () => {
    const input: TokenPlanSeatsResult = {
      page: { current: 2, size: 20, total: 47 },
      filter: { specType: null },
      items: [],
      diagnostics: [],
    };
    const before = structuredClone(input);
    expect(buildTokenPlanSeatsViewModel(input, 'text').footer?.pagination).toBe(
      'Page 2/3 | Page size 20 | Showing 0 of 47 | Has more: yes',
    );
    expect(buildTokenPlanSeatsViewModel(input, 'json')).toMatchObject({
      page: input.page,
      items: [],
      footer: undefined,
    });
    expect(input).toEqual(before);
  });

  it('shows only the verified parent commodity and preserves unavailable add-ons', () => {
    const input: TokenPlanAddonsResult = {
      parent: {
        subscriptionId: 'mock-parent',
        commodityCode: 'verified-parent-commodity',
        edition: 'team',
        tier: null,
        status: 'active',
        endAt: '2026-11-01T00:00:00Z',
      },
      items: null,
      pagination: { page: 1, pageSize: 10, totalCount: null, hasMore: null },
      completeness: 'partial',
      diagnostics: [],
      exitCode: 0,
    };
    const before = structuredClone(input);
    const vm = buildTokenPlanAddonsViewModel(input, 'team');
    expect(vm.parentLines).toContain('Parent Subscription ID: mock-parent');
    expect(vm.parentLines).toContain('Commodity: verified-parent-commodity');
    expect(vm.footer).toBe(
      'Page 1/unknown | Page size 10 | Showing 0 of unknown | Has more: unknown',
    );
    expect(vm.notes).toContain('Times: UTC (UTC+0).');
    expect(
      buildTokenPlanAddonsViewModel({ ...input, parent: null }, 'team').parentLines.join('\n'),
    ).not.toContain('Commodity:');
    expect(
      buildTokenPlanAddonsViewModel(
        { ...input, pagination: { ...input.pagination, totalCount: 0 } },
        'team',
      ).footer,
    ).toBeNull();
    expect(input).toEqual(before);
  });
});

describe('International order display', () => {
  it.each(['-9007199254740993.123456789012', '0.000000000001', '12.3400', '0'])(
    'preserves signed decimal amounts %s and all tax fields',
    (payableAmount) => {
      const input = orders({ payableAmount });
      const before = structuredClone(input);
      const vm = buildSubscriptionOrdersViewModel(input);
      expect(vm.items[0].payableAmountDisplay).toBe(`${payableAmount} EUR`);
      expect(vm.items[0].pretaxPayableAmountDisplay).toBe('-140.123456789012 EUR');
      expect(vm.items[0].taxAmountDisplay).toBe('-10.00 EUR');
      expect(formatSubscriptionOrdersJson(input)).toMatchObject({
        orders: [
          {
            amount: '$150',
            payableAmount,
            pretaxPayableAmount: '-140.123456789012',
            taxAmount: '-10.00',
            paymentCurrency: 'EUR',
          },
        ],
      });
      expect(input).toEqual(before);
    },
  );

  it('preserves a precise legacy payable fallback without changing legacy JSON amount', () => {
    const input = orders({ payableAmount: undefined, amount: '-0.123456789012' });
    expect(buildSubscriptionOrdersViewModel(input).items[0].payableAmountDisplay).toBe(
      '-0.123456789012 USD',
    );
    expect(formatSubscriptionOrdersJson(input)).toMatchObject({
      orders: [{ amount: '$-0.123456789012', payableAmount: null }],
    });
    expect(
      buildSubscriptionOrdersViewModel(orders({ payableAmount: undefined, amount: null })).items[0]
        .payableAmountDisplay,
    ).toBe('—');
  });

  it('keeps unknown and hidden amounts distinct without leaking tax amounts', () => {
    expect(
      buildSubscriptionOrdersViewModel(orders({ payableAmount: null })).items[0]
        .payableAmountDisplay,
    ).toBe('—');
    expect(
      buildSubscriptionOrdersViewModel(orders({ paymentCurrency: null })).items[0]
        .payableAmountDisplay,
    ).toBe('-150.123456789012');
    const input = orders({ priceHidden: true });
    const row = buildSubscriptionOrdersViewModel(input).items[0];
    expect([
      row.pretaxPayableAmountDisplay,
      row.taxAmountDisplay,
      row.payableAmountDisplay,
    ]).toEqual(['**** EUR', '**** EUR', '**** EUR']);
    expect(formatSubscriptionOrdersJson(input)).toMatchObject({
      orders: [{ amount: null, payableAmount: null, pretaxPayableAmount: null, taxAmount: null }],
    });
  });

  it.each([
    ['2026-11-01T00:30:00+08:00', '2026-10-31 16:30:00'],
    ['2026-12-31T23:30:00-05:00', '2027-01-01 04:30:00'],
    ['2026-11-01T09:30:00+09:00', '2026-11-01 00:30:00'],
  ])('normalizes trusted timestamps %s to UTC only for human display', (createdAt, expected) => {
    const input = orders({ createdAt, paidAt: createdAt });
    const row = buildSubscriptionOrdersViewModel(input).items[0];
    expect(row.createdAtDisplay).toBe(expected);
    expect(row.paidAtDisplay).toBe(expected);
    expect(formatSubscriptionOrdersJson(input)).toMatchObject({
      orders: [{ createdAt, paidAt: createdAt }],
    });
  });

  it('does not infer a timezone or substitute creation time for payment time', () => {
    expect(
      buildSubscriptionOrdersViewModel(orders({ createdAt: undefined })).items[0].createdAtDisplay,
    ).toBe('2026-11-01 09:00');
    const row = buildSubscriptionOrdersViewModel(
      orders({ createdAt: '2026-11-01 09:00', paidAt: null }),
    ).items[0];
    expect(row.createdAtDisplay).toBe('—');
    expect(row.paidAtDisplay).toBe('—');
  });
});

describe('Shared commercial output with international fields', () => {
  it.each([40, 500])(
    'preserves the split order fields, full amounts and UTC at width %s',
    (width) => {
      const input = orders({
        subscriptionName: 'Shared subscription',
        planOrSeatName: 'Shared seat',
        createdAt: '2026-11-01T00:30:00+08:00',
      });
      input.pagination.page = 3;
      input.pagination.pageSize = 10;
      const before = structuredClone(input);
      const spec = subscriptionOrderSpec(buildSubscriptionOrdersViewModel(input));
      const output = commercialOutputLines(spec, width).join('\n');
      expect(spec.headers).toEqual([
        'Order ID',
        'Subscription Name',
        'Plan/Seat Name',
        'Type',
        'Term',
        'Created At',
        'Paid At',
        'Status',
        'Pretax',
        'Tax',
        'Payable (incl. tax)',
      ]);
      expect(output.replace(/\s/g, '')).toContain('-150.123456789012EUR');
      expect(output.replace(/\s/g, '')).toContain('-140.123456789012EUR');
      expect(output).toContain('-10.00 EUR');
      expect(output).toContain('2026-10-31 16:30:00');
      expect(output.includes('Item 21')).toBe(width === 40);
      expect(output).not.toContain('\x1b[');
      expect(input).toEqual(before);
    },
  );
  it('shortens only a trusted common add-on prefix in tables and retains complete record/JSON IDs', () => {
    const id = `${site.features.tokenPlanCommodityCodes.addon}-known-id`;
    const input: TokenPlanAddonsResult = {
      parent: null,
      items: [
        {
          addonId: id,
          status: 'active',
          startAt: null,
          endAt: null,
          totalCredits: '100',
          remainingCredits: '90',
          remainingPct: 90,
        },
      ],
      pagination: { page: 2, pageSize: 10, totalCount: 11, hasMore: false },
      completeness: 'complete',
      diagnostics: [],
      exitCode: 0,
    };
    const before = structuredClone(input);
    const spec = tokenPlanAddonSpec(buildTokenPlanAddonsViewModel(input, 'team'));
    expect(commercialOutputLines(spec, 500).join('\n')).toContain(
      `Add-on ID prefix: ${site.features.tokenPlanCommodityCodes.addon}-`,
    );
    const narrow = commercialOutputLines(spec, 40).join('\n');
    expect(narrow.replace(/\s/g, '')).toContain(id);
    expect(narrow).toContain('Item 11');
    expect(input).toEqual(before);
    input.items![0].addonId = 'unverified-prefix-known-id';
    expect(buildTokenPlanAddonsViewModel(input, 'team').tableIdPrefix).toBeNull();
  });
});
