import type {
  UsageDownloadReader,
  UsageRange,
  ConsumptionMetric,
  ConsumptionResult,
  UsageConsumptionBreakdownResponse,
} from '../../types/usage-consumption.js';
import { GatewayShapeError, GatewayBusinessError } from '../../api/request-adapter.js';
import { HttpResponseError, RequestTimeoutError } from '../../api/base-client.js';
import {
  normalizeConsumption,
  groupConsumption,
  aggregateConsumption,
} from '../../utils/consumption.js';
import { usageUtcIso } from '../../utils/usage-query.js';

export interface UsageMonitorSeries {
  metricName?: string;
  aggMethod?: string;
  labels?: Record<string, string>;
  points?: { timestamp: number; value?: unknown }[];
  step?: number;
}

export const usageDownloadReader: UsageDownloadReader = {
  async read(url, signal) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') throw new GatewayShapeError('Usage download requires HTTPS.');
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(
      () => controller.abort(new RequestTimeoutError(30_000, 'usage download')),
      30_000,
    );
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok)
        throw new HttpResponseError(
          response.status,
          'Usage download failed: HTTP ' + response.status,
        );
      return await response.text();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  },
};

/** Follow the frontend's inline/download choice; failed downloads never become empty success. */
export async function readUsageSeries(
  response: unknown,
  reader: UsageDownloadReader,
  signal?: AbortSignal,
): Promise<UsageMonitorSeries[]> {
  signal?.throwIfAborted();
  let payload = response;
  while (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (record.success === false)
      throw new GatewayBusinessError(
        String(record.code ?? 'QueryFailed'),
        String(record.message ?? 'Usage query failed.'),
      );
    if (typeof record.dataDownloadUrl === 'string' && record.dataDownloadUrl) {
      const body = await reader.read(record.dataDownloadUrl, signal);
      signal?.throwIfAborted();
      let downloaded: unknown;
      try {
        downloaded = JSON.parse(body);
      } catch {
        throw new GatewayShapeError('Usage download is not valid JSON.');
      }
      if (!Array.isArray(downloaded))
        throw new GatewayShapeError('Usage download must contain a series array.');
      return downloaded as UsageMonitorSeries[];
    }
    if (Array.isArray(record.originData)) return record.originData as UsageMonitorSeries[];
    if (record.data && typeof record.data === 'object') payload = record.data;
    else return [];
  }
  throw new GatewayShapeError('Invalid Usage series response.');
}

/** Retain only returned PAYG time points; fill components on each existing point. */
export function buildPaygSeries(
  series: UsageMonitorSeries[],
  range: UsageRange,
  granularity: 'minute' | 'hour' | 'day',
  stepSeconds: number,
  mapping: Record<string, string[]>,
  scope: ConsumptionResult['scope'],
): Pick<UsageConsumptionBreakdownResponse, 'rows' | 'total' | 'meta'> {
  const samples = new Map<
    string,
    { metric: string; unit: string | null; step: number; values: Map<number, ConsumptionMetric> }
  >();
  const points = new Map<number, number>();
  for (const item of series) {
    if (!item || typeof item !== 'object')
      throw new GatewayShapeError('Invalid Usage series item.');
    if (item.aggMethod === 'cumsum') continue;
    const metric = item.labels?.usage_type;
    if (!metric) continue;
    const unit = item.labels?.unit || item.labels?.usage_unit || null;
    const step = item.step ?? stepSeconds;
    if (!Number.isFinite(step) || step <= 0)
      throw new GatewayShapeError('Invalid Usage series step.');
    const values = new Map<number, ConsumptionMetric>();
    for (const point of item.points ?? []) {
      if (!Number.isFinite(point.timestamp) || !Number.isSafeInteger(point.timestamp))
        throw new GatewayShapeError('Invalid Usage point timestamp.');
      values.set(
        point.timestamp,
        normalizeConsumption([{ key: metric, unit, value: point.value }])[0],
      );
    }
    samples.set(JSON.stringify([metric, unit]), { metric, unit, step, values });
  }
  for (const sample of samples.values()) {
    for (const timestamp of sample.values.keys()) {
      const previousStep = points.get(timestamp);
      if (previousStep !== undefined && previousStep !== sample.step)
        throw new GatewayShapeError('Conflicting Usage bucket steps.');
      points.set(timestamp, sample.step);
    }
  }
  const rows = [...points]
    .sort(([a], [b]) => a - b)
    .map(([timestamp, step]) => {
      const raw = [...samples.values()].map(
        (sample) =>
          sample.values.get(timestamp) ?? { metric: sample.metric, unit: sample.unit, value: 0 },
      );
      return {
        period: { from: usageUtcIso(timestamp - step * 1000), to: usageUtcIso(timestamp) },
        displayTime: usageUtcIso(
          timestamp -
            (granularity === 'minute' ? 60 : granularity === 'hour' ? 3600 : 86400) * 1000,
        ),
        usage: groupConsumption(raw, mapping),
        raw_usage: raw,
      };
    });
  const raw = aggregateConsumption(rows.flatMap((row) => row.raw_usage));
  const lost = raw.some((item) => item.value_status === 'precision_lost');
  const meta = {
    as_of: null,
    data_status: lost
      ? ('partial' as const)
      : rows.length
        ? ('complete' as const)
        : ('empty' as const),
    collection_status: 'complete' as const,
    warnings: lost ? ['Some usage values are unavailable because numeric precision was lost.'] : [],
  };
  return {
    rows,
    meta,
    total: {
      period: { from: range.from, to: range.to, timezone: range.timezone },
      scope,
      usage: groupConsumption(raw, mapping),
      raw_usage: raw,
      meta,
    },
  };
}
