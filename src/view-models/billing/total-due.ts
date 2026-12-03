import type { BillingTotalDue } from '../../types/billing-account.js';

export interface BillingTotalDueViewModel {
  rows: string[][];
  noDebt: boolean;
  notes: string[];
}

export const TOTAL_DUE_EXPLANATION = 'Cumulative Amount Due to Date';

export function buildBillingTotalDueViewModel(data: BillingTotalDue): BillingTotalDueViewModel {
  return {
    rows: data.balances.map((item) => [item.unpaidAmount ?? '—', item.currency ?? '—']),
    noDebt:
      data.balances.length > 0 &&
      data.balances.every((item) => item.unpaidAmount === '0.00' && item.currency !== null),
    notes: [
      TOTAL_DUE_EXPLANATION,
      ...data.balances
        .filter((item) => item.unpaidAmount === '0.00' && item.currency !== null)
        .map((item) => `0.00 ${item.currency}, no outstanding amount for this currency group.`),
      ...(data.diagnostics ?? []).map((item) => item.errorMessage),
    ],
  };
}
