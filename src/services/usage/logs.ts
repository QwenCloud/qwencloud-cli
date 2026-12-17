import type { ApiClient } from '../../api/api-client.js';
import type {
  ConsumptionLogItem,
  ConsumptionLogStatusType,
  UsageConsumptionLogsOptions,
  UsageConsumptionLogsResponse,
  ConsumptionMetric,
} from '../../types/usage-consumption.js';
import { GatewayShapeError } from '../../api/request-adapter.js';
import { normalizeConsumption } from '../../utils/consumption.js';
import {
  normalizeUsageModels,
  parseUsagePagination,
  usageUtcIso,
} from '../../utils/usage-query.js';
import { invalidArgError } from '../../utils/errors.js';
import { resolveUsageWorkspace, rethrowWorkspaceAccessError } from './workspace.js';

const API = 'zeldaEasy.bailian-telemetry.platform-model.listModelLogs';
const STATUS_LABEL: Record<ConsumptionLogStatusType, '0' | '2xx' | '4xx' | '5xx'> = {
  CANCEL: '0',
  SUCCESS: '2xx',
  CLIENT_ERROR: '4xx',
  SERVER_ERROR: '5xx',
};
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new GatewayShapeError('Invalid Usage logs response.');
  return value as Record<string, unknown>;
}
function milliseconds(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}
function usage(row: Record<string, unknown>, origin: Record<string, unknown>): ConsumptionMetric[] {
  if (Array.isArray(row.formattedUsages) && row.formattedUsages.length)
    return normalizeConsumption(row.formattedUsages);
  if (typeof origin.usage !== 'string' || !origin.usage) return [];
  try {
    const parsed = JSON.parse(origin.usage) as object;
    return normalizeConsumption(
      Object.entries(parsed)
        .filter(([, value]) => typeof value === 'number')
        .map(([key, value]) => ({ key, value, unit: null })),
    );
  } catch {
    return [];
  }
}
function item(value: unknown): ConsumptionLogItem {
  const row = object(value);
  const origin = object(row.originLog);
  return {
    requestId: typeof origin.request_id === 'string' ? origin.request_id : '',
    model: typeof origin.model === 'string' ? origin.model : '',
    createdAt: usageUtcIso(Number(origin.start_unix_timestamp) || 0),
    statusCode: Number(origin.status_code) || 0,
    usage: usage(row, origin),
    durationMs: milliseconds(origin.duration),
    firstOutputDurationMs: milliseconds(origin.first_output_duration),
    errorCode: origin.error_code ? String(origin.error_code) : null,
  };
}

export class UsageConsumptionLogsService {
  constructor(private readonly apiClient: Pick<ApiClient, 'callEnvelopeApi'>) {}
  /** Keep server rows and count together; request-id intersects the other server filters. */
  async getLogs(options: UsageConsumptionLogsOptions): Promise<UsageConsumptionLogsResponse> {
    const { page, pageSize } = parseUsagePagination(options);
    const models = normalizeUsageModels(options.models);
    const statuses = [...new Set(options.statusCodeTypes ?? [])];
    if (statuses.some((status) => !Object.hasOwn(STATUS_LABEL, status)))
      throw invalidArgError('Invalid request status filter.');
    const requestId = options.requestId?.trim();
    if (options.requestId !== undefined && !requestId)
      throw invalidArgError('Request ID must not be empty.');
    const range = options.range;
    if (
      !Number.isFinite(range.startTime) ||
      !Number.isFinite(range.endTime) ||
      range.startTime >= range.endTime
    )
      throw invalidArgError('Start time must be earlier than end time.');
    const workspace = await resolveUsageWorkspace(
      this.apiClient,
      options.workspaceId,
      options.signal,
    );
    const raw = object(
      await this.apiClient
        .callEnvelopeApi({
          api: API,
          data: {
            startTime: range.startTime,
            endTime: range.endTime,
            maxResults: pageSize,
            skip: (page - 1) * pageSize,
            ...(models.length ? { models } : {}),
            ...(statuses.length ? { statusCodeTypes: statuses } : {}),
            ...(requestId ? { modelRequestId: requestId } : {}),
          },
          responseMode: 'telemetry',
          switchAgent: workspace.tenantId,
          ...(options.signal ? { signal: options.signal } : {}),
        })
        .catch(rethrowWorkspaceAccessError),
    );
    options.signal?.throwIfAborted();
    if (raw.success === false) throw new GatewayShapeError('Usage logs query failed.');
    if (raw.list !== undefined && !Array.isArray(raw.list))
      throw new GatewayShapeError('Usage logs list must be an array.');
    const totalCount = raw.totalCount ?? 0;
    if (typeof totalCount !== 'number' || !Number.isSafeInteger(totalCount) || totalCount < 0)
      throw new GatewayShapeError('Invalid Usage logs total count.');
    const items = ((raw.list as unknown[] | undefined) ?? []).map(item);
    const totalCountUnavailable = raw.totalCount == null && items.length > 0;
    const lost = items.some((row) =>
      row.usage.some((metric) => metric.value_status === 'precision_lost'),
    );
    return {
      period: { from: range.from, to: range.to, timezone: range.timezone },
      scope: {
        kind: 'workspace',
        region: workspace.region,
        id: workspace.id,
        source: workspace.source,
        ...(workspace.name.trim() ? { name: workspace.name } : {}),
      },
      filters: {
        models,
        statusCodeTypes: statuses.map((status) => STATUS_LABEL[status]),
        requestId: requestId ?? null,
      },
      totalCount,
      ...(totalCountUnavailable ? { totalCountUnavailable: true } : {}),
      page,
      pageSize,
      hasMore: page * pageSize < totalCount,
      items,
      meta: {
        as_of: null,
        data_status: lost ? 'partial' : items.length ? 'complete' : 'empty',
        collection_status: totalCountUnavailable ? 'partial' : 'complete',
        warnings: [
          ...(lost
            ? ['Some log usage values are unavailable because numeric precision was lost.']
            : []),
          ...(totalCountUnavailable
            ? ['Total count unavailable. Use --page to check for more results.']
            : []),
        ],
      },
    };
  }
}
