import { invalidArgError } from './errors.js';
import type { UsageRange, IndividualUsageRange } from '../types/usage-consumption.js';

export interface UsageTimeOptions {
  from?: string;
  to?: string;
  period?: string;
  days?: string | number;
}

export const USAGE_PAYG_PAGE_SIZES = ['10', '20', '50'];

export const USAGE_LOG_PERIODS = [
  'today',
  'yesterday',
  'week',
  '1h',
  '3h',
  '6h',
  '24h',
  '7d',
  '14d',
];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type UsageKind = 'summary' | 'payg' | 'breakdown' | 'logs';

function utcMidnight(date: Date): Date {
  const value = new Date(date);
  value.setUTCHours(0, 0, 0, 0);
  return value;
}

function localMidnight(date: Date): Date {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
}

function previousDays(date: Date, days: number): Date {
  const value = new Date(date);
  value.setDate(value.getDate() - days);
  return value;
}

export function nextLocalMidnight(date: Date): Date {
  return localMidnight(previousDays(date, -1));
}

function localHourStart(date: Date): Date {
  // Keep the original occurrence when a local hour repeats at the clock change.
  const elapsed = (date.getMinutes() * 60 + date.getSeconds()) * 1000 + date.getMilliseconds();
  return new Date(date.getTime() - elapsed);
}

function parseDate(value: string, end: boolean): Date {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnly) {
    const [year, month, day] = dateOnly.slice(1).map(Number);
    const result = new Date(year, month - 1, day);
    if (
      result.getFullYear() !== year ||
      result.getMonth() !== month - 1 ||
      result.getDate() !== day
    )
      throw invalidArgError('Invalid date. Use YYYY-MM-DD or RFC3339.');
    return end ? nextLocalMidnight(result) : result;
  }
  if (
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(
      value,
    )
  )
    throw invalidArgError('Invalid date. Use YYYY-MM-DD or RFC3339 with an offset.');
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw invalidArgError('Invalid date.');
  const calendar = value.slice(0, 10);
  parseDate(calendar, false);
  return result;
}

/** Resolve one immutable range before authentication, paging or any business request. */
export function resolveUsageRange(
  options: UsageTimeOptions,
  kind: UsageKind,
  now = new Date(),
): UsageRange {
  if (!Number.isFinite(now.getTime())) throw invalidArgError('Invalid current time.');
  const hasFrom = options.from !== undefined;
  const hasTo = options.to !== undefined;
  const endIsDateBoundary = hasTo && /^\d{4}-\d{2}-\d{2}$/.test(options.to!);
  if (hasFrom !== hasTo) throw invalidArgError('--from and --to must be provided together.');
  const selectors =
    Number(hasFrom || hasTo) +
    Number(options.period !== undefined) +
    Number(options.days !== undefined);
  if (selectors > 1) throw invalidArgError('Use only one of --period, --days or --from/--to.');
  let from: Date;
  let to = new Date(now);
  if (hasFrom && hasTo) {
    from = parseDate(options.from!, false);
    to = parseDate(options.to!, true);
    const earliest = localMidnight(previousDays(now, 13));
    const tomorrow = nextLocalMidnight(now);
    if (from < earliest)
      throw invalidArgError('Start date must be within the last 14 local calendar dates.');
    if (from >= tomorrow || to > tomorrow || (!endIsDateBoundary && to >= tomorrow))
      throw invalidArgError('Explicit dates must not be tomorrow or later.');
  } else if (options.days !== undefined) {
    if (kind !== 'payg' && kind !== 'breakdown')
      throw invalidArgError('--days is not supported by this command.');
    from = previousDays(now, positiveInteger(options.days, '--days', 14));
  } else {
    const period = options.period ?? (kind === 'logs' ? 'default' : 'week');
    if (/^(1|3|6|24)h$/.test(period))
      from = new Date(now.getTime() - Number(period.slice(0, -1)) * HOUR);
    else if (period === 'today') {
      from = localMidnight(now);
      to = nextLocalMidnight(now);
    } else if (period === 'yesterday') {
      from = localMidnight(previousDays(now, 1));
      to = localMidnight(now);
    } else if (period === 'week') from = localMidnight(previousDays(now, 6));
    else if (kind === 'logs' && /^(7|14)d$/.test(period))
      from = previousDays(now, Number(period.slice(0, -1)));
    else if (kind === 'logs' && period === 'default' && options.period === undefined)
      from = new Date(now.getTime() - 14 * DAY);
    else
      throw invalidArgError(
        'Invalid period. Use 1h, 3h, 6h, 24h, today, yesterday or week' +
          (kind === 'logs' ? ', 7d or 14d.' : '.'),
      );
  }
  const startTime = from.getTime();
  const endTime = to.getTime();
  if (startTime >= endTime) throw invalidArgError('Start time must be earlier than end time.');
  const offsetChange = (to.getTimezoneOffset() - from.getTimezoneOffset()) * 60_000;
  if (selectors !== 0 && endTime - startTime - offsetChange > 14 * DAY)
    throw invalidArgError('Time range cannot exceed 14 local days.');
  return {
    from: usageUtcIso(startTime),
    to: usageUtcIso(endTime),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    startTime,
    endTime,
    // An explicit RFC3339 midnight still denotes a selected hour.
    ...(kind === 'summary' && endIsDateBoundary ? { endIsDateBoundary } : {}),
  };
}

