import type { ApiClient } from '../api/api-client.js';
import type {
  BillingPaygBreakdown,
  BillingPaygDayItem,
  BillingPaygDiagnostic,
  BillingPaygMonthItem,
  BillingPaygOptions,
  BillingFilterOptions,
  BillingFilterSelector,
  BillingPaygValue,
  NormalizedBillingPaygOptions,
} from '../types/billing-payg.js';
import { CliError } from '../utils/errors.js';
import { BILLING_PAYG_SERVICE_ALIASES, BILLING_PAYG_SERVICE_NAMES } from '../types/billing-payg.js';
import { site } from '../site.js';
import {
  billingFilterValueError,
  loadBillingFilterOptions,
  validateBillingPaygFilters,
} from './billing-filter-options.js';
import { API_GATEWAY_CONSOLE_SITES, API_KEY_LIST } from '../types/api-routes.js';
import {
  BillingQueryContext,
  safeQueryError,
  strictAmount,
  strictCurrency,
  sumQueryAmounts,
  subtractQueryAmounts,
  queryRecord,
  loadBillingNbid,
} from './billing-query.js';
import {
  collectBillingPaygRows,
  loadBillingPaygRowsPage,
  billingPaygBillId,
  type BillingPaygPageCache,
} from './billing-payg-collection.js';

const DAY_MS = 86_400_000;
const AMOUNT_FIELDS = {
  listPrice: ['ListPrice', 'List price'],
  subscriptionDeduction: ['SavingPlanDeductListPrice', 'Subscription deduction'],
  discountAmount: ['PromotionAmount', 'Discount amount'],
  couponAmount: ['CouponAmount', 'Coupon amount'],
} as const;
type BillRow = Record<string, unknown>;

const FILTER_DISCOVERY_DIMENSIONS = new Map<string, BillingFilterSelector>([
  ['--service', 'service'],
  ['--model', 'model'],
  ['--api-key-id', 'api-key'],
  ['--fee-type', 'fee-type'],
  ['--production-step', 'production-step'],
]);

function invalid(message: string, dimension?: BillingFilterSelector): never {
  throw new CliError({
    code: 'INVALID_ARGUMENT',
    message,
    exitCode: 4,
    ...(dimension
      ? {
          hint: `Run: ${site.cliName} billing payg-breakdown --list-filter-values ${dimension} to view available codes and names.`,
        }
      : {}),
  });
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function dayText(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}
function validDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    dayText(Date.parse(`${value}T00:00:00Z`)) === value
  );
}
function validMonth(value: string): boolean {
  return /^\d{4}-\d{2}$/.test(value) && validDate(`${value}-01`);
}

/** Codes take precedence; account-history names must identify one exact service. */
function resolveServiceFilter(value: string, options?: BillingFilterOptions): string {
  if (options?.items.some((item) => item.code === value)) return value;
  if (!options && BILLING_PAYG_SERVICE_ALIASES.has(value)) return value;
  const matches = [
    ...new Set(
      [
        ...BILLING_PAYG_SERVICE_ALIASES,
        ...(options?.items.map((item) => [item.code, item.name] as const) ?? []),
      ]
        .filter(
          ([code, name]) =>
            (!options || options.items.some((item) => item.code === code)) &&
            name.trim().toLowerCase() === value.toLowerCase(),
        )
        .map(([code]) => code),
    ),
  ];
  if (matches.length > 1) {
    if (options)
      throw billingFilterValueError(
        '--service',
        [value],
        options,
        `The service name ${JSON.stringify(value)} matches multiple services. Use an exact service commodity code.`,
      );
    invalid(
      'This service name matches multiple services. Use an exact service commodity code.',
      'service',
    );
  }
  if (matches.length === 1) return matches[0]!;
  // The caller checks unresolved values against the account directory.
  return value;
}

