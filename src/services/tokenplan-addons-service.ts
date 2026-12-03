import type { ApiClient } from '../api/api-client.js';
import { BillingQueryContext } from './billing-query.js';
import { GatewayShapeError } from '../api/request-adapter.js';
import { parseSoloAddons } from '../api/parsers/solo-addons.js';
import {
  parseTeamAddons,
  TEAM_ADDON_STATES,
  ACTIVE_TEAM_ADDON_STATES,
} from '../api/parsers/team-addons.js';
import { addonRecord, addonTimestamp, assertAddonCommodity } from '../api/parsers/addons-shared.js';

import { isTokenPlanIndividualTier } from '../types/tokenplan-tiers.js';
import { site } from '../site.js';
import {
  API_TOKENPLAN_SOLO_ADDONS,
  API_TOKENPLAN_SOLO_SUBSCRIPTION,
  API_ACTION_QUERY_SUBSCRIPTION_PACKS,
  API_PRODUCT_MODEL_STUDIO,
  API_PRODUCT_BSS,
  API_ACTION_GET_USER_INSTANCE_SUMMARY,
  API_VERSION_USER_INSTANCE_SUMMARY,
} from '../types/api-routes.js';
import type {
  AddonDiagnostic,
  AddonParent,
  ParsedAddonPage,
  TokenPlanAddon,
  TokenPlanAddonsOptions,
  TokenPlanAddonsResult,
} from '../types/tokenplan-addons.js';
import { CliError } from '../utils/errors.js';
import type { ExitCode } from '../utils/exit-codes.js';
import { safeSubscriptionDiagnostic, safeSubscriptionError } from './subscription-diagnostics.js';

type QueryOptions = TokenPlanAddonsOptions & {
  page: number;
  pageSize: number;
  status: NonNullable<TokenPlanAddonsOptions['status']>;
};
// Personal add-ons cap transport pages at 50; CLI display pages remain 1–100.
const SOLO_API_PAGE_SIZE_MAX = 50;
const apiPageSize = (options: QueryOptions): number =>
  options.edition === 'individual' ? SOLO_API_PAGE_SIZE_MAX : options.pageSize;

type ParentResult = {
  parent: AddonParent | null;
  diagnostics: AddonDiagnostic[];
  exitCode: ExitCode;
};

function checkAddonCancellation(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new CliError({
      code: 'INTERRUPTED',
      message: 'Token Plan add-on query cancelled.',
      exitCode: 130,
    });
}

export function validateTokenPlanAddonsOptions(options: TokenPlanAddonsOptions): QueryOptions {
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 10;
  const status = options.status ?? (options.edition === 'team' ? 'active' : 'all');
  const invalid = (message: string): never => {
    throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: 4 });
  };
  if (!['individual', 'team'].includes(options.edition))
    invalid('Invalid add-on options. Use --edition individual|team.');
  const allowedStatuses =
    options.edition === 'individual' ? ['active', 'all'] : ['active', 'expired', 'refunded', 'all'];
  if (!allowedStatuses.includes(status))
    invalid(
      `Invalid add-on options. --status '${status}' is not supported; --edition ${options.edition} supports ${allowedStatuses.join(', ')}.`,
    );
  if (!Number.isSafeInteger(page) || page < 1)
    invalid('Invalid add-on options. Use a positive integer --page.');
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100)
    invalid('Invalid add-on options. Use --page-size 1–100.');
  if (!Number.isSafeInteger(page * pageSize))
    invalid('Invalid add-on options. Use --page and --page-size whose product is a safe integer.');
  if (
    options.addonId !== undefined &&
    (typeof options.addonId !== 'string' ||
      !options.addonId.trim() ||
      options.addonId !== options.addonId.trim())
  )
    invalid(
      'Invalid add-on options. Use a non-empty --addon-id without leading or trailing spaces.',
    );
  return { ...options, page, pageSize, status };
}

function failure(scope: AddonDiagnostic['scope'], api: string, error: unknown) {
  if (error instanceof Error && /network|fetch failed|ECONN|ENOTFOUND/i.test(error.message))
    error = new CliError({
      code: 'NETWORK_ERROR',
      message: 'The service could not be reached. Check your network connection.',
      exitCode: 3,
    });
  const safe = safeSubscriptionError(error, 'Token Plan add-on query is unavailable.');
  return {
    diagnostic: { ...safeSubscriptionDiagnostic(api, safe), scope },
    exitCode: safe.exitCode === 4 ? 1 : safe.exitCode,
  };
}

