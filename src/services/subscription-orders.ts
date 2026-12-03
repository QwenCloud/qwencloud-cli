import type { ApiClient } from '../api/api-client.js';
import type {
  ListOrdersOptions,
  OrderDetail,
  OrderSeatEntry,
  SubscriptionDiagnostic,
  SubscriptionOrder,
  SubscriptionOrders,
} from '../types/subscription.js';
import { site } from '../site.js';
import { CliError } from '../utils/errors.js';
import { GatewayBusinessError } from '../api/request-adapter.js';
import {
  isOrderPriceHidden as priceIsHidden,
  orderLineValues,
} from '../utils/order-price-visibility.js';
import {
  BillingQueryContext,
  loadBillingNbid,
  protocolError,
  queryRecord,
  safeQueryDiagnostic,
  strictAmount,
  strictCurrency,
  subtractQueryAmounts,
} from './billing-query.js';

type RecordValue = Record<string, unknown>;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function identifier(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return text(value);
}

function legacyAmount(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
  if (typeof value === 'string') return value.trim() || '0';
  return '0';
}

function legacyTime(value: unknown): string {
  return typeof value === 'string'
    ? value
    : typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : '';
}

function decoded(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function valueOf(value: unknown): unknown {
  const record = queryRecord(decoded(value));
  return record ? (record.value ?? record.Value ?? record.code ?? record.Code) : decoded(value);
}

function nameOf(value: unknown): string | null {
  const record = queryRecord(decoded(value));
  return text(record?.name ?? record?.Name ?? record?.label) ?? text(valueOf(value));
}

function quantity(value: unknown): number | null {
  const raw = valueOf(value);
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+$/.test(raw))) return null;
  const count = Number(raw);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function isoTime(value: unknown): string | null {
  if (typeof value === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(value))
      return null;
    const calendarDay = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
    if (
      !Number.isFinite(calendarDay.getTime()) ||
      calendarDay.toISOString().slice(0, 10) !== value.slice(0, 10)
    )
      return null;
  }
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value)))
    return null;
  if (
    typeof value === 'string' &&
    (Number(value.slice(11, 13)) > 23 ||
      Number(value.slice(14, 16)) > 59 ||
      Number(value.slice(17, 19)) > 59)
  )
    return null;
  const stamp = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(stamp) && Math.abs(stamp) <= 8.64e15
    ? typeof value === 'string'
      ? value
      : new Date(stamp).toISOString()
    : null;
}

function invalidOrderId(): CliError {
  return new CliError({
    code: 'INVALID_ARGUMENT',
    message: '--order-id is invalid. Use a valid order ID containing 1-19 digits.',
    exitCode: 4,
  });
}

function assertBusiness(raw: unknown, action: string): RecordValue {
  const record = queryRecord(raw);
  if (
    action === 'QueryOrderList' &&
    (record?.Code === 'InvalidOrderId' || record?.code === 'InvalidOrderId')
  )
    throw invalidOrderId();
  if (
    !record ||
    record.Success === false ||
    (record.Code !== undefined &&
      !['200', 'SUCCESS', 'Success', 'OK'].includes(String(record.Code)))
  )
    throw protocolError(`${action} response could not be verified.`);
  return record;
}

function diagnostic(code: string, message: string, api = 'QueryOrderList'): SubscriptionDiagnostic {
  return { api, errorCode: code, errorMessage: message };
}

/** Parse only publicly supported commercial fields; no raw response enters a DTO. */
function commercialFields(
  raw: RecordValue,
  diagnostics: SubscriptionDiagnostic[],
  api = 'QueryOrderList',
  supplemental = false,
): Pick<
  SubscriptionOrder,
  | 'transactionType'
  | 'paymentStatus'
  | 'createdAt'
  | 'paidAt'
  | 'listPrice'
  | 'discountAmount'
  | 'couponAmount'
  | 'payableAmount'
  | 'pretaxPayableAmount'
  | 'taxAmount'
  | 'priceHidden'
  | 'listPriceCurrency'
  | 'paymentCurrency'