export function validateBillingPaygOptions(
  options: BillingPaygOptions,
  now = new Date(),
  deferServiceNames = false,
): NormalizedBillingPaygOptions {
  const dailyFilters = (
    [
      [options.service, '--service'],
      [options.apiKeyId, '--api-key-id'],
      [options.workspaceId, '--workspace-id'],
      [options.feeType, '--fee-type'],
      [options.productionStep, '--production-step'],
    ] as const
  )
    .filter(([provided]) => provided !== undefined)
    .map(([, flag]) => flag);
  if (dailyFilters.length && options.granularity !== 'day')
    invalid(
      `${dailyFilters.join(', ')} ${dailyFilters.length === 1 ? 'is' : 'are'} only supported for daily details. Use --granularity day.`,
    );
  if (options.granularity === undefined)
    invalid('--granularity is required. Use --granularity month or --granularity day.');
  if (options.granularity !== 'month' && options.granularity !== 'day')
    invalid('--granularity must be month or day.');
  const daily = options.granularity === 'day';
  for (const [flag, value] of [
    ['--service', options.service],
    ['--model', options.model],
    ['--api-key-id', options.apiKeyId],
    ['--workspace-id', options.workspaceId],
    ['--fee-type', options.feeType],
    ['--production-step', options.productionStep],
  ] as const) {
    const values = value === undefined ? undefined : typeof value === 'string' ? [value] : value;
    if (values && (!values.length || values.some((item) => !text(item) || item !== item.trim())))
      invalid(
        flag === '--service'
          ? '--service requires a non-empty service name or commodity code without outer whitespace.'
          : `${flag} requires a non-empty exact identifier without outer whitespace.`,
        FILTER_DISCOVERY_DIMENSIONS.get(flag),
      );
  }
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 20;
  if (!Number.isSafeInteger(page) || page < 1) invalid('--page must be a positive integer.');
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100)
    invalid('--page-size must be between 1 and 100.');
  const today = dayText(now.getTime());
  const currentMonth = today.slice(0, 7);
  const earliestMonth = dayText(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 12, 1),
  ).slice(0, 7);
  const from =
    options.from ??
    (daily
      ? options.to === undefined
        ? currentMonth + '-01'
        : dayText(Date.parse(today) - 6 * DAY_MS)
      : currentMonth);
  const to = options.to ?? (daily ? today : currentMonth);
  const lower = daily
    ? [dayText(Date.parse(today) - 29 * DAY_MS), currentMonth + '-01'].sort()[0]
    : earliestMonth;
  const upper = daily ? today : currentMonth;
  if (!(daily ? validDate(from) && validDate(to) : validMonth(from) && validMonth(to)))
    invalid(
      daily ? 'Dates must be valid YYYY-MM-DD values.' : 'Months must be valid YYYY-MM values.',
    );
  if (from < lower || from > upper || to < lower || to > upper)
    invalid(
      daily
        ? 'Daily queries support the latest 30 dates or the current month, including today (UTC).'
        : 'Monthly queries support the latest 12 months, including this month (UTC).',
    );
  if (from > to) invalid('--from must not be later than --to.');
  const filters = { ...options };
  for (const key of ['service', 'model', 'apiKeyId', 'feeType', 'productionStep'] as const) {
    const value = filters[key];
    if (value !== undefined) {
      const normalized = [
        ...new Set(
          (typeof value === 'string' ? [value] : value).map((item) =>
            key === 'service' && !deferServiceNames ? resolveServiceFilter(item) : item,
          ),
        ),
      ];
      filters[key] = typeof value === 'string' ? normalized[0]! : normalized;
    }
  }
  return { ...filters, from, to, page, pageSize };
}

function diagnostic(
  list: BillingPaygDiagnostic[],
  code: string,
  message: string,
  api = 'MaasListConsumeSummary',
): void {
  if (
    !list.some(
      (item) => item.api === api && item.errorCode === code && item.errorMessage === message,
    )
  )
    list.push({ api, errorCode: code, errorMessage: message });
}
function value(raw: unknown): BillingPaygValue {
  if (typeof raw === 'string') return text(raw);
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  return typeof raw === 'boolean' ? raw : null;
}
function quantity(raw: unknown): string | number | null {
  return (typeof raw === 'string' || typeof raw === 'number') && strictAmount(raw) !== null
    ? raw
    : null;
}
function total(values: Array<string | null>): string | null {
  return values.length === 0 || values.some((amount) => amount === null)
    ? null
    : sumQueryAmounts(values as string[]);
}

