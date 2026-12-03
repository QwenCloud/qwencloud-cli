import type { BillingOverviewViewModel } from '../view-models/billing/overview.js';
import type { BillingTotalDueViewModel } from '../view-models/billing/total-due.js';
import type { BillingPaygBreakdownViewModel } from '../view-models/billing/payg-breakdown.js';
import type { BillingFeeTypesViewModel } from '../view-models/billing/filter-options.js';
import type { BillingLimitViewModel } from '../view-models/billing/limit.js';
import { PAYG_LIMIT_NOTE } from '../view-models/billing/limit.js';
import { formatPaginationSummary } from '../view-models/pagination.js';
import { COMMERCIAL_MIN_WIDTHS, type CommercialOutputSpec } from './commercialOutput.js';

export function billingOverviewSpec(vm: BillingOverviewViewModel): CommercialOutputSpec {
  return {
    title: 'BILLING OVERVIEW',
    metadata: [`Period: ${vm.period}`, `Charge type: ${vm.chargeType}`],
    headers: vm.headers,
    rows: vm.rows,
    minWidths: vm.headers.map(
      (header) => ({ Month: 7, PAYG: 8, Subscription: 12, Total: 8, Currency: 8 })[header] ?? 18,
    ),
    emptyMessage: 'No billed consumption found for the selected period.',
    footer: formatPaginationSummary({
      page: 1,
      pageSize: vm.rows.length || 20,
      totalCount: vm.rows.length,
      itemCount: vm.rows.length,
    }),
    wideFooter: `Page 1/1 (${vm.rows.length} items)`,
    notes: vm.notes,
  };
}

export function billingTotalDueSpec(vm: BillingTotalDueViewModel): CommercialOutputSpec {
  return {
    title: 'TOTAL DUE',
    headers: ['Unpaid Amount', 'Currency'],
    rows: vm.rows,
    minWidths: COMMERCIAL_MIN_WIDTHS.totalDue,
    emptyMessage: 'No verified unpaid balances were returned.',
    notes: vm.notes,
  };
}

export function billingPaygSpec(vm: BillingPaygBreakdownViewModel): CommercialOutputSpec {
  const day = vm.granularity === 'day';
  return {
    title: vm.title,
    titleDivider: day ? '=' : undefined,
    bodyTitle: day ? 'CHARGE ITEM DETAILS' : undefined,
    metadata: day ? [vm.period] : [vm.period, vm.region],
    before: day ? [...(vm.filters !== 'Filters: none' ? [vm.filters] : []), ''] : [vm.filters],
    headers: vm.headers,
    rows: vm.rows,
    minWidths: day ? COMMERCIAL_MIN_WIDTHS.paygDay : COMMERCIAL_MIN_WIDTHS.paygMonth,
    itemOffset: (vm.data.pagination.page - 1) * vm.data.pagination.pageSize,
    emptyMessage: vm.emptyMessage,
    footer: vm.footer,
    notes: [...(day ? ['`—` represents null.'] : []), ...vm.notes],
  };
}

export function billingFilterSpec(vm: BillingFeeTypesViewModel): CommercialOutputSpec {
  return {
    title: vm.title,
    headers: vm.headers,
    rows: vm.rows,
    minWidths: COMMERCIAL_MIN_WIDTHS.filterValues,
    emptyMessage: vm.emptyMessage,
    notes: vm.notes,
  };
}

export function billingLimitSpec(vm: BillingLimitViewModel): CommercialOutputSpec {
  return {
    headers: [...vm.fields.map((field) => field.label), 'Currency'],
    rows: [[...vm.fields.map((field) => field.value), vm.currency]],
    minWidths: COMMERCIAL_MIN_WIDTHS.limit,
    notes: [PAYG_LIMIT_NOTE],
  };
}