> {
  const hidden = priceIsHidden(raw);
  const absent = (value: unknown): boolean =>
    value == null || (typeof value === 'string' && !value.trim());
  const money = (key: string): string | null => {
    const amount = strictAmount(raw[key]);
    if (amount === null && (!absent(raw[key]) || (!hidden && !supplemental)))
      diagnostics.push(diagnostic('INCOMPLETE_FIELDS', `Order ${key} is unknown.`, api));
    return hidden ? null : amount;
  };
  const trade = money('TradeAmount');
  const tax = money('SettTaxAmount');
  const paymentCurrency = strictCurrency(raw.SettCurrency);
  const listPriceCurrency = strictCurrency(raw.Currency) ?? paymentCurrency;
  const type = text(raw.OrderType);
  const status = text(raw.OrderStatus ?? raw.Status);
  if (!paymentCurrency && (!absent(raw.SettCurrency) || (!hidden && !supplemental)))
    diagnostics.push(diagnostic('INCOMPLETE_FIELDS', 'Order settlement currency is unknown.', api));
  return {
    transactionType: type
      ? ({ BUY: 'purchase', RENEW: 'renew', UPGRADE: 'upgrade', REFUND: 'refund' }[type] ?? type)
      : null,
    paymentStatus: status
      ? ({ PAID: 'paid', UNPAID: 'unpaid', CANCELED: 'canceled' }[status] ?? status)
      : null,
    createdAt: isoTime(raw.GmtCreate),
    paidAt: status === 'UNPAID' ? null : isoTime(raw.GmtPay),
    listPrice: money('OriginalAmount'),
    discountAmount: money('DiscountAmount'),
    couponAmount: money('CouponAmount'),
    payableAmount: paymentCurrency ? trade : null,
    pretaxPayableAmount:
      trade !== null && tax !== null && paymentCurrency ? subtractQueryAmounts(trade, tax) : null,
    taxAmount: paymentCurrency ? tax : null,
    priceHidden: hidden,
    ...(listPriceCurrency !== paymentCurrency ? { listPriceCurrency } : {}),
    paymentCurrency,
  };
}

function parseOrder(raw: RecordValue, diagnostics: SubscriptionDiagnostic[]): SubscriptionOrder {
  const orderId = identifier(raw.OrderId);
  if (!orderId) throw protocolError('An order has no stable order identity.');
  const fields = commercialFields(raw, diagnostics);
  const order: SubscriptionOrder = {
    orderId,
    orderType: legacyTime(raw.OrderType),
    orderTime: legacyTime(raw.GmtCreate ?? raw.GmtPay ?? raw.OrderTime),
    amount: fields.priceHidden
      ? null
      : legacyAmount(
          raw.PayAmount ??
            raw.TradeAmount ??
            raw.CashAmount ??
            raw.OriginalAmount ??
            raw.PostTaxAmount ??
            raw.PretaxAmount ??
            raw.Amount,
        ),
    ...(typeof (raw.Currency ?? raw.SettCurrency) === 'string'
      ? { currency: String(raw.Currency ?? raw.SettCurrency) }
      : {}),
    status: legacyTime(raw.OrderStatus ?? raw.Status),
    subscriptionName: text(raw.CommodityName),
    planOrSeatName: null,
    billingTerm: null,
    ...fields,
  };
  const { addon, basePlan } = classifyCommodity(raw);
  return enrichDetail(
    order,
    raw,
    order.orderType === 'REFUND',
    addon,
    basePlan,
    false,
    diagnostics,
  );
}

function classifyCommodity(raw: RecordValue): { addon: boolean; basePlan: boolean } {
  return {
    addon:
      raw.CommodityCode === site.features.tokenPlanCommodityCodes.soloAddon ||
      raw.CommodityCode === site.features.tokenPlanCommodityCodes.addon,
    basePlan: [
      site.features.tokenPlanCommodityCodes.teams,
      site.features.tokenPlanCommodityCodes.soloBuy,
      site.features.tokenPlanCommodityCodes.personal,
    ].includes(String(raw.CommodityCode)),
  };
}

function features(raw: RecordValue): RecordValue {
  return queryRecord(decoded(raw.FeaturesMap)) ?? {};
}