function soloParent(value: unknown): AddonParent | null {
  const envelope = addonRecord(value);
  if (envelope.code !== 'SUCCESS' || envelope.success !== true)
    throw new GatewayShapeError('Unverified parent subscription');
  if (envelope.data == null) return null;
  const data = addonRecord(envelope.data);
  const commodityCode = site.features.tokenPlanCommodityCodes.soloBuy;
  assertAddonCommodity(data, commodityCode);
  if (data.status === 'INVALID') return null;
  if (data.status !== 'VALID' || !isTokenPlanIndividualTier(data.specCode))
    throw new GatewayShapeError('Unknown parent subscription');
  const core = {
    subscriptionId:
      typeof data.instanceCode === 'string' && data.instanceCode.trim() ? data.instanceCode : null,
    endAt: addonTimestamp(data.endTime),
  };
  if (!core.subscriptionId) throw new GatewayShapeError('Missing parent subscription identity');
  return { ...core, edition: 'individual', commodityCode, tier: data.specCode, status: 'active' };
}

function hasTeamParent(value: unknown, ctx: BillingQueryContext): boolean {
  const commodityCode = site.features.tokenPlanCommodityCodes.teams;
  let rows: unknown = value;
  if (!Array.isArray(value)) {
    const envelope = addonRecord(value);
    assertAddonCommodity(envelope, commodityCode);
    if (
      (envelope.Success !== undefined && envelope.Success !== true) ||
      (envelope.Code !== undefined &&
        !['200', 'Success', 'SUCCESS'].includes(String(envelope.Code)))
    )
      throw new GatewayShapeError('Unverified team parent');
    if (
      Object.hasOwn(envelope, 'Data') &&
      Object.hasOwn(envelope, 'data') &&
      JSON.stringify(envelope.Data) !== JSON.stringify(envelope.data)
    )
      throw new GatewayShapeError('Conflicting team parent');
    rows = envelope.Data ?? envelope.data;
  }
  if (!Array.isArray(rows)) throw new GatewayShapeError('Missing team parent summary');
  ctx.consumeRecords(rows.length);
  let active = false;
  for (const raw of rows) {
    const item = addonRecord(raw);
    assertAddonCommodity(item, commodityCode);
    if (
      typeof item.SpecType !== 'string' ||
      !['standard', 'pro', 'max'].includes(item.SpecType.toLowerCase())
    )
      throw new GatewayShapeError('Unknown team parent tier');
    const quantity = item.Quantity ?? 1;
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 0)
      throw new GatewayShapeError('Invalid team subscription quantity');
    active ||= quantity > 0;
  }
  return active;
}

export class TokenPlanAddonsService {
  constructor(private readonly apiClient: ApiClient) {}

  async list(input: TokenPlanAddonsOptions): Promise<TokenPlanAddonsResult> {
    const options = validateTokenPlanAddonsOptions(input);
    checkAddonCancellation(options.signal);
    const ctx = new BillingQueryContext(options.signal);
    try {
      const [parent, addons] = await Promise.allSettled([
        this.loadParent(options, ctx),
        this.loadItems(options, ctx),
      ]);
      checkAddonCancellation(options.signal);
      const diagnostics: AddonDiagnostic[] = [];
      const exitCodes: ExitCode[] = [];
      if (parent.status === 'fulfilled') {
        diagnostics.push(...parent.value.diagnostics);
        exitCodes.push(parent.value.exitCode);
      } else {
        const error = failure(
          'parent',
          options.edition === 'individual'
            ? API_TOKENPLAN_SOLO_SUBSCRIPTION
            : API_ACTION_GET_USER_INSTANCE_SUMMARY,
          parent.reason,
        );
        diagnostics.push(error.diagnostic);
        exitCodes.push(error.exitCode);
      }
      if (addons.status === 'fulfilled') diagnostics.push(...addons.value.diagnostics);
      else {
        const error = failure(
          'items',
          options.edition === 'individual'
            ? API_TOKENPLAN_SOLO_ADDONS
            : API_ACTION_QUERY_SUBSCRIPTION_PACKS,
          addons.reason,
        );
        diagnostics.push(error.diagnostic);
        exitCodes.push(error.exitCode);
      }
      const page = addons.status === 'fulfilled' ? addons.value : null;
      return {
        parent: parent.status === 'fulfilled' ? parent.value.parent : null,
        items: page && page.items.length > 0 ? page.items : null,
        pagination: {
          page: options.page,
          pageSize: options.pageSize,
          totalCount: page?.totalCount ?? null,
          hasMore: page ? options.page * options.pageSize < page.totalCount : null,
        },
        completeness:
          diagnostics.length === 0
            ? 'complete'
            : parent.status === 'fulfilled' || addons.status === 'fulfilled'
              ? 'partial'
              : 'unknown',
        diagnostics,
        exitCode: exitCodes.includes(2) ? 2 : (exitCodes.find((code) => code !== 0) ?? 0),
      };
    } finally {
      ctx.close();
    }
  }

