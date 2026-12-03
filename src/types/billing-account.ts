import type { BillingQueryDiagnostic } from './billing-query.js';

export interface BillingOverviewOptions {
  from: string;
  to: string;
  chargeType: 'all' | 'payg' | 'subscription';
  signal?: AbortSignal;
}

export interface BillingOverview {
  period: { from: string; to: string };
  cycles: Array<{
    billingMonth: string;
    currency: string | null;
    paygAmount: string | null;
    subscriptionAmount: string | null;
    totalAmount: string | null;
    pretaxPayableAmount: string | null;
    taxAmount: string | null;
    emptyChargeTypes?: Array<'payg' | 'subscription'>;
  }>;
  diagnostics?: BillingQueryDiagnostic[];
  displayDiagnostics?: BillingQueryDiagnostic[];
}

export interface BillingTotalDue {
  balances: Array<{ unpaidAmount: string | null; currency: string | null }>;
  diagnostics?: BillingQueryDiagnostic[];
}
