import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import {
  buildSubscriptionOrdersViewModel,
  formatSubscriptionOrdersJson,
} from '../../../src/view-models/subscription/orders.js';
import {
  buildSubscriptionOrdersRows,
  subscriptionOrderPageLines,
  subscriptionOrderSpec,
} from '../../../src/ui/SubscriptionOrders.js';
import { commercialOutputLines } from '../../../src/ui/commercialOutput.js';
import { visibleWidth } from '../../../src/ui/textWrap.js';
import type { SubscriptionOrder, SubscriptionOrders } from '../../../src/types/subscription.js';

function data(overrides: Partial<SubscriptionOrder> = {}): SubscriptionOrders {
  return {
    orders: [
      {
        orderId: 'mock-complete-order-id-123456789012345678901234567890',
        orderType: 'BUY',
        orderTime: '2026-10-01T10:00:00+08:00',
        amount: '99.00',
        currency: 'USD',
        status: 'PAID',
        subscriptionName: 'Individual Token Plan',
        planOrSeatName: 'Pro',
        transactionType: 'purchase',
        billingTerm: 'monthly',
        createdAt: '2026-10-01T10:00:00+08:00',
        paidAt: '2026-10-01T10:01:00+08:00',
        paymentStatus: 'paid',
        listPrice: '120.00',
        discountAmount: '10.00',
        couponAmount: '1.70',
        pretaxPayableAmount: '100.20',
        taxAmount: '8.10',
        payableAmount: '108.30',
        paymentCurrency: 'USD',
        ...overrides,
      },
    ],
    pagination: { page: 1, pageSize: 20, total: 1, totalCount: 1, hasMore: false },
  };
}
describe('Subscription order public presentation', () => {
  function monetaryOrder(
    listFields: Partial<SubscriptionOrder> = {},
    detailFields: Partial<NonNullable<SubscriptionOrder['detail']>> = {},
  ) {
    return data({
      listPrice: null,
      discountAmount: null,
      couponAmount: null,
      payableAmount: null,
      ...listFields,
      detail: {
        orderId: 'mock-detail',
        orderType: 'BUY',
        orderTime: '2026-11-01T00:00:00Z',
        status: 'PAID',
        amount: '333.00',
        items: [],
        invoiceUrl: null,
        listPrice: '120.00',
        listPriceCurrency: 'EUR',
        discountAmount: '10.00',
        discountAmountCurrency: 'GBP',
        couponAmount: '1.70',
        couponAmountCurrency: 'JPY',
        payableAmount: '444.00',
        ...detailFields,
      },
    });
  }
  const monetaryFields = (source: SubscriptionOrders) =>
    Object.fromEntries(
      buildSubscriptionOrdersViewModel(source).items[0]!.detailFields!.map(({ label, value }) => [
        label,
        value,
      ]),
    );

  it.each([60, 240])(
    'renders supplemental amounts with their source currencies in text and table at width %s',
    (width) => {
      const vm = buildSubscriptionOrdersViewModel(monetaryOrder());
      const text = commercialOutputLines(subscriptionOrderSpec(vm), width);
      const table = subscriptionOrderPageLines(buildSubscriptionOrdersRows(vm), width, 0, vm)!.map(
        stripAnsi,
      );
      for (const output of [text.join('\n'), table.join('\n')]) {
        expect(output).toContain('List Price: 120.00 EUR');
        expect(output).toContain('Discount: 10.00 GBP');
        expect(output).toContain('Coupon: 1.70 JPY');
        expect(output.match(/Payable \(incl\. tax\)/g)).toHaveLength(1);
        expect(output).not.toMatch(/120\.00 USD|10\.00 USD|1\.70 USD|444\.00/);
      }
      expect(text.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(text.join('\n')).toBe(stripAnsi(text.join('\n')));
    },
  );

  it('retains known list zero and exact amounts while supplementing only the unknown item', () => {
    expect(
      monetaryFields(
        monetaryOrder({
          listPrice: '100.123456789012',
          listPriceCurrency: 'USD',
          discountAmount: '0',
          paymentCurrency: 'GBP',
          payableAmount: '108.30',
        }),
      ),
    ).toMatchObject({
      'List Price': '100.123456789012 USD',
      Discount: '0 GBP',
      Coupon: '1.70 JPY',
    });
  });

  it.each([undefined, null])(
    'preserves old or unknown detail currencies %s as bare amounts',
    (currency) => {
      expect(
        monetaryFields(
          monetaryOrder(
            {},
            {
              listPriceCurrency: currency,
              discountAmountCurrency: currency,
              couponAmountCurrency: currency,
            },
          ),
        ),
      ).toMatchObject({ 'List Price': '120.00', Discount: '10.00', Coupon: '1.70' });
    },
  );

  it('does not borrow a detail currency for known list amounts', () => {
    expect(
      monetaryFields(
        monetaryOrder({
          listPrice: '120.00',
          discountAmount: '0',
          listPriceCurrency: null,
          paymentCurrency: null,
        }),
      ),
    ).toMatchObject({
      'List Price': '120.00',
      Discount: '0',
      Coupon: '1.70 JPY',
    });
  });

  it.each([undefined, null, ''])('keeps both missing amount sources %s unknown', (amount) => {
    expect(
      monetaryFields(
        monetaryOrder({}, { listPrice: amount, discountAmount: amount, couponAmount: amount }),
      ),
    ).toMatchObject({
      'List Price': '—',
      Discount: '—',
      Coupon: '—',
    });
  });

  it.each([false, true])('masks supplemental prices for a top-level hidden flag %s', (hidden) => {
    const source = monetaryOrder({ priceHidden: hidden }, { priceHidden: !hidden });
    const vm = buildSubscriptionOrdersViewModel(source);
    for (const output of [
      commercialOutputLines(subscriptionOrderSpec(vm), 240).join('\n'),
      subscriptionOrderPageLines(buildSubscriptionOrdersRows(vm), 60, 0, vm)!
        .map(stripAnsi)
        .join('\n'),
      JSON.stringify(formatSubscriptionOrdersJson(source)),
    ])
      expect(output).not.toMatch(/120\.00|10\.00|1\.70|333\.00|444\.00/);
    expect(monetaryFields(source)).toMatchObject({
      'List Price': '**** USD',
      Discount: '**** USD',
      Coupon: '**** USD',
    });
  });

  it.each([undefined, null, 'USD'])(
    'whitelists optional detail currencies only when provided: %s',
    (currency) => {
      const detail = {
        listPriceCurrency: currency,
        discountAmountCurrency: currency,
        couponAmountCurrency: currency,
        privateCurrency: 'mock-private',
      };
      const json = formatSubscriptionOrdersJson(monetaryOrder({}, detail));
      for (const key of ['listPriceCurrency', 'discountAmountCurrency', 'couponAmountCurrency']) {
        if (currency === undefined) expect(json).not.toHaveProperty(`orders.0.${key}`);
        else expect(json).toHaveProperty(`orders.0.${key}`, currency);
      }
      expect(json).not.toHaveProperty('orders.0.detail');
      expect(json).toHaveProperty('orders.0.payableAmount', null);
      expect(JSON.stringify(json)).not.toContain('mock-private');
    },
  );
  it('keeps two product names independent in JSON and preserves old fields', () => {
    const result = formatSubscriptionOrdersJson(data());
    const rows = result.orders as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({
      subscriptionName: 'Individual Token Plan',
      planOrSeatName: 'Pro',
      orderId: 'mock-complete-order-id-123456789012345678901234567890',
      orderTime: '2026-10-01T10:00:00+08:00',
      payableAmount: '108.30',
      pretaxPayableAmount: '100.20',
      taxAmount: '8.10',
    });
    expect(rows[0]?.amount).toBe('$99');
    expect(rows[0]?.amount).not.toContain('108.30');
  });
  it('keeps product names in separate human fields and retains complete IDs at a narrow width', () => {
    const vm = buildSubscriptionOrdersViewModel(data());
    const rows = buildSubscriptionOrdersRows(vm);
    expect(Object.keys(rows[0]!)).toHaveLength(11);
    expect(rows[0]?.subscriptionName).toBe('Individual Token Plan');
    expect(rows[0]?.planOrSeatName).toBe('Pro');
    const narrow = subscriptionOrderPageLines(rows, 30)!.join('\n');
    expect(narrow.replace(/\s/g, '')).toContain(
      'mock-complete-order-id-123456789012345678901234567890',
    );
    expect(narrow).not.toContain('…');
  });
  it('never exposes hidden legacy or new amounts in JSON', () => {
    const json = formatSubscriptionOrdersJson(
      data({
        amount: null,
        priceHidden: true,
        payableAmount: null,
        pretaxPayableAmount: null,
        taxAmount: null,
        listPrice: null,
        discountAmount: null,
        couponAmount: null,
      }),
    );
    const rows = json.orders as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({
      amount: null,
      payableAmount: null,
      pretaxPayableAmount: null,
      taxAmount: null,
      listPrice: null,
      discountAmount: null,
      couponAmount: null,
      priceHidden: true,
    });
    expect(JSON.stringify(json)).not.toContain('99.00');
    expect(JSON.stringify(json)).not.toContain('108.30');
  });
  it('honors the price-hidden flag in JSON and human rows even if monetary inputs remain populated', () => {
    const source = data({ priceHidden: true });
    const json = formatSubscriptionOrdersJson(source);
    const values = json.orders as Array<Record<string, unknown>>;
    expect(values[0]).toMatchObject({
      amount: null,
      payableAmount: null,
      pretaxPayableAmount: null,
      taxAmount: null,
      listPrice: null,
      discountAmount: null,
      couponAmount: null,
    });
    const human = JSON.stringify(
      buildSubscriptionOrdersRows(buildSubscriptionOrdersViewModel(source)),
    );
    expect(human).not.toContain('99');
    expect(human).not.toContain('108.30');
    expect(human).not.toContain('8.10');
  });
});