function projectDay(row: BillRow, diagnostics: BillingPaygDiagnostic[]): BillingPaygDayItem {
  const feeType = text(row.LineItemCategory);
  const tax = feeType === 'TaxFee';
  const special = tax || feeType === 'WipeZero';
  const currency = strictCurrency(row.Currency);
  const amount = currency === null ? null : strictAmount(row.RequireAmount);
  if (currency === null)
    diagnostic(
      diagnostics,
      'INCOMPLETE_CURRENCY',
      'Some bill currencies are unavailable; their amounts remain unknown.',
    );
  if (amount === null)
    diagnostic(diagnostics, 'INCOMPLETE_AMOUNT', 'Bill item amount is unavailable.');
  if (feeType === null)
    diagnostic(
      diagnostics,
      'INCOMPLETE_FEE_TYPE',
      'A fee category is unavailable; its tax classification remains unknown.',
    );
  const month = text(row.BillingMonth);
  const date = text(row.BillingDate);
  const normalizedMonth =
    month && validMonth(month) && (!date || month === date.slice(0, 7)) ? month : null;
  if (normalizedMonth === null)
    diagnostic(
      diagnostics,
      'INCOMPLETE_BILLING_MONTH',
      'A bill month is unavailable or inconsistent with its date.',
    );
  const amounts = Object.fromEntries(
    Object.entries(AMOUNT_FIELDS).map(([field, [source, label]]) => {
      const parsed = tax || currency === null ? null : strictAmount(row[source]);
      const raw = row[source];
      const optionalDeductionAbsent =
        field === 'subscriptionDeduction' &&
        (raw == null || (typeof raw === 'string' && !raw.trim()));
      if (!tax && parsed === null && !optionalDeductionAbsent)
        diagnostic(diagnostics, 'INCOMPLETE_AMOUNT', `${label} is unavailable.`);
      return [field, parsed];
    }),
  ) as Record<keyof typeof AMOUNT_FIELDS, string | null>;
  if (
    !tax &&
    amount !== null &&
    Object.values(amounts).every((part) => part !== null) &&
    subtractQueryAmounts(
      amounts.listPrice!,
      sumQueryAmounts([
        amounts.subscriptionDeduction!,
        amounts.discountAmount!,
        amounts.couponAmount!,
      ]),
    ) !== amount
  )
    diagnostic(
      diagnostics,
      'AMOUNT_RECONCILIATION',
      'Price components differ from the authoritative pretax amount; the returned amount is retained.',
    );
  if (!tax)
    diagnostic(
      diagnostics,
      'TAX_ATTRIBUTION_UNVERIFIED',
      'Tax coverage and attribution are unverified; payable amounts including tax remain unknown.',
    );
  if (tax)
    diagnostic(
      diagnostics,
      'TAX_ATTRIBUTION_UNVERIFIED',
      'Independent tax rows are retained without allocating them to consumption records or models.',
    );
  const model = text(row.BaseModel);
  return {
    billItemId: billingPaygBillId(row),
    billingMonth: normalizedMonth,
    billDate: date,
    serviceName:
      text(row.CommodityName) ??
      text(row.ProductName) ??
      text(row.CommodityCode) ??
      text(row.ProductCode),
    usageType: text(row.BillingItemName) ?? text(row.BillingItemCode),
    model,
    currency,
    feeType,
    feeTypeName: text(row.LineItemCategoryName),
    pretaxPayableAmount: tax || feeType === null ? null : amount,
    taxAmount: tax ? amount : null,
    payableAmount: null,
    tokenType: special ? null : value(row.MaasTokenType),
    ...(!special && text(row.MaasTokenTypeName)
      ? { tokenTypeName: text(row.MaasTokenTypeName)! }
      : {}),
    usageQuantity: special ? null : quantity(row.BillQuantity),
    usageUnit: special ? null : text(row.StepQuantityUnit),
    workspaceName: special ? null : text(row.WorkSpaceName),
    apiKeyDescription: special ? null : text(row.ApiKeyDescription),
    apiKeyId: special ? null : text(row.ApiKeyId),
    contextLength: special ? null : value(row.MaasContextLength),
    thinkingEnable: special ? null : value(row.MaasThinkingMode),
    inferenceType: special ? null : value(row.MaasInferenceType),
    jobName: special ? null : text(row.JobName),
    productionSteps: special ? null : text(row.MaasTypeName),
    ...(!special && text(row.MaasType) ? { productionStepCode: text(row.MaasType)! } : {}),
    region: text(row.RegionName),
    ...amounts,
  };
}

