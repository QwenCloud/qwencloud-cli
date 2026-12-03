import type {
  SubscriptionOrder,
  SubscriptionOrders,
  SubscriptionDiagnostic,
  OrderCommercialFields,
  OrderDetail,
} from '../../types/subscription.js';
import { CURRENCY_SYMBOL, NA, type ViewContext } from './shared.js';
import { formatAmount } from '../../output/humanize.js';
import { formatPaginationSummary } from '../pagination.js';
import { formatBillingUtcTime } from '../../utils/date.js';

export type OrderStatusColor = 'green' | 'orange' | 'gray';

export interface SubscriptionOrderRowViewModel extends OrderCommercialFields {
  orderId: string;
  /** Lowercase canonical order type. */
  orderType: string;
  orderTypeLabel: string;
  orderTime: string;
  amountDisplay: string;
  amountRaw: string | null;
  /** @deprecated alias for amountDisplay. */
  amount: string;
  currency: string;
  status: string;
  statusLabel: string;
  statusColor: OrderStatusColor;
  detailError: string | null;
  productDisplay: string;
  transactionTypeDisplay: string;
  paymentStatusDisplay: string;
  pretaxPayableAmountDisplay: string;
  taxAmountDisplay: string;
  payableAmountDisplay?: string;
  createdAtDisplay?: string;
  paidAtDisplay?: string;
  planOrSeatNameDisplay?: string;
  detailFields?: { label: string; value: string }[];
}

export interface SubscriptionOrdersColumn {
  key: keyof SubscriptionOrderRowViewModel;
  header: string;
}

export interface SubscriptionOrdersPaginationViewModel {
  page: number;
  pageSize: number;
  total: number;
  totalCount?: number;
  hasMore?: boolean;
}

export interface SubscriptionOrdersViewModel {
  items: SubscriptionOrderRowViewModel[];
  note?: string;
  columns: SubscriptionOrdersColumn[];
  pagination: SubscriptionOrdersPaginationViewModel;
  diagnostics: SubscriptionDiagnostic[];
  diagnosticNote: string | null;
  isEmpty: boolean;
  emptyPlaceholder: string;
  pagingNote: string;
  summaryLine: string;
  /** @deprecated kept for legacy renderers; prefer `pagination.page`. */
  page: number;
  /** @deprecated kept for legacy renderers; prefer `pagination.pageSize`. */
  pageSize: number;
  /** @deprecated kept for legacy renderers; prefer `pagination.total`. */
  totalCount: number;
}

export const TYPE_LABEL: Record<string, string> = {
  buy: 'Purchase',
  purchase: 'Purchase',
  renew: 'Renew',
  upgrade: 'Upgrade',
  downgrade: 'Downgrade',
  remedy: 'Remedy',
  canceled: 'Canceled',
  refund: 'Refund',
  ri_modification: 'RI Modification',
  resize: 'Resize',
  convert: 'Convert',
  exchange: 'Exchange',
  temp_upgrade: 'Temp Upgrade',
  unknown: '—',
};

export const ORDER_STATUS_LABEL: Record<string, string> = {
  PAID: 'Paid',
  UNPAID: 'Unpaid',
  CANCELED: 'Canceled',
};

export const ORDER_STATUS_COLOR: Record<string, OrderStatusColor> = {
  PAID: 'green',
  UNPAID: 'orange',
  CANCELED: 'gray',
};

const COLUMNS: SubscriptionOrdersColumn[] = [
  { key: 'orderId', header: 'Order ID' },
  { key: 'subscriptionName', header: 'Subscription Name' },
  { key: 'planOrSeatName', header: 'Plan/Seat Name' },
  { key: 'transactionTypeDisplay', header: 'Type' },
  { key: 'billingTerm', header: 'Term' },
  { key: 'createdAtDisplay', header: 'Created At' },
  { key: 'paidAtDisplay', header: 'Paid At' },
  { key: 'paymentStatusDisplay', header: 'Status' },
  { key: 'pretaxPayableAmountDisplay', header: 'Pretax' },
  { key: 'taxAmountDisplay', header: 'Tax' },
  { key: 'payableAmountDisplay', header: 'Payable (incl. tax)' },
];

