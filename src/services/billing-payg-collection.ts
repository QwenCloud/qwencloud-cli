/** Complete PAYG collection with stable identities and bounded pagination. */
import type { ApiClient } from '../api/api-client.js';
import type { NormalizedBillingPaygOptions } from '../types/billing-payg.js';
import {
  BillingQueryContext,
  checkBillingAuthentication,
  loadBillingNbid,
  protocolError,
  queryRecord,
} from './billing-query.js';
type BillRow = Record<string, unknown>;
const LIST_ACTION = 'MaasListConsumeSummary';
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function validDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
function stableContent(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableContent).join(',')}]`;
  const record = queryRecord(value);
  if (record)
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableContent(record[key])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

function billId(row: BillRow): string {
  const id = text(row.HashKey) ?? text(row.OtsKey);
  if (!id) throw protocolError('PAYG bill item has no stable identity.');
  return id;
}

export function billingPaygBillIdentity(row: BillRow): string {
  const hash = text(row.HashKey);
  return hash ? `hash:${hash}` : `ots:${billId(row)}`;
}

function checkRowScope(row: BillRow, options: NormalizedBillingPaygOptions, month?: string): void {
  if (month && text(row.BillingMonth) !== month)
    throw protocolError('PAYG bill month does not match the requested scope.');
  if (options.granularity === 'day') {
    const date = text(row.BillingDate);
    if (!date || !validDate(date) || date < options.from || date > options.to)
      throw protocolError('PAYG bill date does not match the requested scope.');
  }
  // Filter option codes and returned fee categories can use different representations.
  for (const [requested, actual, label] of [
    [options.service, text(row.CommodityCode) ?? text(row.ProductCode), 'service'],
    [options.model, text(row.BaseModel), 'base model'],
    [options.workspaceId, text(row.WorkSpaceId), 'workspace'],
    [options.apiKeyId, text(row.ApiKeyId), 'API Key ID'],
    [options.productionStep, text(row.MaasType), 'production step'],
  ] as const) {
    if (
      requested !== undefined &&
      (actual === null ||
        !(typeof requested === 'string' ? [requested] : requested).includes(actual))
    )
      throw protocolError(
        `PAYG ${label} filter could not be verified against returned identities.`,
      );
  }
}

async function scanBills(
  api: ApiClient,
  ctx: BillingQueryContext,
  params: BillRow,
  options: NormalizedBillingPaygOptions,
  month?: string,
): Promise<BillRow[]> {
  const rows = new Map<string, BillRow>();
  const identities = new Map<string, string>();
  const contents = new Map<string, string>();
  const tokens = new Set<string>();
  const seenKeys = new Set<string>();
  const pageSize = 100;
  let token: string | undefined;
  let total: number | undefined;

  async function request(currentPage: number, keys?: string[]): Promise<BillRow> {
    const raw = queryRecord(
      await ctx.run((signal) =>
        api.callFlatApi<unknown>({
          product: 'BssOpenAPI-V3',
          action: LIST_ACTION,
          params: {
            ...params,
            CurrentPage: currentPage,
            ...(token ? { NextBatchToken: token } : {}),
            ...(keys?.length ? { PrimaryKeys: keys } : {}),
          },
          signal,
        }),
      ),
    );
    const businessCode = raw?.Code ?? raw?.code;
    checkBillingAuthentication(raw);
    if (
      businessCode !== undefined &&
      !['Success', 'SUCCESS', '200', 'OK'].includes(String(businessCode))
    ) {
      throw protocolError('PAYG service did not confirm business success.');
    }
    if (
      !raw ||
      ('Success' in raw && raw.Success !== true) ||
      ('success' in raw && raw.success !== true) ||
      (raw.Console !== undefined && raw.Console !== true) ||
      (raw.CurrentPage !== undefined && raw.CurrentPage !== currentPage) ||
      !Array.isArray(raw.Data) ||
      !Number.isSafeInteger(raw.TotalCount) ||
      Number(raw.TotalCount) < 0 ||
      raw.MaxResults !== pageSize ||
      raw.Data.length > pageSize ||
      (raw.NextToken != null &&
        (typeof raw.NextToken !== 'string' || (!keys && raw.NextToken !== ''))) ||
      (raw.NextBatchToken != null && typeof raw.NextBatchToken !== 'string') ||
      (raw.PrimaryKeys != null &&
        (!Array.isArray(raw.PrimaryKeys) ||
          raw.PrimaryKeys.some((key) => typeof key !== 'string' || !key.trim())))
    )
      throw protocolError('PAYG batch response or pagination mode could not be verified.');
    if (total !== undefined && total !== raw.TotalCount)
      throw protocolError('PAYG total count changed during collection.');
    total = Number(raw.TotalCount);
    if (keys && raw.Data.length !== keys.length)
      throw protocolError('PAYG addressed page did not return the requested record count.');
    ctx.consumeRecords(raw.Data.length);
    for (const value of raw.Data) {
      const row = queryRecord(value);
      if (!row) throw protocolError('PAYG bill item is not an object.');
      checkRowScope(row, options, month);
      const hash = text(row.HashKey);
      const ots = text(row.OtsKey);
      const id = billingPaygBillIdentity(row);
      const aliases = [hash ? `hash:${hash}` : null, ots ? `ots:${ots}` : null].filter(
        (value): value is string => value !== null,
      );
      const knownIds = new Set(
        aliases.map((alias) => identities.get(alias)).filter((value) => value !== undefined),
      );
      if (knownIds.size > 1)
        throw protocolError('PAYG bill identities have conflicting associations.');
      const canonicalId = knownIds.values().next().value ?? id;
      const content = stableContent(
        Object.fromEntries(
          Object.entries(row).filter(([key]) => key !== 'HashKey' && key !== 'OtsKey'),
        ),
      );
      if (contents.has(canonicalId) && contents.get(canonicalId) !== content)
        throw protocolError('PAYG bill identity returned conflicting contents.');
      for (const alias of aliases) identities.set(alias, canonicalId);
      contents.set(canonicalId, content);
      if (!rows.has(canonicalId)) rows.set(canonicalId, row);
    }
    if (rows.size > total)
      throw protocolError('PAYG collection exceeded the declared record count.');
    return raw;
  }

  for (let firstPage = 1; ; firstPage += 5) {
    const previousCount = rows.size;
    const first = await request(firstPage);
    const next =
      typeof first.NextBatchToken === 'string' && first.NextBatchToken !== ''
        ? first.NextBatchToken
        : undefined;
    const keys = first.PrimaryKeys ?? [];
    if (
      !Array.isArray(keys) ||
      (next !== undefined && keys.length === 0) ||
      keys.length > pageSize * 5 ||
      new Set(keys).size !== keys.length ||
      keys.some((key) => seenKeys.has(key)) ||
      (keys.length > 0 && (first.Data as unknown[]).length !== Math.min(pageSize, keys.length))
    )
      throw protocolError('PAYG batch primary keys could not be verified.');
    // Primary keys are opaque addresses, independent of record identity fields.
    for (const key of keys) seenKeys.add(key);
    for (let offset = pageSize; offset < keys.length; offset += pageSize)
      await request(firstPage + offset / pageSize, keys.slice(offset, offset + pageSize));
    if (next && (tokens.has(next) || rows.size === previousCount || rows.size === total))
      throw protocolError('PAYG batch token repeated or collection made no progress.');
    if (!next) {
      if (rows.size !== total)
        throw protocolError('PAYG collection ended without the declared complete record count.');
      break;
    }
    tokens.add(next);
    token = next;
  }
  return [...rows.values()];
}

function commonParams(
  options: NormalizedBillingPaygOptions,
  nbid: string,
  pageSize: number,
): BillRow {
  return {
    Nbid: nbid,
    ChargeTypes: ['postpaid'],
    Console: true,
    MaxResults: pageSize,
    ...(options.service
      ? {
          CommodityCodes: typeof options.service === 'string' ? [options.service] : options.service,
          CommodityCodeFilter: 'IN',
        }
      : {}),
    ...(options.model
      ? { BaseModels: typeof options.model === 'string' ? [options.model] : options.model }
      : {}),
    ...(options.apiKeyId
      ? { ApiKeyIds: typeof options.apiKeyId === 'string' ? [options.apiKeyId] : options.apiKeyId }
      : {}),
    ...(options.workspaceId ? { WorkSpaceIds: [options.workspaceId] } : {}),
    ...(options.feeType
      ? {
          LineItemCategories:
            typeof options.feeType === 'string' ? [options.feeType] : options.feeType,
        }
      : {}),
    ...(options.productionStep
      ? {
          MaasTypes:
            typeof options.productionStep === 'string'
              ? [options.productionStep]
              : options.productionStep,
        }
      : {}),
  };
}

/** Callers validate their own supported date ranges; collection never widens the scope. */
export async function collectBillingPaygRows(
  api: ApiClient,
  ctx: BillingQueryContext,
  options: NormalizedBillingPaygOptions,
  nbid?: string,
): Promise<BillRow[]> {
  const common = commonParams(options, nbid ?? (await loadBillingNbid(api, ctx)), 100);
  if (options.granularity === 'day')
    return scanBills(
      api,
      ctx,
      {
        ...common,
        Granularity: 'DAILY',
        SortName: 'BillingDate',
        SortOrder: 'DESC',
        StartBillingDate: options.from,
        EndBillingDate: options.to,
      },
      options,
    );
  const rows: BillRow[] = [];
  for (let month = options.from; month <= options.to; ) {
    rows.push(
      ...(await scanBills(
        api,
        ctx,
        { ...common, Granularity: 'MONTHLY', BillingMonth: month },
        options,
        month,
      )),
    );
    const [year, number] = month.split('-').map(Number);
    month = new Date(Date.UTC(year!, number!, 1)).toISOString().slice(0, 7);
  }
  return rows;
}
interface PageIdentities {
  aliases: Map<string, string>;
  contents: Map<string, { hash: string | null; ots: string | null; content: string }>;
}
interface RowsPageSizeCache {
  pages: Map<number, BillRow[]>;
  batches: Map<number, string[]>;
  keyPositions: Map<string, number>;
  identityPositions: Map<string, number>;
}
interface RowsScopeCache extends PageIdentities {
  totalCount?: number;
  sizes: Map<number, RowsPageSizeCache>;
  queue?: Promise<void>;
}

/** An empty cache belongs to one command; account and query scopes are isolated within it. */
export interface BillingPaygPageCache {
  scopes?: WeakMap<ApiClient, Map<string, RowsScopeCache>>;
}

/** Fetch a daily page directly, using only its batch's opaque primary-key addresses. */
export async function loadBillingPaygRowsPage(
  api: ApiClient,
  ctx: BillingQueryContext,
  options: NormalizedBillingPaygOptions,
  nbid?: string,
  cache: BillingPaygPageCache = {},
): Promise<{ rows: Record<string, unknown>[]; totalCount: number }> {
  ctx.throwIfStopped();
  const { page, pageSize } = options;
  if (
    options.granularity !== 'day' ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100
  )
    throw protocolError('Invalid daily PAYG page or page size.');
  const identity = nbid ?? (await loadBillingNbid(api, ctx));
  const params = {
    ...commonParams(options, identity, pageSize),
    Granularity: 'DAILY',
    SortName: 'BillingDate',
    SortOrder: 'DESC',
    StartBillingDate: options.from,
    EndBillingDate: options.to,
  };
  cache.scopes ??= new WeakMap();
  let scopes = cache.scopes.get(api);
  if (!scopes) cache.scopes.set(api, (scopes = new Map()));
  const scopeKey = stableContent({ ...params, MaxResults: undefined });
  let scope = scopes.get(scopeKey);
  if (!scope) {
    scope = { sizes: new Map(), aliases: new Map(), contents: new Map() };
    scopes.set(scopeKey, scope);
  }
  const published = scope;
  const previous = published.queue ?? Promise.resolve();
  let release!: () => void;
  const slot = new Promise<void>((resolve) => {
    release = resolve;
  });
  published.queue = previous.then(() => slot);
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(ctx.signal.reason);
  });
  ctx.signal.addEventListener('abort', cancel, { once: true });
  try {
    ctx.throwIfStopped();
    await Promise.race([previous, stopped]);
    ctx.throwIfStopped();
    const scoped: RowsScopeCache = {
      totalCount: published.totalCount,
      aliases: new Map(published.aliases),
      contents: new Map(published.contents),
      sizes: new Map(published.sizes),
    };
    const knownSize = scoped.sizes.get(pageSize);
    const sized: RowsPageSizeCache = {
      pages: new Map(knownSize?.pages),
      batches: new Map(knownSize?.batches),
      keyPositions: new Map(knownSize?.keyPositions),
      identityPositions: new Map(knownSize?.identityPositions),
    };
    scoped.sizes.set(pageSize, sized);
    const batchStart = Math.floor((page - 1) / 5) * 5 + 1;

    async function request(currentPage: number, addressedKeys?: string[]): Promise<BillRow[]> {
      const cached = sized.pages.get(currentPage);
      if (cached) return cached;
      const raw = queryRecord(
        await ctx.run((signal) =>
          api.callFlatApi<unknown>({
            product: 'BssOpenAPI-V3',
            action: LIST_ACTION,
            params: {
              ...params,
              CurrentPage: currentPage,
              ...(addressedKeys ? { PrimaryKeys: addressedKeys } : {}),
            },
            signal,
          }),
        ),
      );
      checkBillingAuthentication(raw);
      if (
        !raw ||
        ['Code', 'code'].some(
          (key) =>
            raw[key] !== undefined &&
            !['Success', 'SUCCESS', '200', 'OK'].includes(String(raw[key])),
        ) ||
        ('Success' in raw && raw.Success !== true) ||
        ('success' in raw && raw.success !== true) ||
        (raw.Console !== undefined && raw.Console !== true) ||
        (raw.CurrentPage !== undefined && raw.CurrentPage !== currentPage) ||
        !Array.isArray(raw.Data) ||
        !Number.isSafeInteger(raw.TotalCount) ||
        Number(raw.TotalCount) < 0 ||
        raw.MaxResults !== pageSize ||
        (raw.NextToken != null &&
          (typeof raw.NextToken !== 'string' || (!addressedKeys && raw.NextToken !== ''))) ||
        (raw.NextBatchToken != null && typeof raw.NextBatchToken !== 'string') ||
        (raw.PrimaryKeys != null &&
          (!Array.isArray(raw.PrimaryKeys) ||
            raw.PrimaryKeys.some((key) => typeof key !== 'string' || !key.trim())))
      )
        throw protocolError('PAYG page response or pagination mode could not be verified.');
      const returnedKeys = (raw.PrimaryKeys ?? []) as string[];
      let totalCount = Number(raw.TotalCount);
      // An empty later batch can report zero even when the filter has matching bills.
      if (
        !addressedKeys &&
        currentPage > 1 &&
        totalCount === 0 &&
        raw.Data.length === 0 &&
        returnedKeys.length === 0
      ) {
        if (scoped.totalCount === undefined) await request(1);
        totalCount = scoped.totalCount!;
      }
      if (scoped.totalCount !== undefined && scoped.totalCount !== totalCount)
        throw protocolError('PAYG total count changed during pagination.');
      const firstPosition = (currentPage - 1) * pageSize;
      const expectedRows = Math.min(pageSize, Math.max(0, totalCount - firstPosition));
      if (
        raw.Data.length !== expectedRows ||
        (addressedKeys && expectedRows !== addressedKeys.length)
      )
        throw protocolError('PAYG page did not return the declared record count.');
      if (new Set(returnedKeys).size !== returnedKeys.length)
        throw protocolError('PAYG page primary keys are not unique.');
      const firstBatchPosition = addressedKeys ? (batchStart - 1) * pageSize : firstPosition;
      const expectedBatch = Math.min(pageSize * 5, Math.max(0, totalCount - firstBatchPosition));
      const fullKeys = addressedKeys ? sized.batches.get(batchStart)! : returnedKeys;
      const sameKeys = (left: string[], right: string[]) =>
        left.length === right.length && left.every((key, index) => key === right[index]);
      if (
        addressedKeys
          ? raw.PrimaryKeys != null &&
            !sameKeys(returnedKeys, addressedKeys) &&
            !sameKeys(returnedKeys, fullKeys)
          : returnedKeys.length !== expectedBatch
      )
        throw protocolError('PAYG batch primary-key count or addresses could not be verified.');
      if (!addressedKeys)
        for (const [offset, key] of fullKeys.entries()) {
          const position = firstBatchPosition + offset;
          if (sized.keyPositions.has(key) && sized.keyPositions.get(key) !== position)
            throw protocolError('PAYG primary key was repeated across batches.');
        }
      ctx.consumeRecords(raw.Data.length);
      const aliases = new Map(scoped.aliases);
      const contents = new Map(scoped.contents);
      const positions = new Map(sized.identityPositions);
      const pageIdentities = new Set<string>();
      const rows = raw.Data.map((value, offset) => {
        const row = queryRecord(value);
        if (!row) throw protocolError('PAYG bill item is not an object.');
        checkRowScope(row, options);
        const hash = text(row.HashKey);
        const ots = text(row.OtsKey);
        const id = billingPaygBillIdentity(row);
        const rowAliases = [hash ? `hash:${hash}` : null, ots ? `ots:${ots}` : null].filter(
          (alias): alias is string => alias !== null,
        );
        const knownIds = new Set(
          rowAliases.map((alias) => aliases.get(alias)).filter((known) => known !== undefined),
        );
        if (knownIds.size > 1)
          throw protocolError('PAYG bill identities have conflicting associations.');
        const canonical = knownIds.values().next().value ?? id;
        const content = stableContent(
          Object.fromEntries(
            Object.entries(row).filter(([key]) => key !== 'HashKey' && key !== 'OtsKey'),
          ),
        );
        const known = contents.get(canonical);
        if (
          known &&
          (known.content !== content ||
            (known.hash && hash && known.hash !== hash) ||
            (known.ots && ots && known.ots !== ots))
        )
          throw protocolError('PAYG bill identity returned conflicting contents or aliases.');
        const position = firstPosition + offset;
        if (
          pageIdentities.has(canonical) ||
          (positions.has(canonical) && positions.get(canonical) !== position)
        )
          throw protocolError('PAYG bill identity was repeated across page positions.');
        pageIdentities.add(canonical);
        positions.set(canonical, position);
        for (const alias of rowAliases) aliases.set(alias, canonical);
        contents.set(canonical, { hash: known?.hash ?? hash, ots: known?.ots ?? ots, content });
        return row;
      });
      ctx.throwIfStopped();
      scoped.totalCount = totalCount;
      scoped.aliases = aliases;
      scoped.contents = contents;
      sized.identityPositions = positions;
      if (!addressedKeys) {
        sized.batches.set(currentPage, [...fullKeys]);
        for (const [offset, key] of fullKeys.entries())
          sized.keyPositions.set(key, firstBatchPosition + offset);
      }
      sized.pages.set(currentPage, rows);
      return rows;
    }

    await request(batchStart);
    ctx.throwIfStopped();
    const totalCount = scoped.totalCount!;
    const offset = (page - batchStart) * pageSize;
    const keys = sized.batches.get(batchStart)!.slice(offset, offset + pageSize);
    const rows =
      page === batchStart ? sized.pages.get(page)! : keys.length ? await request(page, keys) : [];
    ctx.throwIfStopped();
    published.totalCount = scoped.totalCount;
    published.aliases = scoped.aliases;
    published.contents = scoped.contents;
    published.sizes = scoped.sizes;
    return { rows, totalCount };
  } finally {
    ctx.signal.removeEventListener('abort', cancel);
    release();
  }
}

export { billId as billingPaygBillId };
