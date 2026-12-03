import type {
  BillingLimitViewModel,
  BillingBreakdownViewModel,
  BillingSummaryViewModel,
} from '../../view-models/billing/index.js';
import type { ViewContext } from '../../view-models/billing/shared.js';
import type { ConsumeBreakdownByPeriods } from '../../types/billing-extra.js';
import { formatResponsiveTextTable } from '../format.js';
import { formatMoney } from '../../view-models/billing/shared.js';
import type { BillingOverviewViewModel } from '../../view-models/billing/overview.js';
import type { BillingTotalDueViewModel } from '../../view-models/billing/total-due.js';
import type { BillingPaygBreakdownViewModel } from '../../view-models/billing/payg-breakdown.js';
import type { BillingFeeTypesViewModel } from '../../view-models/billing/filter-options.js';
import { commercialOutputLines, commercialWidth } from '../../ui/commercialOutput.js';
import {
  billingPaygSpec,
  billingOverviewSpec,
  billingTotalDueSpec,
  billingLimitSpec,
  billingFilterSpec,
} from '../../ui/billingCommercial.js';

export function renderTextBillingPaygBreakdown(vm: BillingPaygBreakdownViewModel): void {
  console.log(commercialOutputLines(billingPaygSpec(vm), commercialWidth()).join('\n'));
}

export function renderTextBillingOverview(vm: BillingOverviewViewModel): void {
  console.log(commercialOutputLines(billingOverviewSpec(vm), commercialWidth()).join('\n'));
}

export function renderTextBillingTotalDue(vm: BillingTotalDueViewModel): void {
  console.log(commercialOutputLines(billingTotalDueSpec(vm), commercialWidth()).join('\n'));
}

export function renderTextBillingLimit(vm: BillingLimitViewModel): void {
  console.log(commercialOutputLines(billingLimitSpec(vm), commercialWidth()).join('\n'));
}

export function renderTextBillingFeeTypes(vm: BillingFeeTypesViewModel): void {
  console.log(commercialOutputLines(billingFilterSpec(vm), commercialWidth()).join('\n'));
}

export function renderTextBillingBreakdown(vm: BillingBreakdownViewModel): void {
  const headers = vm.columns.map((c) => c.header);
  const rows = vm.items.map((r) => [r.cells.label, r.cells.amount]);

  console.log(`  Period         ${vm.period}`);
  console.log(`  Charge Type    ${vm.chargeType}`);
  console.log('');
  console.log(formatResponsiveTextTable(headers, rows));
  console.log(`TOTAL: ${vm.total.display}`);
  if (vm.truncationNotice) console.log(`  ${vm.truncationNotice}`);
}

export function renderTextBillingBreakdownByPeriods(
  data: ConsumeBreakdownByPeriods,
  ctx: ViewContext,
): void {
  const groupHeader = data.groupBy === 'api-key' ? 'API Key' : 'Model';
  console.log(`  Date Range     ${data.dateRange.from} \u2192 ${data.dateRange.to}`);
  console.log(`  Granularity    ${data.granularity}`);
  console.log(`  Charge Type    ${data.chargeType}`);
  console.log('');

  for (const slice of data.slices) {
    console.log(`  \u2500\u2500\u2500 ${slice.period} \u2500\u2500\u2500`);
    const headers = [groupHeader, 'Amount'];
    const rows = slice.rows.map((r: { groupLabel: string; amount: string }) => [
      r.groupLabel,
      formatMoney(r.amount, ctx),
    ]);
    console.log(formatResponsiveTextTable(headers, rows));
    console.log(`TOTAL: ${formatMoney(slice.totalAmount, ctx)}`);
    console.log('');
  }
}

export function renderTextBillingSummary(vm: BillingSummaryViewModel): void {
  console.log(`  Cycle          ${vm.cycle}`);
  if (vm.chargeType !== undefined) {
    console.log(`  Charge Type    ${vm.chargeType}`);
  }
  console.log(`  Currency       ${vm.currency}`);
  console.log('');
  for (const f of vm.fields) {
    console.log(`  ${f.label.padEnd(18)}${f.value}`);
  }
}
