/** Query options and output contracts for consumption and usage logs. */
export type ConsumptionValue = number | string | null;

export interface ConsumptionMetric {
  metric: string;
  unit: string | null;
  value: ConsumptionValue;
  value_status?: 'precision_lost';
}

export interface UsageRange {
  from: string;
  to: string;
  timezone: string;
  startTime: number;
  endTime: number;
  /** A date-only summary end has already been expanded to the next local midnight. */
  endIsDateBoundary?: boolean;
}

export interface ConsumptionMeta {
  as_of: number | string | null;
  data_status: 'complete' | 'empty' | 'partial' | 'unavailable' | 'not_subscribed';
  collection_status: 'complete' | 'partial' | 'unavailable';
  warnings: string[];
}

export interface UsageWorkspaceIdentity {
  id: string | null;
  name?: string;
  source?: 'default' | 'explicit';
}

interface UsageWorkspaceQuery {
  workspaceId?: string;
}

export interface ConsumptionResult {
  period: Pick<UsageRange, 'from' | 'to' | 'timezone'>;
  scope: UsageWorkspaceIdentity & { type: 'workspace' | 'individual' };
  usage: ConsumptionMetric[];
  raw_usage: ConsumptionMetric[];
  meta: ConsumptionMeta;
}

export interface PaygRequestStatistics {
  /** Total requests from telemetry, independent of metered consumption. */
  request_count?: number;
}

export type UsagePaygTotal = ConsumptionResult & PaygRequestStatistics;

export interface UsagePaygOptions extends UsageWorkspaceQuery {
  range: UsageRange;
  /** Cancel all requests for an abandoned interactive page. */
  signal?: AbortSignal;
  models?: string[];
  page?: number;
  pageSize?: number;
  sortField?: 'callCount' | 'callSuccessCount';
  sortOrder?: 'asc' | 'desc' | 'none';
}

export interface UsagePaygResponse {
  period: ConsumptionResult['period'];
  filters: { models: string[]; sortField: string | null; sortOrder: string | null };
  models: (PaygRequestStatistics & { model_id: string | null; usage: ConsumptionMetric[] })[];
  total: UsagePaygTotal;
  totalCount: number;
  totalCountUnavailable?: true;
  page: number;
  pageSize: number;
  maxResults: number;
  hasMore: boolean;
  meta: ConsumptionMeta;
}

export interface UsageDownloadReader {
  read(url: string, signal?: AbortSignal): Promise<string>;
}

export interface UsageConsumptionBreakdownOptions extends UsageWorkspaceQuery {
  range: UsageRange;
  model: string;
  granularity?: 'minute' | 'hour' | 'day';
  signal?: AbortSignal;
}

export interface UsageConsumptionBreakdownResponse {
  period: ConsumptionResult['period'];
  scope: ConsumptionResult['scope'];
  model_id: string;
  granularity: 'minute' | 'hour' | 'day';
  stepSeconds: number;
  rows: {
    period: { from: string; to: string };
    displayTime: string;
    usage: ConsumptionMetric[];
    raw_usage: ConsumptionMetric[];
  }[];
  total: ConsumptionResult;
  meta: ConsumptionMeta;
}

export interface IndividualUsageRange extends UsageRange {
  granularity: 'hour' | 'day';
  stepSeconds: 3600 | 86400;
}

export interface UsageConsumptionSummaryOptions extends UsageWorkspaceQuery {
  range: UsageRange;
  /** Calendar selectors use personal day buckets and preserve an existing exclusive midnight. */
  calendarRange?: boolean;
  signal?: AbortSignal;
}

export interface ConsumptionSummarySource extends ConsumptionMeta {
  period: ConsumptionResult['period'];
  scope: UsageWorkspaceIdentity & { kind: 'workspace' | 'individual'; region: string };
}

export interface UsageConsumptionSummaryResponse {
  period: ConsumptionResult['period'];
  pay_as_you_go: ConsumptionSummarySource &
    PaygRequestStatistics & {
      usage: ConsumptionMetric[];
      raw_usage: ConsumptionMetric[];
      missingWorkspaceId?: string;
    };
  token_plan_usage: ConsumptionSummarySource & {
    granularity: 'hour' | 'day';
    stepSeconds: 3600 | 86400;
    rows: { period: { from: string; to: string }; usage: ConsumptionMetric[] }[];
  };
  meta: ConsumptionMeta;
  note: string;
}

export type ConsumptionLogStatusType = 'CANCEL' | 'SUCCESS' | 'CLIENT_ERROR' | 'SERVER_ERROR';

export interface UsageConsumptionLogsOptions extends UsageWorkspaceQuery {
  range: UsageRange;
  models?: string[];
  statusCodeTypes?: ConsumptionLogStatusType[];
  requestId?: string;
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}

export interface ConsumptionLogItem {
  requestId: string;
  model: string;
  createdAt: string;
  statusCode: number;
  usage: ConsumptionMetric[];
  durationMs: number | null;
  firstOutputDurationMs: number | null;
  errorCode: string | null;
}

export interface UsageConsumptionLogsResponse {
  period: ConsumptionResult['period'];
  scope: UsageWorkspaceIdentity & { kind: 'workspace'; region: string; id: string };
  filters: {
    models: string[];
    statusCodeTypes: ('0' | '2xx' | '4xx' | '5xx')[];
    requestId: string | null;
  };
  totalCount: number;
  totalCountUnavailable?: true;
  page: number;
  pageSize: number;
  hasMore: boolean;
  items: ConsumptionLogItem[];
  meta: ConsumptionMeta;
}
