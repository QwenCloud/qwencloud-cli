import type { UsageConsumptionLogsResponse } from '../types/usage-consumption.js';
import { formatConsumptionMetric } from './usage-consumption.js';
interface UsageLogsViewModel {
  periodLabel: string;
  totalCount: number;
  page: number;
  pageSize: number;
  pageCount: number;
  isEmpty: boolean;
  items: {
    time: string;
    shortTime: string;
    requestId: string;
    model: string;
    statusCode: number;
    statusColor: 'green' | 'red';
    latencyDisplay: string;
    firstOutputDisplay: string;
    usage: string;
    errorCode: string | null;
  }[];
}

function duration(ms: number | null): string {
  return ms === null ? '-' : (ms / 1000).toFixed(2) + 's';
}

/** Keep backend quantities intact in JSON while applying only the frontend's human display rules. */
export function buildConsumptionLogsViewModel(
  data: UsageConsumptionLogsResponse,
): UsageLogsViewModel {
  return {
    periodLabel: data.period.from + ' → ' + data.period.to + ' (' + data.period.timezone + ')',
    totalCount: data.totalCount,
    page: data.page,
    pageSize: data.pageSize,
    pageCount: Math.max(1, Math.ceil(data.totalCount / data.pageSize)),
    isEmpty: !data.items.length,
    items: data.items.map((item) => ({
      time: item.createdAt.replace('T', ' ') || '-',
      shortTime: item.createdAt.match(/T(\d{2}:\d{2}:\d{2})/)?.[1] ?? '-',
      requestId: item.requestId || '-',
      model: item.model || '-',
      statusCode: item.statusCode,
      statusColor: item.statusCode === 0 || item.statusCode === 200 ? 'green' : 'red',
      latencyDisplay: duration(item.durationMs),
      firstOutputDisplay: duration(item.firstOutputDurationMs),
      usage:
        item.usage
          .filter((metric) => String(metric.value) !== '0')
          .map((metric) => formatConsumptionMetric(metric, 'detail', String(metric.value ?? 'N/A')))
          .join('\n') || '-',
      errorCode: item.errorCode,
    })),
  };
}
