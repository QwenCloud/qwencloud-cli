/** Read PAYG totals, model pages and time series for the selected workspace. */
import type { ApiClient } from '../../api/api-client.js';
import type {
  UsagePaygOptions,
  UsagePaygResponse,
  UsagePaygTotal,
  UsageRange,
  UsageDownloadReader,
  UsageConsumptionBreakdownOptions,
  UsageConsumptionBreakdownResponse,
} from '../../types/usage-consumption.js';
import {
  DEFAULT_USAGE_MAPPING,
  groupConsumption,
  isUsageIncomplete,
  normalizeConsumption,
} from '../../utils/consumption.js';
import {
  normalizeUsageModels,
  parseUsagePagination,
  resolveUsageGranularity,
} from '../../utils/usage-query.js';
import { invalidArgError } from '../../utils/errors.js';
import { usageDownloadReader, readUsageSeries, buildPaygSeries } from './series.js';
import {
  consumptionWorkspaceScope,
  resolveUsageWorkspace,
  rethrowWorkspaceAccessError,
  type ResolvedUsageWorkspace,
  UsageWorkspaceError,
} from './workspace.js';

const API_PREFIX = 'zeldaEasy.bailian-telemetry.platform-model.';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid telemetry business response.');
  return value as Record<string, unknown>;
}

function requestStatistics(callCount: unknown): Pick<UsagePaygTotal, 'request_count'> {
  return typeof callCount === 'number' && Number.isSafeInteger(callCount) && callCount >= 0
    ? { request_count: callCount }
    : {};
}

function decodeList(
  response: unknown,
  skip: number,
  pageSize: number,
): Pick<UsagePaygResponse, 'totalCount' | 'totalCountUnavailable'> & {
  rows: UsagePaygResponse['models'];
} {
  const data = object(response);
  const list = Array.isArray(data.list) ? data.list : [];
  const count = data.totalCount ?? data.total;
  const hasTotal = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;
  const page = hasTotal ? list.slice(0, Math.min(pageSize, Math.max(0, count - skip))) : list;
  const rows = page.map((item) => {
    const row = object(item);
    return {
      model_id: typeof row.model === 'string' ? row.model : null,
      usage: normalizeConsumption(row.usages),
      ...requestStatistics(row.callCount),
    };
  });
  const totalCount = hasTotal ? count : rows.length;
  return {
    rows,
    totalCount,
    ...(!hasTotal && rows.length ? { totalCountUnavailable: true } : {}),
  };
}

export class UsageTelemetryService {
  private mapping?: { tenantId: number; result: Promise<Record<string, string[]>> };
  private totalSnapshot?: { key: string; result: Promise<Omit<UsagePaygTotal, 'scope'>> };

  constructor(
    private readonly apiClient: Pick<ApiClient, 'callEnvelopeApi'>,
    private readonly reader: UsageDownloadReader = usageDownloadReader,
  ) {}

  private call(
    tenantId: number,
    name: string,
    data: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.apiClient
      .callEnvelopeApi({
        api: API_PREFIX + name,
        data,
        switchAgent: tenantId,
        responseMode: 'telemetry',
        ...(signal ? { signal } : {}),
      })
      .catch(rethrowWorkspaceAccessError);
  }

  private getMapping(tenantId: number, signal?: AbortSignal): Promise<Record<string, string[]>> {
    if (this.mapping?.tenantId === tenantId) return this.mapping.result;
    const result = this.call(tenantId, 'getModelUsageConfig', {}, signal)
      .then((response) => {
        const raw = object(response).usageUnitMapping;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_USAGE_MAPPING;
        const entries = Object.entries(raw).filter(
          ([, values]) =>
            Array.isArray(values) && values.every((value) => typeof value === 'string'),
        );
        return entries.length
          ? (Object.fromEntries(
              entries.map(([key, values]) => [key === 'times' ? 'apiCalls' : key, values]),
            ) as Record<string, string[]>)
          : DEFAULT_USAGE_MAPPING;
      })
      .catch(() => DEFAULT_USAGE_MAPPING);
    this.mapping = { tenantId, result };
    return result;
  }

