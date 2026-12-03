import type {
  BillingPaygBreakdown,
  BillingPaygDayItem,
  BillingPaygGranularity,
  BillingPaygOptions,
} from '../../types/billing-payg.js';
import { formatPaginationSummary } from '../pagination.js';
import {
  BILLING_PAYG_SERVICE_ALIASES,
  BILLING_PAYG_SERVICE_NAMES,
} from '../../types/billing-payg.js';

export interface BillingPaygBreakdownViewModel {
  data: BillingPaygBreakdown;
  granularity: BillingPaygGranularity;
  title: string;
  period: string;
  region: string;
  filters: string;
  headers: string[];
  rows: string[][];
  footer: string;
  emptyMessage: string;
  notes: string[];
}

function display(value: unknown): string {
  return value == null || value === '' ? '—' : String(value);
}
function money(value: string | null, currency: string | null): string {
  return value == null ? '—' : `${value}${currency ? ` ${currency}` : ''}`;
}

export function buildBillingPaygBreakdownViewModel(
  data: BillingPaygBreakdown,
  granularity: BillingPaygGranularity,
  options: Pick<
    BillingPaygOptions,
    'service' | 'model' | 'apiKeyId' | 'workspaceId' | 'feeType' | 'productionStep'
  > = {},
): BillingPaygBreakdownViewModel {
  const daily = granularity === 'day';
  const filters =
    (['service', 'model', 'apiKeyId', 'workspaceId', 'feeType', 'productionStep'] as const)
      .filter((key) => options[key] !== undefined)
      .map((key) => {
        const value = options[key];
        return `${key}=${Array.isArray(value) ? `[${value.join(', ')}]` : value}`;
      })
      .join(', ') || 'none';
  const rows = data.items.map((item) => {
    if (!daily)
      return [
        display(item.billingMonth),
        display(item.model),
        display(item.pretaxPayableAmount),
        display(item.taxAmount),
        display(item.payableAmount),
        display(item.currency),
      ];
    const row = item as BillingPaygDayItem;
    const usage =
      row.feeType === 'WipeZero' || row.feeType === 'TaxFee'
        ? ''
        : row.usageQuantity === null
          ? '—'
          : `${row.usageQuantity}${row.usageUnit ? ` ${row.usageUnit}` : ''}`;
    return [
      display(row.billDate),
      display(
        row.serviceDisplayName ??
          BILLING_PAYG_SERVICE_NAMES.get(row) ??
          BILLING_PAYG_SERVICE_ALIASES.get(row.serviceName ?? '') ??
          row.serviceName,
      ),
      display(row.model),
      display(row.usageType),
      display(row.tokenTypeName ?? row.tokenType),
      usage,
      money(row.pretaxPayableAmount, row.currency),
      display(
        row.workspaceDisplayName === undefined
          ? row.workspaceName
          : row.workspaceDisplayName?.trim(),
      ),
      display(row.apiKeyDescription),
      display(row.apiKeyId),
      display(row.feeTypeName === undefined ? row.feeType : row.feeTypeName?.trim()),
      display(row.region),
      money(row.payableAmount, row.currency),
    ];
  });
  return {
    data,
    granularity,
    title: daily ? 'DAILY PAYG DETAILS' : 'MONTHLY PAYG BILLS',
    period: `Period: ${data.period.from} → ${data.period.to}`,
    region: `Region: ${display(data.region)}`,
    filters: `Filters: ${filters}`,
    headers: daily
      ? [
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
        ]
      : ['Month', 'Model', 'Pretax Payable Amount', 'Tax Amount', 'Payable Amount', 'Currency'],
    rows,
    footer: formatPaginationSummary({ ...data.pagination, itemCount: data.items.length }),
    emptyMessage:
      data.pagination.totalCount === 0
        ? 'No billing items matched the selected filters.'
        : 'No billing items on the requested page.',
    notes: [
      ...(data.diagnostics?.some((item) => item.errorCode === 'AMOUNT_RECONCILIATION')
        ? ['The price breakdown does not add up to the pretax amount. Use the pretax amount shown.']
        : []),
      ...(data.diagnostics?.some((item) => item.errorCode === 'TAX_ATTRIBUTION_UNVERIFIED')
        ? [
            daily
              ? 'Table amounts exclude tax. Payable Amount including tax is unavailable per item.'
              : 'Pretax and tax amounts are listed separately.',
          ]
        : []),
    ],
  };
}
