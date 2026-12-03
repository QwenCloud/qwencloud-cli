import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../../src/api/api-client.js';
import { getBillingOverview } from '../../../src/services/billing-account.js';
import { buildBillingOverviewViewModel } from '../../../src/view-models/billing/overview.js';
import { buildBillingTotalDueViewModel } from '../../../src/view-models/billing/total-due.js';
import { buildBillingPaygBreakdownViewModel } from '../../../src/view-models/billing/payg-breakdown.js';
import type { BillingOverview } from '../../../src/types/billing-account.js';
import type { BillingPaygBreakdown, BillingPaygDayItem } from '../../../src/types/billing-payg.js';
import { CliError } from '../../../src/utils/errors.js';

function overviewCycle(month = '202611', currency: unknown = 'USD', amount: unknown = '10.00') {
  return {
    BillingCycle: month,
    Currency: currency,
    TotalPricePostTaxFee: amount,
    TotalPriceSettleFee: '9.00',
    TotalPriceTaxFee: '1.00',
  };
}

async function queriedOverview(
  subscription: unknown,
  total: unknown = { Data: [overviewCycle()] },
  payg: unknown = { Data: [overviewCycle()] },
) {
  const callFlatApi = vi.fn(
    async ({ action, params }: { action: string; params?: Record<string, unknown> }) => {
      if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: '2688801000001' } };
      const response =
        params?.ChargeType === '' ? total : params?.ChargeType === 'prepaid' ? subscription : payg;
      if (response instanceof Error) throw response;
      return response;
    },
  );
  return getBillingOverview({ callFlatApi } as unknown as ApiClient, {
    from: '2026-10',
    to: '2026-11',
    chargeType: 'all',
  });
}

function overviewValue(
  vm: ReturnType<typeof buildBillingOverviewViewModel>,
  header: string,
  month = '2026-11',
  currency = 'USD',
) {
  const row = vm.rows.find(
    (values) => values[0] === month && values[vm.headers.indexOf('Currency')] === currency,
  );
  expect(row).toBeDefined();
  return row?.[vm.headers.indexOf(header)];
}

