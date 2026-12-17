import { stripVTControlCharacters } from 'node:util';
import type {
  ConsumptionMeta,
  ConsumptionMetric,
  ConsumptionResult,
  UsageWorkspaceIdentity,
} from '../types/usage-consumption.js';
import { consumptionText } from '../utils/consumption.js';

type UsageMetricKind = 'detail' | 'grouped';

const TOKEN_LABELS: Record<string, string> = {
  total_tokens: 'Total tokens',
  input_tokens: 'Input tokens',
  uncached_input_tokens: 'Uncached input tokens',
  output_tokens: 'Output tokens',
  cached_tokens: 'Cached tokens',
  cache_creation_input_tokens: 'Cache creation input tokens',
  reasoning_tokens: 'Reasoning tokens',
  image_tokens: 'Image tokens',
  audio_tokens: 'Audio tokens',
  video_tokens: 'Video tokens',
};

const DURATION_LABELS: Record<string, string> = {
  duration: 'Duration',
  seconds: 'Duration',
  video_duration: 'Video duration',
  input_video_duration: 'Input video duration',
  output_video_duration: 'Output video duration',
};

const DETAIL_LABELS: Record<string, string> = {
  ...TOKEN_LABELS,
  ...DURATION_LABELS,
  characters: 'Characters',
};

const MEDIA_COUNTS: Record<string, string> = {
  image_count: 'Image count',
  input_image_count: 'Input images',
  output_image_count: 'Output images',
  audio_count: 'Audio count',
  video_count: 'Video count',
};

const CALL_COUNTS: Record<string, string> = {
  count: 'API calls',
  code_interpreter_count: 'Code interpreter calls',
  i2i_search_count: 'Image-to-image search calls',
  t2i_search_count: 'Text-to-image search calls',
  web_extractor_count: 'Web extractor calls',
  web_search_count: 'Web search calls',
};

const GROUP_LABELS: Record<string, string> = {
  tokens: 'Tokens',
  count: 'Media count',
  seconds: 'Duration',
  characters: 'Characters',
  apiCalls: 'API calls',
  tool_count: 'Tool calls',
};

const UNIT_ALIASES: Record<string, string> = {
  token: 'tokens',
  tokens: 'tokens',
  count: 'items',
  counts: 'items',
  time: 'items',
  times: 'items',
  个数: 'items',
  次数: 'items',
  张: 'items',
  second: 'seconds',
  seconds: 'seconds',
  秒: 'seconds',
  秒数: 'seconds',
  character: 'characters',
  characters: 'characters',
  字符: 'characters',
  字符数: 'characters',
};

function lookup(mapping: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(mapping, key) ? mapping[key] : undefined;
}

export function paygDetailCategory(metric: string) {
  if (Object.hasOwn(TOKEN_LABELS, metric)) return 'tokens';
  if (Object.hasOwn(DURATION_LABELS, metric)) return 'duration';
  if (Object.hasOwn(MEDIA_COUNTS, metric)) return 'media';
  if (metric === 'characters') return 'characters';
  if (Object.hasOwn(CALL_COUNTS, metric)) return 'calls';
  return 'other';
}

export function displayUsageMetric(item: ConsumptionMetric, kind: UsageMetricKind = 'detail') {
  const key = item.metric;
  const grouped = kind === 'grouped';
  const mediaCount = grouped ? key === 'count' : Object.hasOwn(MEDIA_COUNTS, key);
  const callCount = grouped
    ? key === 'apiCalls' || key === 'tool_count'
    : Object.hasOwn(CALL_COUNTS, key);
  const label = grouped
    ? lookup(GROUP_LABELS, key)
    : (lookup(MEDIA_COUNTS, key) ?? lookup(CALL_COUNTS, key) ?? lookup(DETAIL_LABELS, key));
  const normalized = lookup(UNIT_ALIASES, item.unit?.trim().toLowerCase() ?? '') ?? item.unit;
  const unit = callCount && normalized === 'items' ? 'calls' : normalized;
  return {
    label: label ?? key,
    unit,
    inlineUnit: (mediaCount && unit === 'items') || (callCount && unit === 'calls') ? null : unit,
  };
}