  async getPaygTotal(
    range: UsageRange,
    models?: string[],
    signal?: AbortSignal,
    resolvedWorkspace?: ResolvedUsageWorkspace,
  ): Promise<UsagePaygTotal> {
    const workspace =
      resolvedWorkspace ?? (await resolveUsageWorkspace(this.apiClient, undefined, signal));
    return this.getWorkspaceTotal(workspace, range, models, signal);
  }

  private async getWorkspaceTotal(
    workspace: ResolvedUsageWorkspace,
    range: UsageRange,
    models?: string[],
    signal?: AbortSignal,
  ): Promise<UsagePaygTotal> {
    const key = JSON.stringify([
      workspace.id,
      workspace.tenantId,
      range.startTime,
      range.endTime,
      normalizeUsageModels(models),
    ]);
    if (this.totalSnapshot?.key !== key) {
      this.totalSnapshot = { key, result: this.fetchPaygTotal(workspace, range, models, signal) };
    }
    const snapshot = this.totalSnapshot;
    let reusable = false;
    try {
      const total = await snapshot.result;
      reusable = !isUsageIncomplete(total.meta);
      return { ...total, scope: consumptionWorkspaceScope(workspace) };
    } finally {
      // A late failure or imprecise total must not evict a newer request for the same range.
      if (!reusable && this.totalSnapshot === snapshot) this.totalSnapshot = undefined;
    }
  }

  private async fetchPaygTotal(
    workspace: ResolvedUsageWorkspace,
    range: UsageRange,
    models?: string[],
    signal?: AbortSignal,
  ): Promise<Omit<UsagePaygTotal, 'scope'>> {
    const ids = normalizeUsageModels(models);
    const [response, mapping] = await Promise.all([
      this.call(
        workspace.tenantId,
        'getModelStatistic',
        {
          startTime: range.startTime,
          endTime: range.endTime,
          ...(ids.length ? { models: ids } : {}),
          usageMetricFilters: [{ aggMethod: 'sum' }],
        },
        signal,
      ),
      this.getMapping(workspace.tenantId, signal),
    ]);
    const data = object(response);
    const raw = normalizeConsumption(data.usages);
    const usage = groupConsumption(raw, mapping);
    const lost = raw.some((item) => item.value_status === 'precision_lost');
    return {
      period: { from: range.from, to: range.to, timezone: range.timezone },
      usage,
      raw_usage: raw,
      ...requestStatistics(data.callCount),
      meta: {
        as_of: null,
        data_status: lost ? 'partial' : raw.length || usage.length ? 'complete' : 'empty',
        collection_status: 'complete',
        warnings: lost
          ? ['Some usage values are unavailable because numeric precision was lost.']
          : [],
      },
    };
  }