const overview: BillingOverview = {
  period: { from: '2026-11', to: '2026-11' },
  cycles: [
    {
      billingMonth: '2026-11',
      currency: 'USD',
      paygAmount: '1.10',
      subscriptionAmount: '2.20',
      totalAmount: '3.30',
      pretaxPayableAmount: '3.00',
      taxAmount: '0.30',
    },
  ],
};
const item: BillingPaygDayItem = {
  billItemId: 'mock-full-bill-id-12345678901234567890',
  billingMonth: '2026-11',
  billDate: '2026-11-01',
  model: 'qwen-plus',
  tokenType: 'input',
  usageQuantity: 100,
  usageUnit: 'tokens',
  workspaceName: 'Mock workspace',
  apiKeyDescription: 'Mock key description',
  apiKeyId: 'mock-key-001',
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
function payg(): BillingPaygBreakdown {
  return {
    period: { from: '2026-11-01', to: '2026-11-05' },
    items: [item],
    pagination: { page: 1, pageSize: 20, totalCount: 1, hasMore: false },
    collectionCompleteness: 'complete',
  };
}
describe('International billing presentation', () => {
  it.each([
    { name: 'empty array', response: { Data: [] } },
    { name: 'documented no-data response', response: { Success: true, Code: 'OPENAPI_NO_DATA' } },
    {
      name: 'documented no-data exception',
      response: new CliError({ code: 'OPENAPI_NO_DATA', message: 'No bill data', exitCode: 1 }),
    },
    {
      name: 'valid records only in another month',
      response: { Data: [overviewCycle('202610', 'EUR')] },
    },
  ])('shows a confirmed absent subscription as zero: $name', async ({ response }) => {
    const data = await queriedOverview(response);
    const before = JSON.stringify(data);
    const vm = buildBillingOverviewViewModel(data, 'all');
    expect(overviewValue(vm, 'Subscription')).toBe('0.00');
    expect(overviewValue(vm, 'Total')).toBe('10.00');
    expect(data.cycles.find((row) => row.billingMonth === '2026-11')).toMatchObject({
      subscriptionAmount: null,
      pretaxPayableAmount: '9.00',
      taxAmount: '1.00',
    });
    if (data.cycles.length === 1) {
      expect(vm.notes).toEqual(buildBillingOverviewViewModel(overview, 'all').notes);
    } else {
      expect(overviewValue(vm, 'Total', '2026-10', 'EUR')).toBe('—');
      expect(vm.notes).not.toEqual(buildBillingOverviewViewModel(overview, 'all').notes);
    }
    expect(JSON.stringify(data)).toBe(before);
    expect(data.cycles.map((row) => row.billingMonth)).not.toContain('2026-09');
  });

  it.each([
    { name: 'request failure', response: new Error('Mock subscription unavailable') },
    {
      name: 'explicit uppercase no-data failure',
      response: { Success: false, Code: 'OPENAPI_NO_DATA' },
    },
    {
      name: 'explicit lowercase no-data failure',
      response: { success: false, code: 'OPENAPI_NO_DATA' },
    },
    { name: 'invalid month identity', response: { Data: [overviewCycle('202613')] } },
    { name: 'invalid currency identity', response: { Data: [overviewCycle('202610', '')] } },
    { name: 'bad amount', response: { Data: [overviewCycle('202611', 'USD', 'bad')] } },
    {
      name: 'conflicting duplicate amount',
      response: { Data: [overviewCycle(), overviewCycle('202611', 'USD', '11.00')] },
    },
    {
      name: 'same-month record in another currency',
      response: { Data: [overviewCycle('202611', 'EUR')] },
    },
  ])('keeps the subscription unknown when absence is unverified: $name', async ({ response }) => {
    const data = await queriedOverview(response);
    const vm = buildBillingOverviewViewModel(data, 'all');
    expect(overviewValue(vm, 'Subscription')).toBe('—');
    expect(data.cycles.find((row) => row.currency === 'USD')).toMatchObject({
      subscriptionAmount: null,
      totalAmount: '10.00',
    });
    expect(vm.notes).not.toEqual(buildBillingOverviewViewModel(overview, 'all').notes);
    expect(data.diagnostics?.length).toBeGreaterThan(0);
  });

  it('shows a confirmed absent PAYG category as zero without altering its public null', async () => {
    const data = await queriedOverview({ Data: [overviewCycle()] }, undefined, { Data: [] });
    const vm = buildBillingOverviewViewModel(data, 'all');
    expect(overviewValue(vm, 'PAYG')).toBe('0.00');
    expect(overviewValue(vm, 'Subscription')).toBe('10.00');
    expect(data.cycles[0]).toMatchObject({ paygAmount: null, totalAmount: '10.00' });
    expect(vm.notes).toEqual(buildBillingOverviewViewModel(overview, 'all').notes);
  });

  it.each([
    { name: 'request failure', response: new Error('Mock PAYG unavailable') },
    {
      name: 'same-month record in another currency',
      response: { Data: [overviewCycle('202611', 'EUR')] },
    },
    { name: 'bad amount', response: { Data: [overviewCycle('202611', 'USD', 'bad')] } },
  ])('keeps PAYG unknown when absence is unverified: $name', async ({ response }) => {
    const data = await queriedOverview({ Data: [overviewCycle()] }, undefined, response);
    const vm = buildBillingOverviewViewModel(data, 'all');
    expect(overviewValue(vm, 'PAYG')).toBe('—');
    expect(data.cycles.find((row) => row.currency === 'USD')).toMatchObject({ paygAmount: null });
    expect(vm.notes).not.toEqual(buildBillingOverviewViewModel(overview, 'all').notes);
  });

  it('keeps unknown totals and taxes when a successful split is the only existing bill row', async () => {
    const data = await queriedOverview({ Data: [] }, new Error('Mock total unavailable'));
    const vm = buildBillingOverviewViewModel(data, 'all');
    expect(overviewValue(vm, 'Subscription')).toBe('0.00');
    expect(overviewValue(vm, 'Total')).toBe('—');
    expect(overviewValue(vm, 'All charges: Pretax')).toBe('—');
    expect(overviewValue(vm, 'All charges: Tax')).toBe('—');
    expect(vm.notes).not.toEqual(buildBillingOverviewViewModel(overview, 'all').notes);
    expect(data.cycles[0]).toMatchObject({
      subscriptionAmount: null,
      totalAmount: null,
      pretaxPayableAmount: null,
      taxAmount: null,
    });
  });

  it('keeps legacy unknown amounts unknown when no successful-query evidence accompanies the DTO', () => {
    const data: BillingOverview = {
      ...overview,
      cycles: [{ ...overview.cycles[0]!, subscriptionAmount: null }],
    };
    expect(overviewValue(buildBillingOverviewViewModel(data, 'all'), 'Subscription')).toBe('—');
  });

  it('uses serialized workspace display names, keeps explicit unknowns and supports legacy DTOs', () => {
    const source = {
      ...payg(),
      items: [
        { ...item, workspaceName: 'mock-us-workspace', workspaceDisplayName: '默认业务空间' },
        { ...item, workspaceName: 'mock-us-workspace', workspaceDisplayName: null },
        { ...item, workspaceName: 'mock-us-workspace', workspaceDisplayName: '' },
        { ...item, workspaceName: 'mock-us-workspace', workspaceDisplayName: ' ' },
        { ...item, workspaceName: 'Legacy workspace name' },
      ],
    };
    const serialized = JSON.stringify(source);
    const restored: typeof source = JSON.parse(serialized);
    const vm = buildBillingPaygBreakdownViewModel(restored, 'day');
    expect(vm.rows.map((row) => row[7])).toEqual([
      '默认业务空间',
      '—',
      '—',
      '—',
      'Legacy workspace name',
    ]);
    expect(vm.data).toBe(restored);
    expect(vm.data.items[0]).toMatchObject({
      workspaceName: 'mock-us-workspace',
      workspaceDisplayName: '默认业务空间',
    });
    expect(JSON.stringify(restored)).toBe(serialized);
  });

  it('uses serialized fee names, preserves explicit unknowns and only falls back for legacy DTOs', () => {
    const source = {
      ...payg(),
      items: [
        { ...item, feeType: 'Usage', feeTypeName: 'Usage charges' },
        { ...item, feeType: 'Usage', feeTypeName: null },
        { ...item, feeType: 'Usage', feeTypeName: '' },
        { ...item, feeType: 'Usage', feeTypeName: ' ' },
        { ...item, feeType: 'LegacyFee' },
        { ...item, feeType: 'Usage', feeTypeName: 'TaxFee' },
      ],
    };
    const serialized = JSON.stringify(source);
    const restored: typeof source = JSON.parse(serialized);
    const vm = buildBillingPaygBreakdownViewModel(restored, 'day');
    expect(vm.rows.map((row) => row[10])).toEqual([
      'Usage charges',
      '—',
      '—',
      '—',
      'LegacyFee',
      'TaxFee',
    ]);
    expect(vm.rows[5]?.[5]).toBe('100 tokens');
    expect(vm.data).toBe(restored);
    expect(vm.data.items[0]).toMatchObject({ feeType: 'Usage', feeTypeName: 'Usage charges' });
    expect(JSON.stringify(restored)).toBe(serialized);
  });

  it('uses serialized daily display names without WeakMap state and preserves the raw JSON names', () => {
    const source = {
      ...payg(),
      items: [
        { ...item, serviceName: 'Raw prefix', serviceDisplayName: 'Foundation Model Inference' },
        { ...item, serviceName: 'Unknown service', serviceDisplayName: null },
      ],
    };
    const serialized = JSON.stringify(source);
    const restored: typeof source = JSON.parse(serialized);
    const vm = buildBillingPaygBreakdownViewModel(restored, 'day');
    expect(vm.rows.map((row) => row[1])).toEqual(['Foundation Model Inference', 'Unknown service']);
    expect(vm.data).toBe(restored);
    expect(vm.data.items[0]).toMatchObject({
      serviceName: 'Raw prefix',
      serviceDisplayName: 'Foundation Model Inference',
    });
    expect(JSON.stringify(restored)).toBe(serialized);
  });

  it('labels selected overview taxes without implying unrelated charges', () => {
    const vm = buildBillingOverviewViewModel(overview, 'payg');
    expect(vm.chargeType).toBe('payg');
    expect(vm.headers).toEqual(['Month', 'PAYG', 'Pretax', 'Tax', 'Currency']);
    const paygColumn = vm.headers.indexOf('PAYG');
    expect(paygColumn).toBeGreaterThanOrEqual(0);
    expect(vm.rows[0]?.[paygColumn]).toContain('1.10');
    expect(JSON.stringify(vm.rows)).toContain('3.00');
    expect(JSON.stringify(vm.rows)).toContain('0.30');
  });
  it('confirms no debt only for fully known zero balances', () => {
    expect(
      buildBillingTotalDueViewModel({ balances: [{ currency: 'USD', unpaidAmount: '0.00' }] })
        .noDebt,
    ).toBe(true);
    expect(
      buildBillingTotalDueViewModel({ balances: [{ currency: 'USD', unpaidAmount: null }] }).noDebt,
    ).toBe(false);
    expect(
      buildBillingTotalDueViewModel({ balances: [{ currency: 'USD', unpaidAmount: '0.01' }] })
        .noDebt,
    ).toBe(false);
    expect(buildBillingTotalDueViewModel({ balances: [] }).noDebt).toBe(false);
  });
  it('omits Bill Item from daily presentation while preserving the full source identifier', () => {
    const vm = buildBillingPaygBreakdownViewModel(payg(), 'day');
    expect(vm.headers).toEqual([
      'Bill Date',
      'Service',
      'Model',
      'Usage Type',
      'Token Type',
      'Usage',
      'Pretax',
      'Workspace Name',
      'API Key Description',
      'API Key ID',
      'Fee Type',
      'Region',
      'Payable Amount',
    ]);
    expect(vm.rows[0]?.slice(0, 5)).toEqual(['2026-11-01', '—', 'qwen-plus', '—', 'input']);
    expect(JSON.stringify(vm.rows)).not.toContain(item.billItemId);
    expect(vm.data.items[0]).toHaveProperty('billItemId', item.billItemId);
    expect(JSON.stringify(vm.rows)).not.toContain('…');
  });

  it('keeps monthly tax and payable values under the explicit amount headers', () => {
    const data = payg();
    data.items = [
      { ...item, pretaxPayableAmount: '-1.123456789012', taxAmount: '0.00', payableAmount: null },
    ];
    const before = structuredClone(data);
    const vm = buildBillingPaygBreakdownViewModel(data, 'month');
    expect(vm.headers).toEqual([
      'Month',
      'Model',
      'Pretax Payable Amount',
      'Tax Amount',
      'Payable Amount',
      'Currency',
    ]);
    expect(vm.rows).toEqual([['2026-11', 'qwen-plus', '-1.123456789012', '0.00', '—', 'USD']]);
    expect(vm.data).toBe(data);
    expect(data).toEqual(before);
  });

  it.each(['month', 'day'] as const)(
    'explains the %s amount scope while preserving tax diagnostics and JSON fields',
    (granularity) => {
      const data = payg();
      data.items = [{ ...item, taxAmount: '0.30', payableAmount: '1.50' }];
      data.diagnostics = [
        {
          api: 'MaasListConsumeSummary',
          errorCode: 'TAX_ATTRIBUTION_UNVERIFIED',
          errorMessage: 'Independent tax rows are retained.',
        },
      ];
      const before = structuredClone(data);
      const vm = buildBillingPaygBreakdownViewModel(data, granularity);
      expect(vm.notes).toEqual([
        granularity === 'day'
          ? 'Table amounts exclude tax. Payable Amount including tax is unavailable per item.'
          : 'Pretax and tax amounts are listed separately.',
      ]);
      if (granularity === 'day') {
        expect(vm.rows).toEqual([
          [
            '2026-11-01',
            '—',
            'qwen-plus',
            '—',
            'input',
            '100 tokens',
            '1.20 USD',
            'Mock workspace',
            'Mock key description',
            'mock-key-001',
            'LLM Token Consumption',
            'ap-southeast-1',
            '1.50 USD',
          ],
        ]);
      }
      expect(vm.data).toBe(data);
      expect(data).toEqual(before);
    },
  );
});