function aggregateMonths(items: BillingPaygDayItem[]): BillingPaygMonthItem[] {
  const groups = new Map<string, BillingPaygDayItem[]>();
  for (const [index, item] of items.entries()) {
    const key = JSON.stringify([
      item.billingMonth,
      item.feeType === 'TaxFee' ? null : item.model,
      item.currency ?? `unknown/${index}`,
      item.feeType === 'TaxFee' ? 'tax' : 'consumption',
    ]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => {
      const first = group[0];
      const tax = first.feeType === 'TaxFee';
      return {
        billingMonth: first.billingMonth,
        model: tax ? null : first.model,
        currency: first.currency,
        pretaxPayableAmount: tax ? null : total(group.map((item) => item.pretaxPayableAmount)),
        taxAmount: tax ? total(group.map((item) => item.taxAmount)) : null,
        payableAmount: null,
      };
    })
    .sort((a, b) => (b.billingMonth ?? '').localeCompare(a.billingMonth ?? ''));
}

const completeSnapshots = new WeakMap<BillingPaygBreakdown, BillingPaygBreakdown>();

type RegionNames = Map<string, ReadonlyMap<string, string | null>>;
interface PaygPageNames {
  api: ApiClient;
  sources: Map<BillingPaygDayItem, { region: string; workspaceId: string | null }>;
  workspaces: RegionNames;
  keys: RegionNames;
}
interface PaygDayState {
  api: ApiClient;
  options: NormalizedBillingPaygOptions;
  nbid: string;
  collection: BillingQueryContext;
  cache: BillingPaygPageCache;
  names: PaygPageNames;
}
const dayStates = new WeakMap<BillingPaygBreakdown, PaygDayState>();

function projectRows(
  rows: BillRow[],
  diagnostics: BillingPaygDiagnostic[],
  sources?: PaygPageNames['sources'],
): BillingPaygDayItem[] {
  return rows.map((row) => {
    const item = projectDay(row, diagnostics);
    const label = BILLING_PAYG_SERVICE_ALIASES.get(
      text(row.CommodityCode) ?? text(row.ProductCode) ?? '',
    );
    if (label) BILLING_PAYG_SERVICE_NAMES.set(item, label);
    item.serviceDisplayName = label ?? item.serviceName ?? null;
    if (sources) {
      const id = text(row.WorkSpaceId);
      const region = text(row.RegionCode);
      item.workspaceDisplayName = item.workspaceName === id ? null : item.workspaceName;
      const workspaceId =
        item.feeType !== 'TaxFee' && item.feeType !== 'WipeZero' && !item.workspaceDisplayName
          ? id
          : null;
      if (
        region &&
        Object.hasOwn(API_GATEWAY_CONSOLE_SITES, region) &&
        (workspaceId || (item.apiKeyId && item.apiKeyDescription === null))
      )
        sources.set(item, { region, workspaceId });
    }
    return item;
  });
}

function billRegion(rows: BillRow[]): string | null {
  return rows.length && rows.every((row) => text(row.RegionName) === text(rows[0].RegionName))
    ? text(rows[0].RegionName)
    : null;
}

const WORKSPACE_LIST_API = 'zeldaEasy.bailian-dash-workspace.space.listWorkspaces4Agent';

async function loadWorkspaceNames(
  api: ApiClient,
  ctx: BillingQueryContext,
  regions: string[],
  cache: RegionNames,
  diagnostics: BillingPaygDiagnostic[],
): Promise<void> {
  const pending = [...regions];
  await Promise.all(
    Array.from({ length: Math.min(3, pending.length) }, async () => {
      for (let region = pending.shift(); region; region = pending.shift()) {
        const names = new Map<string, string | null>();
        const identities = new Set<string>();
        let received = 0;
        let expectedTotal: number | undefined;
        let complete = false;
        try {
          for (let pageNo = 1; ; pageNo += 1) {
            if (!ctx.reserveNameRequest()) break;
            const page = queryRecord(
              await ctx.runOptional((signal) =>
                api.callEnvelopeApi<unknown>({
                  api: WORKSPACE_LIST_API,
                  data: { pageNo, pageSize: 200 },
                  region,
                  signal,
                }),
              ),
            );
            if (
              !page ||
              ('success' in page && page.success !== true) ||
              ('Success' in page && page.Success !== true) ||
              !Array.isArray(page.data) ||
              page.data.length > 200 ||
              (page.maxResults !== undefined && page.maxResults !== 200) ||
              (page.totalCount !== undefined &&
                (!Number.isSafeInteger(page.totalCount) || Number(page.totalCount) < 0))
            )
              throw new Error('Invalid workspace metadata page');
            ctx.consumeRecords(page.data.length, { optional: true });
            const totalCount = page.totalCount === undefined ? undefined : Number(page.totalCount);
            if (pageNo > 1 && totalCount !== expectedTotal)
              throw new Error('Workspace list changed during name lookup');
            expectedTotal = totalCount;
            const previousSize = identities.size;
            for (const raw of page.data) {
              const workspace = queryRecord(raw);
              const id = text(workspace?.workspaceId);
              const ownedRegion = text(workspace?.workspaceRegion);
              if (!id || !ownedRegion) throw new Error('Invalid workspace identity');
              identities.add(JSON.stringify([ownedRegion, id]));
              if (ownedRegion !== region) continue;
              const rawName = text(workspace?.agentName);
              const name = rawName === id ? null : rawName;
              if (names.has(id) && names.get(id) !== name)
                throw new Error('Conflicting workspace names');
              names.set(id, name);
            }
            received += page.data.length;
            if (totalCount !== undefined && received > totalCount)
              throw new Error('Invalid workspace list count');
            if (totalCount === undefined ? page.data.length < 200 : received === totalCount) {
              complete = true;
              break;
            }
            if (page.data.length < 200 || identities.size === previousSize)
              throw new Error('Incomplete workspace metadata pages');
          }
        } catch {
          ctx.throwIfStopped({ allowDeadline: true });
        }
        if (!complete) {
          diagnostic(
            diagnostics,
            'NAME_UNAVAILABLE',
            'Workspace names could not be verified for the bill region.',
            WORKSPACE_LIST_API,
          );
          continue;
        }
        cache.set(region, names);
      }
    }),
  );
}

async function loadKeyDescriptions(
  api: ApiClient,
  ctx: BillingQueryContext,
  regions: string[],
  diagnostics: BillingPaygDiagnostic[],
  cache = new Map<string, ReadonlyMap<string, string | null>>(),
): Promise<RegionNames> {
  const pending = regions.filter((region) => !cache.has(region));
  const result: RegionNames = new Map(cache);
  await Promise.all(
    Array.from({ length: Math.min(3, pending.length) }, async () => {
      for (let region = pending.shift(); region; region = pending.shift()) {
        const descriptions = new Map<string, string | null>();
        const conflicts = new Set<string>();
        let received = 0;
        let expectedTotal: number | undefined;
        let complete = false;
        try {
          for (let pageNo = 1; ; pageNo += 1) {
            if (!ctx.reserveNameRequest()) break;
            const page = queryRecord(
              await ctx.runOptional((signal) => {
                const request = {
                  api: API_KEY_LIST,
                  data: { pageNo, pageSize: 100 },
                  region,
                  signal,
                };
                return region === 'cn-beijing'
                  ? api.callCsDataApi<unknown>({
                      ...request,
                      parse: (business) => queryRecord(queryRecord(business)?.data),
                    })
                  : api.callEnvelopeApi<unknown>(request);
              }),
            );
            if (
              !page ||
              ('success' in page && page.success !== true) ||
              ('Success' in page && page.Success !== true) ||
              !Array.isArray(page.items) ||
              page.items.length > 100
            ) {
              throw new Error('Invalid API Key metadata page');
            }
            ctx.consumeRecords(page.items.length, { optional: true });
            const total =
              Number.isSafeInteger(page.total) && Number(page.total) >= 0
                ? Number(page.total)
                : undefined;
            if (expectedTotal !== undefined && total !== expectedTotal) {
              diagnostic(
                diagnostics,
                'NAME_IDENTITY_CONFLICT',
                'API Key list changed during name lookup.',
                API_KEY_LIST,
              );
              descriptions.clear();
              break;
            }
            expectedTotal = total;
            if (!page.items.length) {
              complete = total === undefined || received === total;
              break;
            }
            const previousSize = descriptions.size;
            for (const raw of page.items) {
              const item = queryRecord(raw);
              const id =
                typeof item?.id === 'number' && Number.isSafeInteger(item.id)
                  ? String(item.id)
                  : text(item?.id);
              if (!id || conflicts.has(id)) continue;
              const description = text(item?.description);
              if (descriptions.has(id) && descriptions.get(id) !== description) {
                conflicts.add(id);
                descriptions.set(id, null);
                diagnostic(
                  diagnostics,
                  'NAME_IDENTITY_CONFLICT',
                  'An API Key ID has conflicting descriptions.',
                  API_KEY_LIST,
                );
              } else descriptions.set(id, description);
            }
            received += page.items.length;
            if (total !== undefined && total < received) {
              diagnostic(
                diagnostics,
                'NAME_IDENTITY_CONFLICT',
                'API Key list count does not match the received records.',
                API_KEY_LIST,
              );
              descriptions.clear();
              break;
            }
            if (total !== undefined ? received >= total : page.items.length < 100) {
              complete = true;
              break;
            }
            if (descriptions.size === previousSize) {
              diagnostic(
                diagnostics,
                'NAME_UNAVAILABLE',
                'API Key pagination made no identity progress.',
                API_KEY_LIST,
              );
              break;
            }
          }
        } catch {
          ctx.throwIfStopped({ allowDeadline: true });
        }
        if (!complete) {
          diagnostic(
            diagnostics,
            'NAME_UNAVAILABLE',
            'API Key descriptions could not be verified for the bill region.',
            API_KEY_LIST,
          );
          continue;
        }
        result.set(region, descriptions);
        cache.set(region, descriptions);
      }
    }),
  );
  return result;
}

export async function getBillingApiKeyFilterOptions(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<BillingFilterOptions> {
  const ctx = new BillingQueryContext(signal);
  try {
    const options = await loadBillingFilterOptions(api, 'API_KEY_ID', ctx);
    if (!options.items.length) return options;
    const regions = Object.keys(API_GATEWAY_CONSOLE_SITES);
    try {
      const descriptions = await loadKeyDescriptions(api, ctx, regions, []);
      if (signal?.aborted)
        throw new CliError({
          code: 'INTERRUPTED',
          message: 'Billing query cancelled.',
          exitCode: 130,
        });
      return {
        items: options.items.map((item) => {
          const matches = regions.filter((region) => descriptions.get(region)?.has(item.code));
          const description = matches
            .flatMap((region) => {
              const value = descriptions.get(region)?.get(item.code);
              return value ? [matches.length === 1 ? value : `${value} (${region})`] : [];
            })
            .join(' / ');
          return description ? { ...item, description } : item;
        }),
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      return options;
    }
  } finally {
    ctx.close();
  }
}

export function pageBillingPaygSnapshot(
  snapshot: BillingPaygBreakdown,
  page: number,
  pageSize: number,
): BillingPaygBreakdown {
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100
  )
    invalid('Invalid display page or page size.');
  const complete = completeSnapshots.get(snapshot) ?? snapshot;
  if (complete.collectionCompleteness !== 'complete') {
    if (snapshot.pagination.page === page && snapshot.pagination.pageSize === pageSize)
      return snapshot;
    invalid('Daily pages must be fetched with loadBillingPaygPage.');
  }
  const result = {
    ...complete,
    items: complete.items.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      pageSize,
      totalCount: complete.items.length,
      hasMore: page * pageSize < complete.items.length,
    },
  };
  completeSnapshots.set(result, complete);
  return result;
}

/** Monthly snapshots are local; daily pages share this command's query and lookup budgets. */
export async function loadBillingPaygPage(
  snapshot: BillingPaygBreakdown,
  page: number,
  pageSize: number,
  initialContext?: BillingQueryContext,
): Promise<BillingPaygBreakdown> {
  const state = dayStates.get(snapshot);
  if (state) return loadDayPage(state, page, pageSize, initialContext);
  return pageBillingPaygSnapshot(snapshot, page, pageSize);
}

async function loadDayPage(
  state: PaygDayState,
  page: number,
  pageSize: number,
  initialContext?: BillingQueryContext,
): Promise<BillingPaygBreakdown> {
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100
  )
    invalid('Invalid display page or page size.');
  const ctx = initialContext ?? state.collection.forDisplayPage();
  try {
    ctx.throwIfStopped();
    const options = { ...state.options, page, pageSize };
    const { rows, totalCount } = await loadBillingPaygRowsPage(
      state.api,
      ctx,
      options,
      state.nbid,
      state.cache,
    );
    const diagnostics: BillingPaygDiagnostic[] = [];
    const sources: PaygPageNames['sources'] = new Map();
    const items = projectRows(rows, diagnostics, sources);
    const snapshot: BillingPaygBreakdown = {
      period: { from: options.from, to: options.to },
      items,
      pagination: { page, pageSize, totalCount, hasMore: page * pageSize < totalCount },
      region: billRegion(rows),
      collectionCompleteness: 'page',
      ...(diagnostics.length ? { diagnostics } : {}),
    };
    const result = await enrichDayPage(snapshot, { ...state.names, sources }, ctx);
    ctx.throwIfStopped({ allowDeadline: true });
    dayStates.set(result, state);
    return result;
  } catch (error) {
    throw safeQueryError(error);
  } finally {
    if (!initialContext) ctx.close();
  }
}