  async getPaygUsage(options: UsagePaygOptions): Promise<UsagePaygResponse> {
    const { page, pageSize } = parseUsagePagination(options);
    const skip = (page - 1) * pageSize;
    const models = normalizeUsageModels(options.models);
    const sortField = options.sortField ?? 'callCount';
    const sortOrder = options.sortOrder ?? 'desc';
    if (
      !['callCount', 'callSuccessCount'].includes(sortField) ||
      !['asc', 'desc', 'none'].includes(sortOrder)
    )
      throw invalidArgError('Invalid PAYG sorting.');
    const { range, signal } = options;
    const workspace = await resolveUsageWorkspace(this.apiClient, options.workspaceId, signal);
    const [listResult, totalResult] = await Promise.allSettled([
      this.call(
        workspace.tenantId,
        'listModelStatisticData',
        {
          startTime: range.startTime,
          endTime: range.endTime,
          ...(models.length ? { models } : {}),
          skip,
          maxResults: pageSize,
          ...(sortOrder === 'none' ? {} : { sortField, sortOrder: sortOrder.toUpperCase() }),
          usageMetricFilters: [{ aggMethod: 'sum' }],
        },
        signal,
      ).then((response) => decodeList(response, skip, pageSize)),
      this.getWorkspaceTotal(workspace, range, models, signal),
    ]);
    // allSettled would otherwise convert an aborted request into a partial page.
    signal?.throwIfAborted();
    for (const result of [listResult, totalResult])
      if (result.status === 'rejected' && result.reason instanceof UsageWorkspaceError)
        throw result.reason;
    if (listResult.status === 'rejected' && totalResult.status === 'rejected')
      throw listResult.reason;
    const total: UsagePaygTotal =
      totalResult.status === 'fulfilled'
        ? totalResult.value
        : {
            period: { from: range.from, to: range.to, timezone: range.timezone },
            scope: consumptionWorkspaceScope(workspace),
            usage: [],
            raw_usage: [],
            meta: {
              as_of: null,
              data_status: 'unavailable',
              collection_status: 'unavailable',
              warnings: ['PAYG Total query failed.'],
            },
          };
    const { rows, totalCount, totalCountUnavailable } =
      listResult.status === 'fulfilled' ? listResult.value : { rows: [], totalCount: 0 };
    return {
      period: total.period,
      filters: {
        models,
        sortField: sortOrder === 'none' ? null : sortField,
        sortOrder: sortOrder === 'none' ? null : sortOrder,
      },
      models: rows,
      total,
      totalCount,
      ...(totalCountUnavailable ? { totalCountUnavailable } : {}),
      page,
      pageSize,
      maxResults: pageSize,
      hasMore: !totalCountUnavailable && page * pageSize < totalCount,
      meta: {
        ...total.meta,
        data_status:
          listResult.status === 'rejected' ||
          totalResult.status === 'rejected' ||
          total.meta.data_status === 'partial' ||
          rows.some((row) => row.usage.some((item) => item.value_status === 'precision_lost'))
            ? 'partial'
            : rows.length || total.meta.data_status === 'complete'
              ? 'complete'
              : 'empty',
        collection_status:
          listResult.status === 'rejected' ||
          totalResult.status === 'rejected' ||
          totalCountUnavailable
            ? 'partial'
            : 'complete',
        warnings: [
          ...total.meta.warnings,
          ...(listResult.status === 'rejected' ? ['PAYG model list query failed.'] : []),
          ...(totalCountUnavailable
            ? ['Total count unavailable. Use --page to check for more results.']
            : []),
        ],
      },
    };
  }

  async getPaygBreakdown(
    options: UsageConsumptionBreakdownOptions,
  ): Promise<UsageConsumptionBreakdownResponse> {
    options.signal?.throwIfAborted();
    const model = normalizeUsageModels(options.model)[0];
    if (!model) throw invalidArgError('Missing required option: --model <id>');
    const { granularity, stepSeconds } = resolveUsageGranularity(
      options.range,
      options.granularity,
    );
    const workspace = await resolveUsageWorkspace(
      this.apiClient,
      options.workspaceId,
      options.signal,
    );
    const [response, mapping] = await Promise.all([
      this.call(
        workspace.tenantId,
        'getModelMonitorDataWithOss',
        {
          startTime: options.range.startTime,
          endTime: options.range.endTime,
          models: [model],
          step: stepSeconds,
          metricFilters: [
            {
              metricName: 'model_usage',
              aggMethod: 'sum',
              handlers: ['ModelUsageGroupByUsageUnit'],
            },
          ],
        },
        options.signal,
      ),
      this.getMapping(workspace.tenantId, options.signal),
    ]);
    const series = await readUsageSeries(response, this.reader, options.signal);
    const result = buildPaygSeries(
      series,
      options.range,
      granularity,
      stepSeconds,
      mapping,
      consumptionWorkspaceScope(workspace),
    );
    return {
      period: result.total.period,
      scope: result.total.scope,
      model_id: model,
      granularity,
      stepSeconds,
      ...result,
    };
  }
}