function humanOrderName(value: string | null | undefined, compactAddon = false): string {
  if (!value) return NA;
  if (!compactAddon) return value;
  return value
    .replaceAll('Token Plan Team Edition - Add-On Pack', 'Add-On Pack')
    .replaceAll('Token Plan Personal Edition - Add-On Pack', 'Add-On Pack');
}

function orderDetailFields(
  order: SubscriptionOrder,
): { label: string; value: string }[] | undefined {
  if (order.detail === undefined && !order.detailError) return undefined;
  if (!order.detail) return [{ label: 'Details unavailable', value: order.detailError || NA }];
  const detail = order.detail;
  const hidden = order.priceHidden === true || detail.priceHidden === true;
  const currency = order.paymentCurrency;
  const money = (value: string | null | undefined, code: string | null | undefined) =>
    hidden
      ? `****${code ? ` ${code}` : ''}`
      : value == null || value === ''
        ? NA
        : `${value}${code ? ` ${code}` : ''}`;
  const supplementalMoney = (
    listValue: string | null | undefined,
    listCurrency: string | null | undefined,
    detailValue: string | null | undefined,
    detailCurrency: string | null | undefined,
  ) =>
    hidden || (listValue != null && listValue !== '')
      ? money(listValue, listCurrency)
      : money(detailValue, detailCurrency);
  const fields = [
    {
      label: 'List Price',
      value: supplementalMoney(
        order.listPrice,
        order.listPriceCurrency === undefined ? currency : order.listPriceCurrency,
        detail.listPrice,
        detail.listPriceCurrency,
      ),
    },
    {
      label: 'Discount',
      value: supplementalMoney(
        order.discountAmount,
        currency,
        detail.discountAmount,
        detail.discountAmountCurrency,
      ),
    },
    {
      label: 'Coupon',
      value: supplementalMoney(
        order.couponAmount,
        currency,
        detail.couponAmount,
        detail.couponAmountCurrency,
      ),
    },
  ];
  const seenIds = new Set<string>();
  for (const [index, entry] of (detail.seatEntries ?? []).entries()) {
    const name =
      entry.seatName ??
      { standard: 'Standard Seat', pro: 'Pro Seat', max: 'Max Seat' }[entry.seatType] ??
      entry.seatType;
    fields.push({
      label: `Seat ${index + 1}`,
      value: `${humanOrderName(name)}${entry.quantity === null ? '' : ` ×${entry.quantity}`}`,
    });
    for (const id of entry.instanceIds ?? []) {
      fields.push({ label: 'Instance ID', value: id });
      seenIds.add(id);
    }
  }
  for (const id of detail.instanceIds ?? [])
    if (!seenIds.has(id)) {
      fields.push({ label: 'Instance ID', value: id });
      seenIds.add(id);
    }
  for (const [index, item] of detail.items.entries())
    fields.push({
      label: `Item ${index + 1}`,
      value: `${humanOrderName(item.name)} ×${item.quantity} | ${money(item.amount, order.currency)}`,
    });
  if (detail.invoiceUrl) fields.push({ label: 'Invoice', value: detail.invoiceUrl });
  return fields;
}

export function buildSubscriptionOrdersViewModel(
  data: SubscriptionOrders,
  diagnosticsOrContext: SubscriptionDiagnostic[] | ViewContext = [],
  _ctx?: ViewContext,
): SubscriptionOrdersViewModel {
  const items = data.orders.map(toRow);
  const diagnostics = Array.isArray(diagnosticsOrContext) ? diagnosticsOrContext : [];
  const allDiagnostics = [...(data.diagnostics ?? []), ...diagnostics];
  const { page, pageSize, total } = data.pagination;
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const pagingNote = formatPaginationSummary({
    page,
    pageSize,
    totalCount: total,
    itemCount: items.length,
    hasMore: data.pagination.hasMore,
  });

  return {
    items,
    note: data.note,
    columns: COLUMNS,
    pagination: {
      ...data.pagination,
      totalCount: data.pagination.totalCount ?? total,
      hasMore: data.pagination.hasMore ?? page * pageSize < total,
    },
    diagnostics: allDiagnostics,
    diagnosticNote: allDiagnostics.length
      ? `${allDiagnostics.length} diagnostic(s) — see --format json`
      : null,
    isEmpty: items.length === 0,
    emptyPlaceholder: 'No orders matched the selected filters.',
    pagingNote,
    summaryLine:
      total === 0
        ? 'No orders'
        : `Page ${page} • Showing ${start}–${Math.min(page * pageSize, total)} of ${total}`,
    page,
    pageSize,
    totalCount: total,
  };
}