async function enrichDayPage(
  result: BillingPaygBreakdown,
  names: PaygPageNames,
  ctx: BillingQueryContext,
): Promise<BillingPaygBreakdown> {
  ctx.throwIfStopped({ allowDeadline: true });
  const workspaces = new Map<string, Array<{ id: string; item: BillingPaygDayItem }>>();
  const keys = new Map<string, BillingPaygDayItem[]>();
  const items = (result.items as BillingPaygDayItem[]).map((item) => {
    const source = names.sources.get(item);
    if (!source) return item;
    const copy = { ...item };
    const label = BILLING_PAYG_SERVICE_NAMES.get(item);
    if (label) BILLING_PAYG_SERVICE_NAMES.set(copy, label);
    const { region, workspaceId } = source;
    if (workspaceId) {
      const scopedItems = workspaces.get(region) ?? [];
      scopedItems.push({ id: workspaceId, item: copy });
      workspaces.set(region, scopedItems);
    }
    if (item.apiKeyId && item.apiKeyDescription === null) {
      const scopedItems = keys.get(region) ?? [];
      scopedItems.push(copy);
      keys.set(region, scopedItems);
    }
    return copy;
  });
  const diagnostics = [...(result.diagnostics ?? [])];
  const missingWorkspaces = [...workspaces.keys()].filter(
    (region) => !names.workspaces.has(region),
  );
  const missingKeys = [...keys.keys()].filter((region) => !names.keys.has(region));
  let descriptions = names.keys;
  if (missingWorkspaces.length || missingKeys.length) {
    [, descriptions] = await Promise.all([
      loadWorkspaceNames(names.api, ctx, missingWorkspaces, names.workspaces, diagnostics),
      loadKeyDescriptions(names.api, ctx, missingKeys, diagnostics, names.keys),
    ]);
  }
  ctx.throwIfStopped({ allowDeadline: true });
  for (const [region, scopedItems] of workspaces) {
    const byId = names.workspaces.get(region);
    for (const { id, item } of scopedItems) item.workspaceDisplayName = byId?.get(id) ?? null;
  }
  for (const [region, scopedItems] of keys) {
    const byId = descriptions.get(region);
    for (const item of scopedItems) item.apiKeyDescription = byId?.get(item.apiKeyId!) ?? null;
  }
  return {
    ...result,
    items,
    ...(diagnostics.length ? { diagnostics } : {}),
  };
}

