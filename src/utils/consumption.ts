/** Normalize usage metrics and evaluate collection completeness. */
import type {
  ConsumptionMeta,
  ConsumptionMetric,
  ConsumptionValue,
} from '../types/usage-consumption.js';

/**
 * Keep the retry prompt and exit status in sync even when every row was fetched.
 * @param meta Collection and measurement status for the page or shared total.
 * @returns Whether a failed read or lost precision left the result incomplete.
 */
export function isUsageIncomplete(meta: ConsumptionMeta): boolean {
  return meta.collection_status !== 'complete' || meta.data_status === 'partial';
}

export const DEFAULT_USAGE_MAPPING: Record<string, string[]> = {
  tokens: ['total_tokens'],
  count: ['image_count', 'audio_count', 'video_count'],
  seconds: ['video_duration', 'duration', 'seconds'],
  characters: ['characters'],
  apiCalls: ['count'],
};

function decimal(value: string): { integer: bigint; scale: number } | null {
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(value.trim());
  if (!match || value.length > 2000) return null;
  const exponent = Number(match[4] ?? 0);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 1000) return null;
  const fraction = match[3] ?? '';
  const scale = fraction.length - exponent;
  let integer = BigInt(match[2] + fraction);
  if (scale < 0) integer *= 10n ** BigInt(-scale);
  return { integer: match[1] === '-' ? -integer : integer, scale: Math.max(scale, 0) };
}

function renderDecimal(integer: bigint, scale: number): string {
  const sign = integer < 0 ? '-' : '';
  const digits = (integer < 0 ? -integer : integer).toString().padStart(scale + 1, '0');
  if (!scale) return sign + digits;
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return sign + digits.slice(0, -scale) + (fraction ? '.' + fraction : '');
}

/** Add quantities without converting precise decimal strings to floating point. */
export function sumConsumption(values: ConsumptionValue[]): ConsumptionValue {
  if (values.some((value) => value === null)) return null;
  const parsed = values.map((value) => decimal(String(value)));
  if (parsed.some((value) => value === null)) return null;
  const scale = Math.max(0, ...parsed.map((value) => value!.scale));
  const integer = parsed.reduce(
    (sum, value) => sum + value!.integer * 10n ** BigInt(scale - value!.scale),
    0n,
  );
  const text = renderDecimal(integer, scale);
  const number = Number(text);
  const roundTrip = Number.isFinite(number) ? decimal(String(number)) : null;
  if (
    values.every((value) => typeof value === 'number') &&
    Math.abs(number) <= Number.MAX_SAFE_INTEGER &&
    roundTrip &&
    renderDecimal(roundTrip.integer, roundTrip.scale) === text
  )
    return number;
  return text;
}

export function consumptionText(value: ConsumptionValue): string {
  if (value === null) return 'N/A';
  const parsed = decimal(String(value));
  return parsed ? renderDecimal(parsed.integer, parsed.scale) : 'N/A';
}

/** Derive uncached input exactly, retaining unavailable values and clamping negatives to zero. */
export function uncachedInputConsumption(
  input: ConsumptionValue,
  cached: ConsumptionValue,
): ConsumptionValue {
  if (input === null || cached === null) return null;
  const parsed = decimal(String(cached));
  if (!parsed) return null;
  const negative =
    typeof cached === 'number' ? -cached : renderDecimal(-parsed.integer, parsed.scale);
  const result = sumConsumption([input, negative]);
  if (result === null) return null;
  return decimal(String(result))!.integer < 0 ? 0 : result;
}

export function normalizeConsumption(raw: unknown): ConsumptionMetric[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): ConsumptionMetric[] => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    if (typeof item.key !== 'string' || !item.key) return [];
    const source = item.value;
    const precisionLost =
      typeof source === 'number' && Number.isInteger(source) && !Number.isSafeInteger(source);
    const value =
      typeof source === 'number' && Number.isFinite(source) && !precisionLost
        ? source
        : typeof source === 'string' && decimal(source)
          ? source
          : null;
    return [
      {
        metric: item.key,
        unit: typeof item.unit === 'string' && item.unit ? item.unit : null,
        value,
        ...(precisionLost ? { value_status: 'precision_lost' as const } : {}),
      },
    ];
  });
}

/** Categories follow metric keys; equal category names do not merge different units. */
export function groupConsumption(
  metrics: ConsumptionMetric[],
  mapping = DEFAULT_USAGE_MAPPING,
): ConsumptionMetric[] {
  const categories = new Map<string, string>();
  for (const [category, keys] of Object.entries(mapping))
    for (const key of keys) categories.set(key, category === 'times' ? 'apiCalls' : category);
  const groups = new Map<string, ConsumptionMetric[]>();
  for (const item of metrics) {
    const name = categories.get(item.metric);
    if (!name) continue;
    const key = JSON.stringify([name, item.unit]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups].map(([key, items]) => {
    const [metric, unit] = JSON.parse(key) as [string, string | null];
    const lost = items.some((item) => item.value_status === 'precision_lost');
    return {
      metric,
      unit,
      value: lost ? null : sumConsumption(items.map((item) => item.value ?? 0)),
      ...(lost ? { value_status: 'precision_lost' as const } : {}),
    };
  });
}

/** Sum matching original metrics while preserving units and known precision loss. */
export function aggregateConsumption(metrics: ConsumptionMetric[]): ConsumptionMetric[] {
  const groups = new Map<string, ConsumptionMetric[]>();
  for (const item of metrics) {
    const key = JSON.stringify([item.metric, item.unit]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((items) => {
    const lost = items.some((item) => item.value_status === 'precision_lost');
    return {
      metric: items[0].metric,
      unit: items[0].unit,
      value: lost ? null : sumConsumption(items.map((item) => item.value ?? 0)),
      ...(lost ? { value_status: 'precision_lost' as const } : {}),
    };
  });
}
