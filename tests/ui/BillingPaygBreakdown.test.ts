import stripAnsi from 'strip-ansi';
import { describe, expect, it } from 'vitest';
import { billingPaygPageLines, buildBillingPaygRows } from '../../src/ui/BillingPaygBreakdown.js';
import { buildBillingPaygBreakdownViewModel } from '../../src/view-models/billing/payg-breakdown.js';
import type { BillingPaygBreakdown, BillingPaygDayItem } from '../../src/types/billing-payg.js';
import { billingPaygSpec } from '../../src/ui/billingCommercial.js';
import { commercialOutputLines } from '../../src/ui/commercialOutput.js';

const item: BillingPaygDayItem = {
  billItemId: 'mock-full-bill-identifier-123456789012345678901234567890',
  billingMonth: '2026-11',
  billDate: '2026-11-01',
  model: 'qwen-plus',
  tokenType: 'input',
  usageQuantity: 100,
  usageUnit: 'tokens',
  workspaceName: 'Mock workspace',
  apiKeyDescription: 'Mock key description',
  apiKeyId: 'mock-full-key-identifier-12345678901234567890',
  feeType: 'LLM Token Consumption',
  contextLength: null,
  thinkingEnable: false,
  inferenceType: null,
  jobName: null,
  productionSteps: 'Deployment',
  region: 'ap-southeast-1',
  listPrice: '1.50',
  subscriptionDeduction: '0.10',
  discountAmount: '0.10',
  couponAmount: '0.10',
  pretaxPayableAmount: '1.20',
  taxAmount: null,
  payableAmount: null,
  currency: 'USD',
};
const snapshot: BillingPaygBreakdown = {
  period: { from: '2026-11-01', to: '2026-11-05' },
  items: [item],
  pagination: { page: 1, pageSize: 1, totalCount: 1, hasMore: false },
  collectionCompleteness: 'complete',
};

describe('PAYG page rendering helpers', () => {
  it.each(['day', 'month'] as const)(
    'renders %s totals visibility after pagination in both static layouts',
    (granularity) => {
      const vm = buildBillingPaygBreakdownViewModel(
        {
          ...snapshot,
          diagnostics: [
            {
              api: 'MaasListConsumeSummary',
              errorCode: 'TAX_ATTRIBUTION_UNVERIFIED',
              errorMessage: 'Tax allocation is unknown.',
            },
          ],
        },
        granularity,
      );
      const original = structuredClone(vm);
      const spec = billingPaygSpec(vm);
      expect(spec.after).toBeUndefined();
      expect(spec.totals).toBeUndefined();
      for (const width of [40, 320]) {
        const text = commercialOutputLines(spec, width).join('\n');
        const styled = stripAnsi(commercialOutputLines(spec, width, true).join('\n'));
        expect(styled.split('\n').map((line) => line.trimEnd())).toEqual(
          text.split('\n').map((line) => line.trimEnd()),
        );
        expect(text).not.toContain('PRICE BREAKDOWN');
        expect(text).not.toContain('Filtered totals');
        if (granularity === 'day') {
          expect(text).toContain('CHARGE ITEM DETAILS');
        }
        expect(text.replace(/\s+/g, '')).toContain('1.20');
        expect(text).toContain('—');
      }
      expect(vm).toEqual(original);
    },
  );
  it('maps current view-model cells to their stable column-index keys', () => {
    const vm = buildBillingPaygBreakdownViewModel(snapshot, 'day');
    const rows = buildBillingPaygRows(vm);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!)).toEqual(vm.headers.map((_, index) => String(index)));
    expect(rows[0]).toMatchObject({
      '0': '2026-11-01',
      '2': 'qwen-plus',
      '4': 'input',
      '6': '1.20 USD',
      '8': 'Mock key description',
      '9': item.apiKeyId,
      '10': 'LLM Token Consumption',
      '11': 'ap-southeast-1',
      '12': '—',
    });
    expect(Object.values(rows[0]!)).toEqual(vm.rows[0]);
  });

  it('reflows the same cached rows across narrow and wide widths without truncating identifiers', () => {
    const vm = buildBillingPaygBreakdownViewModel(snapshot, 'day');
    const viewBefore = structuredClone(vm);
    const rows = buildBillingPaygRows(vm);
    const before = structuredClone(rows);
    const columns = vm.headers.map((header, index) => ({ key: String(index), header }));
    const narrow = billingPaygPageLines(columns, rows, 32);
    expect(narrow).toBeDefined();
    const visible = narrow!.map((line) => stripAnsi(line));
    expect(visible.join(' ')).not.toContain('Bill Item');
    expect(visible.join(' ')).toContain('Pretax');
    expect(visible.join(' ')).not.toContain('Tax');
    expect(visible.join(' ')).toContain('Payable Amount: —');
    expect(visible.join('').replace(/\s+/g, '')).not.toContain(item.billItemId);
    expect(visible.join('').replace(/\s+/g, '')).toContain(item.apiKeyId!);
    expect(visible.join('')).not.toContain('…');
    expect(visible.every((line) => line.length <= 32)).toBe(true);
    expect(billingPaygPageLines(columns, rows, 1024)).toBeUndefined();
    expect(rows).toEqual(before);
    expect(vm).toEqual(viewBefore);
  });
});
