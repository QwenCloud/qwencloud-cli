import type { BreakdownGroupBy, ChargeType } from '../../types/billing-extra.js';
import { CliError } from '../../utils/errors.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { integerOption } from '../../utils/integer-option.js';

type AnalysisGranularity = 'day' | 'month';

const VALID_GROUP_BY: BreakdownGroupBy[] = ['model', 'api-key'];
const VALID_CHARGE_INPUT = ['all', 'subscription', 'payg'] as const;
const CHARGE_TYPE_MAP: Record<string, ChargeType> = {
  subscription: 'prepaid',
  payg: 'postpaid',
  all: 'all',
};
const VALID_GRANULARITY: AnalysisGranularity[] = ['day', 'month'];

function invalidEnum(flag: string, value: string, valid: readonly string[]): never {
  throw new CliError({
    code: 'INVALID_ARGUMENT',
    message: `Invalid value "${value}" for --${flag}. Valid values: ${valid.join(', ')}`,
    exitCode: EXIT_CODES.INVALID_ARGUMENT,
  });
}

export function parseGroupBy(raw: unknown, fallback: BreakdownGroupBy = 'model'): BreakdownGroupBy {
  if (raw === undefined) return fallback;
  if (typeof raw === 'string' && (VALID_GROUP_BY as string[]).includes(raw)) {
    return raw as BreakdownGroupBy;
  }
  invalidEnum('group-by', String(raw), VALID_GROUP_BY);
}

export function parseChargeType(raw: unknown, fallback: ChargeType = 'all'): ChargeType {
  if (raw === undefined) return fallback;
  if (typeof raw === 'string' && Object.hasOwn(CHARGE_TYPE_MAP, raw)) {
    return CHARGE_TYPE_MAP[raw];
  }
  invalidEnum('charge-type', String(raw), VALID_CHARGE_INPUT);
}

export function parseGranularity(
  raw: unknown,
  fallback: AnalysisGranularity = 'day',
): AnalysisGranularity {
  if (raw === undefined) return fallback;
  if (typeof raw === 'string' && (VALID_GRANULARITY as string[]).includes(raw)) {
    return raw as AnalysisGranularity;
  }
  invalidEnum('granularity', String(raw), VALID_GRANULARITY);
}

export function defaultMonthRange(): { from: string; to: string } {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  return { from: `${yyyy}-${mm}-01`, to: formatYMD(now) };
}

export function defaultCurrentMonthCycle(): { from: string; to: string } {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  return { from: ym, to: ym };
}

export function clampTop(raw: unknown, fallback = 10): number {
  return integerOption(raw, '--top', fallback, 20);
}

function formatYMD(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