export async function getPaygBreakdown(
  api: ApiClient,
  input: BillingPaygOptions,
  validationTime = new Date(),
): Promise<BillingPaygBreakdown> {
  const options = validateBillingPaygOptions(input, validationTime, true);
  const ctx = new BillingQueryContext(options.signal);
  const diagnostics: BillingPaygDiagnostic[] = [];
  try {
    const nbid = await validateBillingPaygFilters(api, options, ctx, resolveServiceFilter);
    if (options.granularity === 'day') {
      const state: PaygDayState = {
        api,
        options,
        nbid: nbid ?? (await loadBillingNbid(api, ctx)),
        collection: ctx,
        cache: {},
        names: {
          api,
          sources: new Map(),
          workspaces: new Map(),
          keys: new Map(),
        },
      };
      return await loadDayPage(state, options.page, options.pageSize, ctx);
    }
    const rows = await collectBillingPaygRows(api, ctx, options, nbid);
    const projected = projectRows(rows, diagnostics);
    const items = aggregateMonths(projected);
    const snapshot: BillingPaygBreakdown = {
      period: { from: options.from, to: options.to },
      items,
      pagination: {
        page: 1,
        pageSize: items.length || options.pageSize,
        totalCount: items.length,
        hasMore: false,
      },
      region: billRegion(rows),
      collectionCompleteness: 'complete',
      ...(diagnostics.length ? { diagnostics } : {}),
    };
    ctx.throwIfStopped();
    return pageBillingPaygSnapshot(snapshot, options.page, options.pageSize);
  } catch (error) {
    throw safeQueryError(error);
  } finally {
    ctx.close();
  }
}