/** Preserve milliseconds so the displayed range is the exact backend range. */
export function usageUtcIso(ms: number): string {
  const value = new Date(ms);
  return Number.isFinite(value.getTime()) ? value.toISOString().replace(/\.000Z$/, 'Z') : '';
}

function positiveInteger(
  value: string | number,
  flag: string,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const text = String(value);
  if (!/^\d+$/.test(text)) throw invalidArgError(`${flag} must be a positive integer.`);
  const result = Number(text);
  if (!Number.isSafeInteger(result) || result < 1 || result > max)
    throw invalidArgError(`${flag} must be an integer from 1 to ${max}.`);
  return result;
}

export function parseUsagePagination(
  options: { page?: string | number; pageSize?: string | number },
  allowedPageSizes?: readonly string[],
): { page: number; pageSize: number } {
  const page = positiveInteger(options.page ?? 1, '--page');
  const rawPageSize = options.pageSize ?? 20;
  const pageSize = allowedPageSizes
    ? Number(rawPageSize)
    : positiveInteger(rawPageSize, '--page-size', 50);
  if (
    allowedPageSizes &&
    (!/^\d+$/.test(String(rawPageSize)) || !allowedPageSizes.includes(String(pageSize)))
  )
    throw invalidArgError(`--page-size must be one of: ${allowedPageSizes.join(', ')}.`);
  if (!Number.isSafeInteger((page - 1) * pageSize))
    throw invalidArgError('Page offset is too large.');
  return { page, pageSize };
}

export function parseUsageWorkspaceId(value?: unknown): string | undefined {
  if (value === undefined) return undefined;
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.startsWith('-') || /[\s,\p{Cc}]/u.test(id))
    throw invalidArgError('--workspace requires one non-empty workspace ID.');
  return id;
}

export function normalizeUsageModels(value?: string | string[]): string[] {
  if (value === undefined) return [];
  const list = (Array.isArray(value) ? value : [value]).map((item) => item.trim());
  if (list.some((item) => !item)) throw invalidArgError('Model ID must not be empty.');
  return [...new Set(list)];
}

export function resolveUsageGranularity(
  range: UsageRange,
  value?: string,
): { granularity: 'minute' | 'hour' | 'day'; stepSeconds: number } {
  const span = range.endTime - range.startTime;
  const allowed =
    span <= HOUR
      ? ['minute']
      : span <= DAY
        ? ['minute', 'hour']
        : span <= 7 * DAY
          ? ['hour', 'day']
          : ['day'];
  const defaultValue = span < 6 * HOUR ? 'minute' : span <= DAY ? 'hour' : 'day';
  const granularity = value ?? defaultValue;
  if (!allowed.includes(granularity))
    throw invalidArgError(`Allowed granularity for this range: ${allowed.join(', ')}.`);
  return {
    granularity: granularity as 'minute' | 'hour' | 'day',
    stepSeconds: granularity === 'minute' ? 60 : granularity === 'hour' ? 3600 : 86400,
  };
}

/** Expand personal history as the frontend selector does, before either summary request. */
export function resolveIndividualUsageRange(
  range: UsageRange,
  calendarRange = false,
): IndividualUsageRange {
  if (
    !Number.isFinite(range.startTime) ||
    !Number.isFinite(range.endTime) ||
    range.startTime >= range.endTime
  )
    throw invalidArgError('Start time must be earlier than end time.');
  let from = new Date(range.startTime);
  let to = new Date(range.endTime);
  const local = range.timezone !== 'UTC';
  let granularity: 'hour' | 'day' = 'day';
  if (!calendarRange) {
    if (local) from = localHourStart(from);
    else from.setUTCMinutes(0, 0, 0);
    if (!range.endIsDateBoundary) {
      if (local) to = localHourStart(to);
      else to.setUTCMinutes(0, 0, 0);
      to = new Date(to.getTime() + HOUR);
    }
    if (to.getTime() - from.getTime() <= DAY) granularity = 'hour';
    else {
      const midnight = local ? localMidnight : utcMidnight;
      from = midnight(new Date(range.startTime));
      if (!range.endIsDateBoundary) {
        const endMidnight = midnight(new Date(range.endTime));
        to = local ? nextLocalMidnight(endMidnight) : new Date(endMidnight.getTime() + DAY);
      }
    }
  }
  const offsetChange = local ? (to.getTimezoneOffset() - from.getTimezoneOffset()) * 60_000 : 0;
  if (to.getTime() - from.getTime() - offsetChange > 14 * DAY)
    throw invalidArgError(
      `Personal Token Plan range cannot exceed 14 ${local ? 'local' : 'UTC'} days after expansion.`,
    );
  return {
    from: usageUtcIso(from.getTime()),
    to: usageUtcIso(to.getTime()),
    timezone: range.timezone,
    startTime: from.getTime(),
    endTime: to.getTime(),
    granularity,
    stepSeconds: granularity === 'hour' ? 3600 : 86400,
  };
}