function toRow(order: SubscriptionOrder): SubscriptionOrderRowViewModel {
  const hidden = order.priceHidden === true || order.detail?.priceHidden === true;
  const amountRaw = order.amount;
  const n = Number(amountRaw);
  const amountDisplay = hidden
    ? `${orderCurrencySymbol(order.currency)}****`
    : Number.isFinite(n)
      ? `${CURRENCY_SYMBOL}${formatAmount(n)}`
      : NA;
  const lcType = (order.orderType ?? '').toLowerCase();
  const rawStatus = (order.status ?? '').toUpperCase();
  return {
    orderId: order.orderId || NA,
    orderType: lcType || 'unknown',
    orderTypeLabel: TYPE_LABEL[lcType] ?? order.orderType ?? NA,
    orderTime: order.orderTime || NA,
    amountDisplay,
    amountRaw,
    amount: amountDisplay,
    currency: order.currency ?? '',
    status: order.status || NA,
    statusLabel: ORDER_STATUS_LABEL[rawStatus] ?? order.status ?? NA,
    statusColor: ORDER_STATUS_COLOR[rawStatus] ?? 'gray',
    detailError: order.detailError ?? null,
    detailFields: orderDetailFields(order),
    planOrSeatNameDisplay: humanOrderName(order.planOrSeatName, true),
    subscriptionName: order.subscriptionName ?? null,
    planOrSeatName: order.planOrSeatName ?? null,
    billingTerm: order.billingTerm ?? null,
    transactionType: order.transactionType ?? null,
    paymentStatus: order.paymentStatus ?? null,
    createdAt: order.createdAt ?? null,
    paidAt: order.paidAt ?? null,
    listPrice: hidden ? null : (order.listPrice ?? null),
    discountAmount: hidden ? null : (order.discountAmount ?? null),
    couponAmount: hidden ? null : (order.couponAmount ?? null),
    payableAmount: hidden ? null : (order.payableAmount ?? null),
    pretaxPayableAmount: hidden ? null : (order.pretaxPayableAmount ?? null),
    taxAmount: hidden ? null : (order.taxAmount ?? null),
    ...(order.listPriceCurrency !== undefined
      ? { listPriceCurrency: order.listPriceCurrency }
      : {}),
    paymentCurrency: order.paymentCurrency ?? null,
    priceHidden: hidden,
    productDisplay:
      [order.subscriptionName, order.planOrSeatName]
        .filter((value) => value != null && value !== '')
        .join(' / ') || NA,
    transactionTypeDisplay:
      order.transactionType === undefined
        ? (TYPE_LABEL[lcType] ?? order.orderType ?? NA)
        : (order.transactionType ?? NA),
    paymentStatusDisplay:
      order.paymentStatus === undefined
        ? (ORDER_STATUS_LABEL[rawStatus] ?? order.status ?? NA)
        : (order.paymentStatus ?? NA),
    pretaxPayableAmountDisplay: exactMoneyDisplay(
      order.pretaxPayableAmount,
      order.paymentCurrency,
      hidden,
    ),
    taxAmountDisplay: exactMoneyDisplay(order.taxAmount, order.paymentCurrency, hidden),
    payableAmountDisplay:
      order.payableAmount === undefined
        ? exactMoneyDisplay(
            amountRaw != null && /^-?\d+(?:\.\d+)?$/.test(amountRaw) ? amountRaw : null,
            order.currency,
            hidden,
          )
        : exactMoneyDisplay(order.payableAmount, order.paymentCurrency, hidden),
    createdAtDisplay:
      order.createdAt === undefined
        ? displayTime(order.orderTime) === NA
          ? order.orderTime || NA
          : displayTime(order.orderTime)
        : displayTime(order.createdAt),
    paidAtDisplay: displayTime(order.paidAt),
  };
}