  private async loadParent(options: QueryOptions, ctx: BillingQueryContext): Promise<ParentResult> {
    const diagnostics: AddonDiagnostic[] = [];
    if (options.edition === 'individual') {
      const parent = await ctx.run((signal) =>
        this.apiClient.callCsDataApi({
          api: API_TOKENPLAN_SOLO_SUBSCRIPTION,
          data: { commodityCode: site.features.tokenPlanCommodityCodes.soloBuy },
          signal,
          parse: soloParent,
        }),
      );
      if (parent && !parent.endAt)
        diagnostics.push({
          scope: 'parent',
          api: API_TOKENPLAN_SOLO_SUBSCRIPTION,
          errorCode: 'UNKNOWN_PARENT_END',
          errorMessage: 'Parent end time could not be verified.',
        });
      return { parent, diagnostics, exitCode: 0 };
    }
    const summary = await ctx.run((signal) =>
      this.apiClient.callFlatApi<unknown>({
        product: API_PRODUCT_BSS,
        action: API_ACTION_GET_USER_INSTANCE_SUMMARY,
        version: API_VERSION_USER_INSTANCE_SUMMARY,
        params: { ProductCode: site.features.tokenPlanCommodityCodes.teams },
        signal,
      }),
    );
    if (!hasTeamParent(summary, ctx)) return { parent: null, diagnostics, exitCode: 0 };
    const parent: AddonParent = {
      subscriptionId: null,
      commodityCode: site.features.tokenPlanCommodityCodes.teams,
      edition: 'team',
      tier: null,
      status: 'active',
      endAt: null,
    };
    try {
      const response = addonRecord(
        await ctx.run((signal) =>
          this.apiClient.callFlatApi<unknown>({
            product: API_PRODUCT_BSS,
            action: 'GetSeatSubscriptionSummary',
            params: { productCode: parent.commodityCode },
            signal,
          }),
        ),
      );
      if (
        (response.Success !== undefined && response.Success !== true) ||
        (response.Code !== undefined &&
          !['200', 'Success', 'SUCCESS'].includes(String(response.Code)))
      )
        throw new GatewayShapeError('Unverified team parent end time');
      assertAddonCommodity(response, parent.commodityCode);
      const data = Object.hasOwn(response, 'Data') ? addonRecord(response.Data) : response;
      assertAddonCommodity(data, parent.commodityCode);
      parent.endAt = addonTimestamp(data.EndTime);
      if (!parent.endAt) throw new GatewayShapeError('Unknown team parent end time');
      return { parent, diagnostics, exitCode: 0 };
    } catch (error) {
      const failed = failure('parent', 'GetSeatSubscriptionSummary', error);
      return { parent, diagnostics: [failed.diagnostic], exitCode: failed.exitCode };
    }
  }

  private async fetchPage(
    options: QueryOptions,
    page: number,
    ctx: BillingQueryContext,
  ): Promise<ParsedAddonPage> {
    const result =
      options.edition === 'individual'
        ? await ctx.run((signal) =>
            this.apiClient.callCsDataApi({
              api: API_TOKENPLAN_SOLO_ADDONS,
              data: {
                commodityCode: site.features.tokenPlanCommodityCodes.soloAddon,
                status: ['ACTIVE'],
                pageNum: page,
                pageSize: apiPageSize(options),
              },
              signal,
              parse: parseSoloAddons,
            }),
          )
        : parseTeamAddons(
            await ctx.run((signal) =>
              this.apiClient.callFlatApi<unknown>({
                product: API_PRODUCT_MODEL_STUDIO,
                action: API_ACTION_QUERY_SUBSCRIPTION_PACKS,
                params: {
                  PageNo: page,
                  PageSize: options.pageSize,
                  SortType: 'GMT_MODIFIED_DESC',
                  ...(options.addonId ? { InstanceCode: options.addonId } : {}),
                  ...(options.status === 'all'
                    ? {}
                    : {
                        statusListStr: JSON.stringify(
                          options.status === 'active'
                            ? ACTIVE_TEAM_ADDON_STATES
                            : TEAM_ADDON_STATES[options.status],
                        ),
                      }),
                },
                signal,
              }),
            ),
          );
    ctx.consumeRecords(result.items.length);
    if (result.page !== page || result.pageSize !== apiPageSize(options))
      throw new GatewayShapeError('Add-on page did not advance as requested');
    if (
      options.edition === 'team' &&
      options.status === 'active' &&
      result.teamSortKeys?.some(
        (key) => !ACTIVE_TEAM_ADDON_STATES.some((state) => state === key.status),
      )
    )
      throw new GatewayShapeError('Active add-on status filter was not honored');
    if (
      options.edition === 'team' &&
      options.status !== 'all' &&
      result.items.some((item) => item.status !== 'unknown' && item.status !== options.status)
    )
      throw new GatewayShapeError('Add-on status filter was not honored');
    if (options.edition === 'team' && options.addonId) {
      const fullId = `${site.features.tokenPlanCommodityCodes.addon}-${options.addonId}`;
      if (result.items.some((item) => item.addonId !== options.addonId && item.addonId !== fullId))
        throw new GatewayShapeError('Add-on ID filter was not honored');
    }
    return result;
  }