export function formatConsumptionMetric(
  item: ConsumptionMetric,
  kind: UsageMetricKind = 'detail',
  value = consumptionText(item.value),
): string {
  const { label, inlineUnit } = displayUsageMetric(item, kind);
  return label + ': ' + value + (inlineUnit ? ' ' + inlineUnit : '');
}

export function formatConsumption(
  metrics: ConsumptionMetric[],
  kind: UsageMetricKind = 'detail',
): string {
  return metrics.length
    ? metrics.map((item) => formatConsumptionMetric(item, kind)).join('\n')
    : '-';
}

export function usageDataNotice(meta: ConsumptionMeta): string[] {
  if (meta.data_status === 'unavailable') return ['Usage data is unavailable.'];
  if (meta.data_status === 'partial' || meta.collection_status !== 'complete')
    return ['Usage data may be incomplete.'];
  if (meta.data_status === 'not_subscribed') return ['Not subscribed to Personal Token Plan.'];
  return [];
}

export function usageUpdatedLine(value: ConsumptionMeta['as_of'], timezone: string): string {
  return 'Updated: ' + formatUsageTime(value, timezone);
}

export function usageWorkspaceLine(scope: UsageWorkspaceIdentity, region?: string): string {
  const safeLabel = (value: string | null | undefined) =>
    stripVTControlCharacters(value ?? '')
      .replace(/\p{Cc}+/gu, ' ')
      .trim();
  const name = safeLabel(scope.name);
  const id = safeLabel(scope.id);
  const details = [name && id && name !== id ? `ID: ${id}` : '', scope.source ?? ''].filter(
    Boolean,
  );
  return `Workspace: ${name || id || 'Unavailable'}${region ? ` / ${region}` : ''}${details.length ? ` (${details.join('; ')})` : ''}`;
}

export function consumptionContext(result: ConsumptionResult, region?: string): string {
  return (
    formatUsageTime(result.period.from, result.period.timezone) +
    ' → ' +
    formatUsageTime(result.period.to, result.period.timezone) +
    '\n' +
    usageWorkspaceLine(result.scope, region) +
    '\n' +
    usageUpdatedLine(result.meta.as_of, result.period.timezone)
  );
}

/** Convert only timestamps with a known offset; preserve the exact fractional seconds. */
export function formatUsageTime(
  value: string | number | null,
  timezone: string,
  preserveFraction = true,
): string {
  if (value === null) return 'N/A';
  const raw = String(value);
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw))
    return raw;
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return raw;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
    const fraction = preserveFraction
      ? (raw.match(/(\.\d+)(?:Z|[+-]\d{2}:?\d{2})$/i)?.[1] ?? '')
      : '';
    return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}${fraction}`;
  } catch {
    return raw;
  }
}

export function usageTimeNote(period: ConsumptionResult['period']): string {
  if (period.timezone === 'UTC') return 'Times: UTC.';
  const offsets = [period.from, period.to].flatMap((value) => {
    try {
      const label = new Intl.DateTimeFormat('en', {
        timeZone: period.timezone,
        timeZoneName: 'longOffset',
      })
        .formatToParts(new Date(value))
        .find((item) => item.type === 'timeZoneName')?.value;
      return label
        ? [
            label
              .replace('GMT', 'UTC')
              .replace(/([+-])0(\d)/, '$1$2')
              .replace(/:00$/, ''),
          ]
        : [];
    } catch {
      return [];
    }
  });
  const unique = [...new Set(offsets)];
  return `Times: ${period.timezone}${unique.length ? ' (' + unique.join('/') + ')' : ''}.`;
}
