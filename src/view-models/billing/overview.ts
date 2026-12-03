import type { BillingOverview, BillingOverviewOptions } from '../../types/billing-account.js';

export interface BillingOverviewViewModel {
  period: string;
  chargeType: string;
  headers: string[];
  rows: string[][];
  notes: string[];
}

export function buildBillingOverviewViewModel(
  data: BillingOverview,
  chargeType: BillingOverviewOptions['chargeType'],
): BillingOverviewViewModel {
  const amounts =
    chargeType === 'all'
      ? ([
          ['PAYG', 'paygAmount'],
          ['Subscription', 'subscriptionAmount'],
          ['Total', 'totalAmount'],
        ] as const)
      : chargeType === 'payg'
        ? ([['PAYG', 'paygAmount']] as const)
        : ([['Subscription', 'subscriptionAmount']] as const);
  return {
    period: `${data.period.from} → ${data.period.to}`,
    chargeType,
    headers: [
      'Month',
      ...amounts.map(([label]) => label),
      chargeType === 'all' ? 'All charges: Pretax' : 'Pretax',
      chargeType === 'all' ? 'All charges: Tax' : 'Tax',
      'Currency',
    ],
    rows: data.cycles.map((row) => [
      row.billingMonth,
      ...amounts.map(([, key]) => {
        if (row[key] !== null) return row[key] ?? '—';
        const type =
          key === 'paygAmount' ? 'payg' : key === 'subscriptionAmount' ? 'subscription' : null;
        return type && row.emptyChargeTypes?.includes(type) ? '0.00' : '—';
      }),
      row.pretaxPayableAmount ?? '—',
      row.taxAmount ?? '—',
      row.currency ?? '—',
    ]),
    notes: [
      ...new Set(
        (data.displayDiagnostics ?? data.diagnostics ?? []).map(
          (item) =>
            (
              ({
                INCOMPLETE_AMOUNT: 'Some billed amounts could not be verified.',
                INVALID_CYCLE_IDENTITY: 'Some billing records have an invalid month or currency.',
                CONFLICTING_AMOUNT:
                  'Conflicting billed amounts were returned for the same month and currency.',
                SUMMARY_AMOUNT_MISMATCH:
                  'The PAYG and subscription amounts do not add up to the billed total.',
                NETWORK_ERROR: 'Some billing information could not be retrieved. Try again later.',
                AUTH_REQUIRED:
                  'Some billing information could not be retrieved. Sign in again to retry.',
              }) as Record<string, string>
            )[item.errorCode] ?? 'Some billing information could not be verified.',
        ),
      ),
    ],
  };
}

export function formatBillingOverviewJson(
  data: BillingOverview,
  chargeType: BillingOverviewOptions['chargeType'],
) {
  return {
    period: data.period,
    ...(data.diagnostics ? { diagnostics: data.diagnostics } : {}),
    chargeType,
    cycles: data.cycles.map((row) => ({
      billingMonth: row.billingMonth,
      currency: row.currency,
      pretaxPayableAmount: row.pretaxPayableAmount,
      taxAmount: row.taxAmount,
      ...(chargeType !== 'subscription' ? { paygAmount: row.paygAmount } : {}),
      ...(chargeType !== 'payg' ? { subscriptionAmount: row.subscriptionAmount } : {}),
      ...(chargeType === 'all' ? { totalAmount: row.totalAmount } : {}),
    })),
  };
}