function specifications(raw: RecordValue): unknown {
  const own = decoded(features(raw).TOKEN_PLAN_SUBSCRIPTION_SPEC);
  if (own != null) return own;
  const nested = ['OrderLines', 'ProductPurchases'].flatMap((key) => {
    const value = decoded(key === 'OrderLines' ? orderLineValues(raw[key]) : raw[key]);
    const records = Array.isArray(value) ? value : [value];
    return records.flatMap((value) => {
      const record = queryRecord(value);
      const spec = record ? specifications(record) : null;
      return spec == null ? [] : [spec];
    });
  });
  return nested.length ? nested : undefined;
}

/** Accept both property arrays and keyed specification groups. */
function specificationRecords(value: unknown, groupKey: string): RecordValue[] {
  const parsed = decoded(value);
  if (Array.isArray(parsed)) {
    const properties = parsed
      .map(queryRecord)
      .filter(
        (record): record is RecordValue =>
          record !== null &&
          ['plan_type', 'seat_num', 'subscription_type'].includes(
            String(record.code ?? record.Code),
          ),
      );
    if (properties.length)
      return [
        Object.fromEntries(
          properties.map((record) => [String(record.code ?? record.Code), record]),
        ),
      ];
    return parsed.flatMap((entry) => specificationRecords(entry, groupKey));
  }
  const record = queryRecord(parsed);
  if (!record) return [];
  return record[groupKey] !== undefined
    ? specificationRecords(record[groupKey], groupKey)
    : [record];
}

function seatTypeValue(value: unknown): string | null {
  const record = queryRecord(decoded(value));
  // The property code identifies a field; its value identifies the seat type.
  const raw =
    (record?.code ?? record?.Code) === 'plan_type'
      ? (record?.value ?? record?.Value)
      : valueOf(value);
  return text(raw)?.toLowerCase() ?? null;
}

function seatSpecifications(value: unknown): OrderSeatEntry[] {
  return specificationRecords(value, 'subscription_spec').flatMap((record) => {
    const code = seatTypeValue(record.plan_type);
    if (!code) return [];
    return [
      {
        seatType: code,
        seatName: nameOf(record.plan_type),
        quantity: quantity(record.seat_num),
        instanceIds: null,
      },
    ];
  });
}

function hasIncompleteSeatSpecifications(value: unknown): boolean {
  return specificationRecords(value, 'subscription_spec').some(
    (record) =>
      (Object.hasOwn(record, 'plan_type') || Object.hasOwn(record, 'seat_num')) &&
      (!seatTypeValue(record.plan_type) || quantity(record.seat_num) === null),
  );
}

function individualPlanNames(value: unknown): string[] {
  return [
    ...new Set(
      specificationRecords(value, 'subscription_spec').flatMap((record) => {
        const types = decoded(record.subscription_type);
        const values = Array.isArray(types) ? types : [types];
        return values.flatMap((value) => {
          const name = nameOf(value);
          return name ? [name] : [];
        });
      }),
    ),
  ];
}

function collectInstances(raw: RecordValue): {
  all: string[];
  byType: Map<string, Set<string>>;
  names: Map<string, string>;
} {
  const all = new Set<string>();
  const byType = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  const visit = (input: unknown, inheritedType?: string): void => {
    if (Array.isArray(input)) {
      input.forEach((entry) => visit(entry, inheritedType));
      return;
    }
    const record = queryRecord(input);
    if (!record) return;
    const components = decoded(record.InstanceComponents);
    let componentType = seatTypeValue(queryRecord(components)?.plan_type);
    let componentName = nameOf(queryRecord(components)?.plan_type);
    if (Array.isArray(components)) {
      for (const input of components) {
        const part = queryRecord(input);
        if (
          !part ||
          !['plan_type', 'subscription_spec'].includes(
            String(part.ComponentCode ?? part.Code ?? part.code),
          )
        )
          continue;
        const property = Array.isArray(part.Properties)
          ? part.Properties.map(queryRecord).find(
              (entry) => (entry?.Code ?? entry?.code) === 'plan_type',
            )
          : null;
        const type = seatTypeValue(
          property ??
            ((part.code ?? part.Code) === 'plan_type'
              ? part
              : (part.Value ?? part.value ?? part.ComponentValue)),
        );
        if (type) {
          componentType = type;
          componentName = nameOf(property ?? part);
          break;
        }
      }
    }
    const spec = seatSpecifications(specifications(record));
    const type =
      seatTypeValue(record.plan_type) ??
      componentType ??
      (spec.length === 1 && !hasIncompleteSeatSpecifications(specifications(record))
        ? spec[0].seatType
        : undefined) ??
      inheritedType;
    const ids = [
      record.InstanceId,
      ...(Array.isArray(record.InstanceIds) ? record.InstanceIds : []),
    ]
      .map(identifier)
      .filter((id): id is string => id !== null);
    for (const id of ids) {
      all.add(id);
      if (type) {
        const set = byType.get(type) ?? new Set<string>();
        set.add(id);
        byType.set(type, set);
        const name = componentName ?? spec.find((entry) => entry.seatType === type)?.seatName;
        if (name && !names.has(type)) names.set(type, name);
      }
    }
    for (const key of ['OrderLines', 'ProductPurchases', 'InstanceComponents']) {
      visit(key === 'OrderLines' ? orderLineValues(record[key]) : record[key], type);
    }
  };
  visit(raw);
  return { all: [...all], byType, names };
}

