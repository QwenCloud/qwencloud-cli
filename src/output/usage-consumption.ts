import type {
  ConsumptionResult,
  ConsumptionSummarySource,
  UsagePaygResponse,
  UsageConsumptionBreakdownResponse,
  UsageConsumptionLogsResponse,
  UsageConsumptionSummaryResponse,
} from '../types/usage-consumption.js';
import { site } from '../site.js';

export function consumptionScope(scope: ConsumptionResult['scope']) {
  return publicUsageScope({
    kind: scope.type,
    region: site.defaults.region,
    id: scope.id,
    name: scope.name,
    source: scope.source,
  });
}

function consumptionTotal(total: ConsumptionResult) {
  return {
    usage: total.usage,
    data_status: total.meta.data_status,
    raw_usage: total.raw_usage,
  };
}

function publicUsageScope({ kind, region, id, name, source }: ConsumptionSummarySource['scope']) {
  return { kind, region, id, ...(name ? { name } : {}), ...(source ? { source } : {}) };
}

export const TOKEN_PLAN_WORKSPACE_NOTE =
  'Not filtered by workspace; changing or omitting --workspace does not affect this data.';

export function toUsageSummaryJson(data: UsageConsumptionSummaryResponse) {
  const { missingWorkspaceId: _missingWorkspaceId, ...payg } = data.pay_as_you_go;
  return {
    ...data,
    pay_as_you_go: { ...payg, scope: publicUsageScope(payg.scope) },
    token_plan_usage: { ...data.token_plan_usage, note: TOKEN_PLAN_WORKSPACE_NOTE },
  };
}

export function toUsageLogsJson(data: UsageConsumptionLogsResponse) {
  const { totalCountUnavailable: _totalCountUnavailable, ...logs } = data;
  return { ...logs, scope: publicUsageScope(logs.scope) };
}

/** Project the command contract without altering the quantities or source metadata. */
export function toUsagePaygJson(data: UsagePaygResponse) {
  return {
    period: data.period,
    scope: consumptionScope(data.total.scope),
    filters: data.filters,
    pay_as_you_go: {
      models: data.models,
      total: {
        ...consumptionTotal(data.total),
        ...(data.total.request_count === undefined
          ? {}
          : { request_count: data.total.request_count }),
      },
      totalCount: data.totalCount,
      page: data.page,
      pageSize: data.pageSize,
      hasMore: data.hasMore,
      maxResults: data.maxResults,
    },
    meta: data.meta,
  };
}

export function toUsageBreakdownJson(data: UsageConsumptionBreakdownResponse) {
  return {
    model_id: data.model_id,
    scope: consumptionScope(data.scope),
    period: data.period,
    granularity: data.granularity,
    stepSeconds: data.stepSeconds,
    rows: data.rows,
    total: consumptionTotal(data.total),
    meta: data.meta,
  };
}
