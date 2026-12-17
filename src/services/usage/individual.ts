/** Group personal usage by the requested local hours or calendar days. */
import type {
  ConsumptionMetric,
  IndividualUsageRange,
  UsageConsumptionSummaryResponse,
} from '../../types/usage-consumption.js';
import type { UsageMonitorSeries } from './series.js';
import { GatewayShapeError } from '../../api/request-adapter.js';
import {
  aggregateConsumption,
  normalizeConsumption,
  uncachedInputConsumption,
} from '../../utils/consumption.js';
import { nextLocalMidnight, usageUtcIso } from '../../utils/usage-query.js';

const TOKEN_METRICS = ['total_tokens', 'input_tokens', 'cached_tokens', 'output_tokens'] as const;
const ADDITIONAL_METRICS = new Set([
  'image_tokens',
  'video_tokens',
  'characters',
  'duration',
  'output_image_count',
  'video_count',
]);

function individualBuckets(range: IndividualUsageRange): Map<number, number> {
  const startsByEnd = new Map<number, number>();
  for (let start = range.startTime; start < range.endTime; ) {
    const next =
      range.granularity === 'day' && range.timezone !== 'UTC'
        ? nextLocalMidnight(new Date(start)).getTime()
        : start + range.stepSeconds * 1000;
    // Half-hour clock changes can leave a shorter final hour.
    const end = Math.min(next, range.endTime);
    startsByEnd.set(end, start);
    start = end;
  }
  return startsByEnd;
}

/** Select a request step in seconds that divides every displayed interval. */
export function individualHistoryStep(range: IndividualUsageRange): number {
  let step: number = range.stepSeconds;
  for (const [end, start] of individualBuckets(range)) {
    const seconds = (end - start) / 1000;
    if (seconds === range.stepSeconds) continue;
    // Use a common divisor so no individual sample has to be split.
    step = Math.min(step, 3600);
    for (let remainder = seconds; remainder; ) {
      [step, remainder] = [remainder, step % remainder];
    }
  }
  return step;
}

// Each point is a sum over [start, end). Never split one across two displayed hours.
function containingHour(range: IndividualUsageRange, start: number, end: number): number {
  const width = range.stepSeconds * 1000;
  const offset = Math.floor((start - range.startTime) / width);
  const hour = range.startTime + offset * width;
  if (hour < range.startTime || end > Math.min(hour + width, range.endTime))
    throw new GatewayShapeError('Personal usage does not align with the requested hours.');
  return hour;
}

/** Follow the personal chart's right-edge timestamps and preserve precise quantities. */
export function buildIndividualSeries(
  series: UsageMonitorSeries[],
  range: IndividualUsageRange,
  requestStep: number,
): Pick<UsageConsumptionSummaryResponse['token_plan_usage'], 'rows' | 'data_status' | 'warnings'> {
  const startsByEnd = individualBuckets(range);
  const hasClockChange = requestStep < range.stepSeconds;
  const buckets = new Map<number, ConsumptionMetric[]>();
  const units = new Set<string>();
  for (const item of series) {
    if (!item || typeof item !== 'object')
      throw new GatewayShapeError('Invalid personal usage series.');
    const metric = item.labels?.usage_type;
    if (item.aggMethod !== 'sum' || !metric) continue;
    const isBaseToken = TOKEN_METRICS.includes(metric as (typeof TOKEN_METRICS)[number]);
    if (!isBaseToken && !ADDITIONAL_METRICS.has(metric)) continue;
    const step = item.step ?? requestStep;
    if (!Number.isFinite(step) || step <= 0)
      throw new GatewayShapeError('Invalid personal usage step.');
    const unit = item.labels?.unit || item.labels?.usage_unit || (isBaseToken ? 'tokens' : null);
    if (isBaseToken && unit) units.add(unit);
    for (const point of item.points ?? []) {
      if (!Number.isSafeInteger(point.timestamp))
        throw new GatewayShapeError('Invalid personal usage timestamp.');
      const fixedStart = point.timestamp - step * 1000;
      let start = fixedStart;
      if (point.timestamp <= range.startTime || fixedStart >= range.endTime) continue;
      if (hasClockChange && range.granularity === 'hour') {
        start = containingHour(range, fixedStart, point.timestamp);
      } else if (hasClockChange) {
        const midnight = new Date(fixedStart).setHours(0, 0, 0, 0);
        const dayEnd = nextLocalMidnight(new Date(midnight)).getTime();
        if (step < range.stepSeconds && point.timestamp <= dayEnd) {
          start = midnight;
        } else {
          const alignedStart = startsByEnd.get(point.timestamp);
          // A fixed-step point spanning local dates cannot be split from its aggregate.
          if (step < range.stepSeconds || alignedStart === undefined)
            throw new GatewayShapeError('Personal daily usage does not align with local dates.');
          start = alignedStart;
        }
      }
      if (start < range.startTime || start >= range.endTime) continue;
      const value = normalizeConsumption([{ key: metric, unit, value: point.value }])[0];
      if (value.value === null && !value.value_status) {
        if (!isBaseToken) continue;
        value.value = 0;
      }
      buckets.set(start, [...(buckets.get(start) ?? []), value]);
    }
  }
  if (!units.size) units.add('tokens');
  let lost = false;
  const rows: UsageConsumptionSummaryResponse['token_plan_usage']['rows'] = [];
  for (const [end, start] of startsByEnd) {
    const values = aggregateConsumption(buckets.get(start) ?? []);
    const usage = [...units].flatMap((unit) => {
      const metrics = TOKEN_METRICS.map(
        (metric) =>
          values.find((item) => item.metric === metric && item.unit === unit) ?? {
            metric,
            unit,
            value: 0,
          },
      );
      const input = metrics[1];
      const cached = metrics[2];
      const precisionLost =
        input.value_status === 'precision_lost' || cached.value_status === 'precision_lost';
      return [
        metrics[0],
        input,
        {
          metric: 'uncached_input_tokens',
          unit,
          value: uncachedInputConsumption(input.value, cached.value),
          ...(precisionLost ? { value_status: 'precision_lost' as const } : {}),
        },
        cached,
        metrics[3],
      ];
    });
    usage.push(...values.filter(({ metric }) => ADDITIONAL_METRICS.has(metric)));
    lost ||= usage.some((item) => item.value_status === 'precision_lost');
    rows.push({
      period: { from: usageUtcIso(start), to: usageUtcIso(end) },
      usage,
    });
  }
  return {
    rows,
    data_status: lost ? 'partial' : buckets.size ? 'complete' : 'empty',
    warnings: lost
      ? ['Some personal usage values are unavailable because numeric precision was lost.']
      : [],
  };
}