function enrichDetail(
  order: SubscriptionOrder,
  raw: RecordValue,
  refund: boolean,
  addon: boolean,
  basePlan: boolean,
  showDetail: boolean,
  diagnostics: SubscriptionDiagnostic[],
  originalSpec?: unknown,
  api = 'QueryOrderList',
): SubscriptionOrder {
  const spec = specifications(raw);
  let entries = seatSpecifications(spec);
  const incompleteSpec = hasIncompleteSeatSpecifications(spec);
  const instances = collectInstances(raw);
  const typedIds = new Set([...instances.byType.values()].flatMap((ids) => [...ids]));
  // Untyped instances may belong to any specified type, making typed counts incomplete.
  const hasUntypedInstances = typedIds.size > 0 && instances.all.some((id) => !typedIds.has(id));
  if (refund && !entries.length) {
    entries = seatSpecifications(originalSpec).filter((entry) =>
      instances.byType.has(entry.seatType),
    );
  }
  if (!entries.length && !incompleteSpec) {
    entries = [...instances.byType].map(([seatType, ids]) => ({
      seatType,
      seatName: instances.names.get(seatType) ?? null,
      quantity: ids.size,
      instanceIds: [...ids],
    }));
  }
  if (refund) {
    const byType = new Map<string, OrderSeatEntry>();
    for (const entry of entries) {
      const previous = byType.get(entry.seatType);
      byType.set(
        entry.seatType,
        previous ? { ...previous, seatName: previous.seatName ?? entry.seatName } : entry,
      );
    }
    entries = [...byType.values()];
  }
  const knownSeatNames = new Map(
    seatSpecifications(originalSpec)
      .filter((entry) => entry.seatName !== null)
      .map((entry) => [entry.seatType, entry.seatName]),
  );
  const seats = entries.map((entry) => {
    const ids =
      instances.byType.get(entry.seatType) ??
      (entries.length === 1 &&
      !incompleteSpec &&
      instances.byType.size === 0 &&
      instances.all.length
        ? new Set(instances.all)
        : undefined);
    return {
      ...entry,
      seatName: knownSeatNames.get(entry.seatType) ?? entry.seatName,
      instanceIds: ids ? [...ids] : null,
      quantity: refund ? (ids && !hasUntypedInstances ? ids.size : null) : entry.quantity,
    };
  });
  const individualName = individualPlanNames(spec).join(', ') || null;
  if (
    (basePlan && (incompleteSpec || (spec != null && !seats.length && !individualName))) ||
    seats.some((entry) => entry.quantity === null)
  ) {
    const issue = diagnostic(
      'INCOMPLETE_FIELDS',
      'Order specifications or seat quantities could not be verified.',
      api,
    );
    if (
      !diagnostics.some(
        (entry) =>
          entry.api === issue.api &&
          entry.errorCode === issue.errorCode &&
          entry.errorMessage === issue.errorMessage,
      )
    )
      diagnostics.push(issue);
  }
  const names = seats.map(
    (entry) =>
      `${entry.seatName ?? entry.seatType}${entry.quantity === null ? '' : ` ×${entry.quantity}`}`,
  );
  const hasAddonDetails =
    addon && (names.length > 0 || individualName !== null || instances.all.length > 0);
  const planOrSeatName =
    (!refund && !hasAddonDetails && !(hasIncompleteSeatSpecifications(originalSpec) && names.length)
      ? order.planOrSeatName
      : null) ??
    (names.length
      ? names.join(', ')
      : (individualName ??
        (addon && order.subscriptionName
          ? `${order.subscriptionName}${instances.all.length ? ` ×${instances.all.length}` : ''}`
          : null)));
  const cycle = text(valueOf(features(raw).TOKEN_PLAN_PRICE_CYCLE));
  const billingTerm =
    order.billingTerm ??
    (basePlan && !addon && ['BUY', 'RENEW'].includes(order.orderType)
      ? (({ MONTH: 'monthly', QUARTER: 'quarterly', YEAR: 'yearly' } as const)[
          cycle as 'MONTH' | 'QUARTER' | 'YEAR'
        ] ?? null)
      : null);
  const hidden = order.priceHidden === true || priceIsHidden(raw);
  const refundFields = refund
    ? commercialFields(
        {
          ...raw,
          OrderType: raw.OrderType ?? order.orderType,
          OrderStatus: raw.OrderStatus ?? raw.Status ?? order.status,
          GmtCreate: raw.GmtCreate ?? order.createdAt,
          GmtPay: raw.GmtPay ?? order.paidAt,
          NeedHidePriceAndButton: hidden,
        },
        diagnostics,
        api,
        true,
      )
    : undefined;
  const fields = hidden
    ? {
        listPrice: null,
        discountAmount: null,
        couponAmount: null,
        payableAmount: null,
        pretaxPayableAmount: null,
        taxAmount: null,
      }
    : {};
  let detail: OrderDetail | undefined;
  if (showDetail) {
    const detailFields =
      refundFields ??
      commercialFields({ ...raw, NeedHidePriceAndButton: hidden }, diagnostics, api, true);
    const primaryFields = refundFields ?? order;
    // Supplemental amounts keep the currency of the selected source, including unknown currencies.
    const selectAmount = (
      listValue: string | null | undefined,
      listCurrency: string | null | undefined,
      detailValue: string | null | undefined,
      detailCurrency: string | null | undefined,
    ) => {
      const fromList = listValue != null && listValue !== '';
      return {
        value: hidden ? null : fromList ? listValue : (detailValue ?? null),
        currency: (fromList ? listCurrency : detailCurrency) ?? null,
      };
    };
    const listPrice = selectAmount(
      primaryFields.listPrice,
      primaryFields.listPriceCurrency === undefined
        ? primaryFields.paymentCurrency
        : primaryFields.listPriceCurrency,
      detailFields.listPrice,
      detailFields.listPriceCurrency === undefined
        ? detailFields.paymentCurrency
        : detailFields.listPriceCurrency,
    );
    const discount = selectAmount(
      primaryFields.discountAmount,
      primaryFields.paymentCurrency,
      detailFields.discountAmount,
      detailFields.paymentCurrency,
    );
    const coupon = selectAmount(
      primaryFields.couponAmount,
      primaryFields.paymentCurrency,
      detailFields.couponAmount,
      detailFields.paymentCurrency,
    );
    const payableAmount = hidden ? null : (primaryFields.payableAmount ?? null);
    const amount = (value: unknown) => (hidden ? null : legacyAmount(value));
    detail = {
      orderId: order.orderId,
      orderType: text(raw.OrderType) ?? order.orderType,
      orderTime: text(raw.OrderTime ?? raw.GmtCreate) ?? order.orderTime,
      amount: payableAmount,
      status: text(raw.Status ?? raw.OrderStatus) ?? order.status,
      items: Array.isArray(raw.Items)
        ? raw.Items.map((item) => {
            const record = queryRecord(item) ?? {};
            return {
              name: text(record.Name) ?? '',
              quantity: quantity(record.Quantity) ?? 0,
              amount: amount(record.Amount),
            };
          })
        : [],
      invoiceUrl: text(raw.InvoiceUrl),
      instanceIds: instances.all.length ? instances.all : null,
      seatEntries: seats.length ? seats : null,
      listPrice: listPrice.value,
      listPriceCurrency: listPrice.currency,
      discountAmount: discount.value,
      discountAmountCurrency: discount.currency,
      couponAmount: coupon.value,
      couponAmountCurrency: coupon.currency,
      payableAmount,
      pretaxPayableAmount: hidden ? null : (primaryFields.pretaxPayableAmount ?? null),
      taxAmount: hidden ? null : (primaryFields.taxAmount ?? null),
      paymentCurrency: primaryFields.paymentCurrency ?? null,
      priceHidden: hidden,
    };
  }
  return {
    ...order,
    ...(refundFields
      ? {
          ...refundFields,
          listPriceCurrency: refundFields.listPriceCurrency ?? refundFields.paymentCurrency,
        }
      : {}),
    ...fields,
    ...(hidden ? { amount: null, priceHidden: true } : {}),
    planOrSeatName,
    billingTerm,
    ...(detail ? { detail, detailError: null } : {}),
  };
}