  private async loadItems(
    options: QueryOptions,
    ctx: BillingQueryContext,
  ): Promise<ParsedAddonPage> {
    const slice = (result: ParsedAddonPage): ParsedAddonPage => ({
      ...result,
      page: options.page,
      pageSize: options.pageSize,
      items: result.items.slice(
        (options.page - 1) * options.pageSize,
        options.page * options.pageSize,
      ),
    });
    if (options.edition === 'team' && options.status !== 'active' && !options.addonId) {
      const result = await this.fetchPage(options, options.page, ctx);
      const expected = Math.max(
        0,
        Math.min(options.pageSize, result.totalCount - (options.page - 1) * options.pageSize),
      );
      if (
        result.items.length !== expected ||
        new Set(result.items.map((item) => item.addonId)).size !== result.items.length
      )
        throw new GatewayShapeError('Incomplete team add-on page');
      return result;
    }
    const records = new Map<
      string,
      {
        item: TokenPlanAddon;
        fingerprint: string;
        sortKey?: NonNullable<ParsedAddonPage['teamSortKeys']>[number];
      }
    >();
    const diagnostics: AddonDiagnostic[] = [];
    let total: number | undefined;
    for (let page = 1; page <= 200; page++) {
      ctx.throwIfStopped();
      const result = await this.fetchPage(options, page, ctx);
      if (total !== undefined && result.totalCount !== total)
        throw new GatewayShapeError('Add-on total changed during scan');
      total = result.totalCount;
      const previous = records.size;
      result.items.forEach((item, index) => {
        const existing = records.get(item.addonId);
        const fingerprint = result.fingerprints[index]!;
        if (existing && existing.fingerprint !== fingerprint)
          throw new GatewayShapeError('Conflicting duplicate add-on');
        records.set(item.addonId, { item, fingerprint, sortKey: result.teamSortKeys?.[index] });
      });
      diagnostics.push(...result.diagnostics);
      if (records.size > total) throw new GatewayShapeError('Inconsistent add-on total');
      if (records.size === total) {
        const entries = [...records.values()];
        // Active cards sort globally by availability and purchase time, independently of Credit cycles.
        if (options.edition === 'team' && options.status === 'active') {
          const availability = (entry: (typeof entries)[number]): number =>
            entry.sortKey?.status === 'LIMIT' || entry.item.remainingCredits === '0'
              ? 1
              : entry.item.remainingCredits === null
                ? 2
                : 0;
          const purchaseTime = (entry: (typeof entries)[number]): number =>
            entry.sortKey?.purchaseAt ? Date.parse(entry.sortKey.purchaseAt) : Infinity;
          entries.sort(
            (a, b) => availability(a) - availability(b) || purchaseTime(a) - purchaseTime(b),
          );
        }
        let items = entries.map((entry) => entry.item);
        if (options.edition === 'individual')
          items.sort(
            (a, b) =>
              (a.remainingCredits === null ? 2 : a.remainingCredits === '0' ? 1 : 0) -
                (b.remainingCredits === null ? 2 : b.remainingCredits === '0' ? 1 : 0) ||
              (a.startAt ? Date.parse(a.startAt) : Infinity) -
                (b.startAt ? Date.parse(b.startAt) : Infinity),
          );
        if (options.addonId) {
          const exact = items.filter((item) => item.addonId === options.addonId);
          if (exact.length > 0 || options.addonId.startsWith('sfm_')) {
            items = exact;
          } else {
            const commodity =
              options.edition === 'individual'
                ? site.features.tokenPlanCommodityCodes.soloAddon
                : site.features.tokenPlanCommodityCodes.addon;
            const fullId = `${commodity}-${options.addonId}`;
            items = items.filter((item) => item.addonId === fullId);
            if (options.edition === 'team' && items.length === 0) {
              return this.loadItems({ ...options, addonId: fullId }, ctx);
            }
          }
        }
        return slice({ ...result, items, totalCount: items.length, fingerprints: [], diagnostics });
      }
      if (records.size === previous || result.items.length < apiPageSize(options))
        throw new GatewayShapeError('Incomplete add-on scan');
    }
    throw new GatewayShapeError('Add-on scan limit exceeded');
  }
}