export function orderCurrencySymbol(currency: string | null | undefined): string {
  return (
    ({ CNY: '¥', JPY: '¥', USD: '$', EUR: '€', GBP: '£' } as Record<string, string>)[
      currency ?? ''
    ] ?? (currency && /^[A-Z]{3}$/.test(currency) ? `${currency} ` : '')
  );
}

function exactMoneyDisplay(
  amount: string | null | undefined,
  currency: string | null | undefined,
  hidden: boolean,
): string {
  if (hidden) return `****${currency ? ` ${currency}` : ''}`;
  return amount == null ? NA : `${amount}${currency ? ` ${currency}` : ''}`;
}

function displayTime(value: string | null | undefined): string {
  return formatBillingUtcTime(value);
}

function orderSupplement(detail: OrderDetail, row: SubscriptionOrderRowViewModel, hidden: boolean) {
  return {
    items: detail.items.map(({ name, quantity, amount }) => ({
      name,
      quantity,
      amount: hidden ? null : amount,
    })),
    invoiceUrl: detail.invoiceUrl,
    ...(detail.instanceIds !== undefined ? { instanceIds: detail.instanceIds } : {}),
    ...(detail.seatEntries !== undefined
      ? {
          seatEntries:
            detail.seatEntries?.map(({ seatType, seatName, quantity, instanceIds }) => ({
              seatType,
              seatName,
              quantity,
              instanceIds,
            })) ?? null,
        }
      : {}),
    ...(detail.discountAmountCurrency !== undefined
      ? {
          discountAmountCurrency:
            row.discountAmount == null ? detail.discountAmountCurrency : row.paymentCurrency,
        }
      : {}),
    ...(detail.couponAmountCurrency !== undefined
      ? {
          couponAmountCurrency:
            row.couponAmount == null ? detail.couponAmountCurrency : row.paymentCurrency,
        }
      : {}),
  };
}

/** Supplement each order through a whitelist, using verified list amounts first. */
export function formatSubscriptionOrdersJson(data: SubscriptionOrders): Record<string, unknown> {
  const vm = buildSubscriptionOrdersViewModel(data);
  return {
    orders: vm.items.map((row, index) => {
      const source = data.orders[index];
      const detail = source.detail;
      const hidden = row.priceHidden === true || detail?.priceHidden === true;
      const listPriceCurrency =
        row.listPrice == null && detail?.listPrice != null
          ? detail.listPriceCurrency
          : row.listPriceCurrency === undefined
            ? detail?.listPriceCurrency
            : row.listPriceCurrency;
      return {
        orderId: row.orderId,
        orderType: row.orderTypeLabel,
        orderTime: row.orderTime,
        amount: hidden ? null : row.amountDisplay,
        currency: row.currency,
        status: row.statusLabel,
        subscriptionName: row.subscriptionName,
        planOrSeatName: row.planOrSeatName,
        transactionType: row.transactionType,
        billingTerm: row.billingTerm,
        createdAt: row.createdAt,
        paidAt: row.paidAt,
        paymentStatus: row.paymentStatus,
        listPrice: hidden ? null : (row.listPrice ?? detail?.listPrice ?? null),
        discountAmount: hidden ? null : (row.discountAmount ?? detail?.discountAmount ?? null),
        couponAmount: hidden ? null : (row.couponAmount ?? detail?.couponAmount ?? null),
        payableAmount: hidden ? null : row.payableAmount,
        pretaxPayableAmount: hidden ? null : row.pretaxPayableAmount,
        taxAmount: hidden ? null : row.taxAmount,
        ...(listPriceCurrency !== undefined ? { listPriceCurrency } : {}),
        paymentCurrency: row.paymentCurrency,
        priceHidden: hidden,
        ...(detail ? orderSupplement(detail, row, hidden) : {}),
        ...(source.detailError !== undefined ? { detailError: row.detailError } : {}),
      };
    }),
    pagination: vm.pagination,
    diagnostics: vm.diagnostics,
    ...(data.note ? { note: data.note } : {}),
  };
}