/** Resolve identity and bound detail requests independently for each page. */
export async function querySubscriptionOrders(
  api: ApiClient,
  options: ListOrdersOptions,
): Promise<SubscriptionOrders> {
  if (options.detail && !options.orderId?.trim())
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: '--detail requires --order-id.',
      exitCode: 4,
    });
  if (options.type === 'refund' && options.paymentStatus === 'paid')
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: '--type refund cannot be combined with --payment-status paid.',
      exitCode: 4,
    });
  const ctx = new BillingQueryContext(options.signal);
  try {
    const nbid = await loadBillingNbid(api, ctx);
    const params: RecordValue = {
      CurrentPage: options.page,
      PageSize: options.pageSize,
      Nbid: nbid,
    };
    if (options.from) params.startDate = Date.parse(`${options.from}T00:00:00.000Z`);
    if (options.to) params.endDate = Date.parse(`${options.to}T23:59:59.999Z`);
    if (options.type)
      params.OrderType =
        { purchase: 'BUY', renew: 'RENEW', upgrade: 'UPGRADE', refund: 'REFUND' }[options.type] ??
        options.type;
    if (options.paymentStatus) params.OrderStatus = options.paymentStatus.toUpperCase();
    if (options.orderId) params.OrderId = options.orderId;
    if (options.commodityCodeList) params.CommodityCodeList = options.commodityCodeList;
    const raw = assertBusiness(
      await ctx.run((signal) =>
        api.callFlatApi<unknown>({
          product: 'BssOpenAPI-V3',
          action: 'QueryOrderList',
          params,
          signal,
        }),
      ),
      'QueryOrderList',
    );
    const totalCount =
      options.orderId?.trim() &&
      raw.Success === true &&
      Array.isArray(raw.Data) &&
      raw.Data.length === 0 &&
      !Object.hasOwn(raw, 'TotalCount')
        ? 0
        : raw.TotalCount;
    if (!Array.isArray(raw.Data) || !Number.isSafeInteger(totalCount) || Number(totalCount) < 0)
      throw protocolError('Order list data or total count could not be verified.');
    if (
      (raw.CurrentPage !== undefined && raw.CurrentPage !== options.page) ||
      (raw.PageSize !== undefined && raw.PageSize !== options.pageSize)
    )
      throw protocolError('The returned order pagination does not match the requested page.');
    ctx.consumeRecords(raw.Data.length);
    const diagnostics: SubscriptionDiagnostic[] = [];
    const rows = raw.Data.map((item) => {
      const record = queryRecord(item);
      if (!record) throw protocolError('An order list entry could not be verified.');
      return record;
    });
    if (
      rows.length !==
      Math.min(
        options.pageSize,
        Math.max(0, Number(totalCount) - (options.page - 1) * options.pageSize),
      )
    )
      throw protocolError('The order page count could not be verified.');
    const identities = rows.map((row) => identifier(row.OrderId));
    if (new Set(identities).size !== identities.length)
      throw protocolError('The returned order identities are not unique.');
    const requestedCommodities = options.commodityCodeList?.split(',');
    for (const row of rows) {
      if (requestedCommodities && !requestedCommodities.includes(text(row.CommodityCode) ?? ''))
        throw protocolError(
          'The returned subscription category does not match the requested filter.',
        );
      if (
        options.paymentStatus &&
        text(row.OrderStatus ?? row.Status)?.toUpperCase() !== options.paymentStatus.toUpperCase()
      )
        throw protocolError('The returned payment status does not match the requested filter.');
      if (options.paymentStatus === 'paid' && text(row.OrderType) === 'REFUND')
        throw protocolError('The paid order filter returned a refund order.');
      if (options.type && text(row.OrderType) !== params.OrderType)
        throw protocolError('The returned order type does not match the requested filter.');
      if (options.from || options.to) {
        const created = isoTime(row.GmtCreate);
        const timestamp = created ? Date.parse(created) : NaN;
        if (
          !Number.isFinite(timestamp) ||
          (typeof params.startDate === 'number' && timestamp < params.startDate) ||
          (typeof params.endDate === 'number' && timestamp > params.endDate)
        )
          throw protocolError('The returned creation date does not match the requested filter.');
      }
    }
    if (options.orderId && rows.some((row) => identifier(row.OrderId) !== options.orderId))
      throw protocolError('The returned order does not match the requested exact order ID.');
    const orders = rows.map((row) => parseOrder(row, diagnostics));
    let cursor = 0;
    let detailRequests = 0;
    const worker = async (): Promise<void> => {
      while (cursor < orders.length) {
        ctx.throwIfStopped();
        const index = cursor++;
        const order = orders[index];
        const row = rows[index];
        const { addon, basePlan } = classifyCommodity(row);
        const refund = order.orderType === 'REFUND';
        // Lists require verified specifications and a billing term when applicable.
        const needsDetail =
          options.detail ||
          options.expandDetail ||
          refund ||
          ((!order.planOrSeatName ||
            (basePlan && hasIncompleteSeatSpecifications(specifications(row))) ||
            (basePlan && ['BUY', 'RENEW'].includes(order.orderType) && !order.billingTerm)) &&
            (['BUY', 'RENEW', 'UPGRADE'].includes(order.orderType) || addon));
        if (!needsDetail) continue;
        const action = refund ? 'QueryRefundOrderDetail' : 'QueryOrderDetail';
        try {
          const uid = identifier(row.Uid);
          if (refund && !uid) throw protocolError('Refund order identity is unavailable.');
          if (detailRequests >= 100) throw protocolError('Order detail request budget reached.');
          detailRequests += 1;
          const response = await ctx.run((signal) =>
            api.callFlatApi<unknown>({
              product: 'BssOpenAPI-V3',
              action,
              params: refund
                ? { orderId: order.orderId, uid, Nbid: nbid }
                : { OrderId: order.orderId, Nbid: nbid },
              signal,
            }),
          );
          const outer = assertBusiness(response, action);
          const detail = refund ? outer : queryRecord(outer.Data);
          if (!detail || identifier(detail.OrderId) !== order.orderId)
            throw protocolError('Order detail identity could not be verified.');
          orders[index] = enrichDetail(
            order,
            detail,
            refund,
            addon,
            basePlan,
            options.detail === true || options.expandDetail === true,
            diagnostics,
            specifications(row),
            action,
          );
        } catch (error) {
          ctx.throwIfStopped();
          const safe = safeQueryDiagnostic(action, error);
          diagnostics.push(safe);
          orders[index] = {
            ...order,
            ...(options.detail || options.expandDetail ? { detailError: safe.errorMessage } : {}),
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, orders.length) }, worker));
    ctx.throwIfStopped();
    const total = Number(totalCount);
    return {
      orders,
      pagination: {
        page: options.page,
        pageSize: options.pageSize,
        total,
        totalCount: total,
        hasMore: options.page * options.pageSize < total,
      },
      ...(diagnostics.length ? { diagnostics } : {}),
    };
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (error instanceof GatewayBusinessError && error.code === 'InvalidOrderId')
      throw invalidOrderId();
    const safe = safeQueryDiagnostic('QueryOrderList', error);
    throw new CliError({
      code: safe.errorCode,
      message: safe.errorMessage,
      exitCode: safe.errorCode === 'AUTH_REQUIRED' ? 2 : safe.errorCode === 'NETWORK_ERROR' ? 3 : 1,
    });
  } finally {
    ctx.close();
  }
}
