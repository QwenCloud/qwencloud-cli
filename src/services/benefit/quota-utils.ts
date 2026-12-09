import type {
  Capacity,
  Quota,
  QuotaFilter,
  QuotaInstance,
  QuotaResult,
} from '../../types/benefit.js';
import {
  addDecimals,
  compareDecimals,
  divideDecimals,
  multiplyDecimals,
  subtractDecimals,
} from '../../utils/benefit-values.js';

export function isUnfilteredEmptyQuota(data: QuotaResult): boolean {
  return (
    data.collectionCompleteness === 'complete' &&
    data.filters.model === null &&
    !data.filters.models?.length &&
    data.filters.status === null &&
    data.items.length === 0 &&
    data.unresolvedItems.length === 0
  );
}

function unitKey(
  unit: string | null,
  category?: string,
): { key: string; factor: string; known: boolean } | null {
  if (!unit) return null;
  const key = unit
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, ' ');
  if (
    ['token', 'tokens', 'thousand tokens', 'tenthousand tokens', 'ten thousand tokens'].includes(
      key,
    )
  )
    return {
      key: 'tokens',
      factor: key.includes('thousand') ? (key.startsWith('ten') ? '10000' : '1000') : '1',
      known: true,
    };
  if (['word', 'words', '字', '万字', 'tenthousand word', 'ten thousand word'].includes(key))
    return {
      key: 'words',
      factor: key.includes('thousand') || key === '万字' ? '10000' : '1',
      known: true,
    };
  if (['second', 'seconds', '秒'].includes(key))
    return { key: 'seconds', factor: '1', known: true };
  if (['count', '次', '次数', '个', 'units'].includes(key))
    return { key: 'units', factor: '1', known: true };
  if (key === 'piece')
    return {
      key:
        category && /image|visual/i.test(category)
          ? 'images'
          : category && /audio|speech/i.test(category)
            ? 'calls'
            : unit,
      factor: '1',
      known: true,
    };
  return { key: unit, factor: '1', known: false };
}

function capacityValue(
  cap: Capacity,
  initial: Capacity,
  category?: string,
): { value: string; unit: string } | null {
  const declared = unitKey(cap.baseUnit, category),
    shown = unitKey(cap.showUnit, category),
    initialShown = unitKey(initial.showUnit, category);
  if (declared && shown && declared.key !== shown.key) return null;
  const known = declared ?? shown;
  if (!known || cap.baseValue === null) return null;
  if (known.known) return { value: cap.baseValue, unit: known.key };
  if (
    !initialShown ||
    initial.baseValue === null ||
    initial.showValue === null ||
    compareDecimals(initial.baseValue, '0') !== 1 ||
    initialShown.key !== known.key
  )
    return null;
  const value = divideDecimals(
    multiplyDecimals(cap.baseValue, initial.showValue),
    initial.baseValue,
  );
  return value === null ? null : { value, unit: initialShown.key };
}
export function quotaForInstances(instances: QuotaInstance[], category?: string): Quota {
  const empty: Quota = { remaining: null, total: null, used: null, unit: null };
  if (!instances.length) return empty;
  const totals: string[] = [],
    remain: string[] = [];
  let unit: string | null = null;
  for (const instance of instances) {
    const init = capacityValue(instance.initCapacity, instance.initCapacity, category),
      curr = capacityValue(instance.currCapacity, instance.initCapacity, category);
    if (!init || !curr || init.unit !== curr.unit || (unit !== null && init.unit !== unit))
      return empty;
    unit = init.unit;
    totals.push(init.value);
    remain.push(curr.value);
  }
  const total = addDecimals(totals),
    remaining = addDecimals(remain);
  return { total, remaining, used: subtractDecimals(total, remaining), unit };
}
export function flagsForInstances(instances: QuotaInstance[], now: number) {
  const dates = instances
    .filter((i) => i.rawStatus === 'valid' && i.endTime !== null)
    .map((i) => new Date(i.endTime!).getTime())
    .filter(Number.isFinite);
  const days = dates.length ? Math.ceil((Math.max(...dates) - now) / 86400000) : null;
  const lowBalance =
    instances.length > 0 &&
    instances.every((i) => {
      const initial = i.initCapacity.baseValue,
        current = i.currCapacity.baseValue;
      // Compare scaled decimals before rounding at the 80% and 100% boundaries.
      return (
        compareDecimals(initial, '0') === 1 &&
        compareDecimals(current, '0') === 1 &&
        (compareDecimals(
          multiplyDecimals(subtractDecimals(initial, current), '100'),
          multiplyDecimals(initial, '80'),
        ) ?? -1) >= 0
      );
    });
  return {
    eligible: instances.some((i) => i.rawStatus === 'valid'),
    expired: instances.some((i) => i.rawStatus === 'expire'),
    exhausted: instances.some((i) => i.rawStatus === 'exhaust'),
    expiringSoon: days !== null && days >= 0 && days <= 7,
    lowBalance,
  };
}

export function matchesQuotaStatus(instances: QuotaInstance[], status: QuotaFilter, now: number) {
  const flags = flagsForInstances(instances, now);
  if (status === 'expiring-soon') return flags.expiringSoon;
  if (status === 'low-balance') return flags.lowBalance;
  return flags[status];
}

export function modelQuotaDetails(groups: QuotaResult['items'], observedAt: string) {
  const now = Date.parse(observedAt);
  return groups.flatMap(({ modelCode, instances }) =>
    instances.map((instance) => {
      const quota = instance.quota;
      const { expiringSoon, lowBalance } = flagsForInstances([instance], now);
      const complete =
        modelCode !== null &&
        quota.total !== null &&
        instance.instanceName !== null &&
        instance.status !== null &&
        instance.startTime !== null &&
        (instance.endTime !== null || instance.rawEndTime === null);
      return {
        ...instance,
        modelCode: modelCode ?? null,
        quota,
        warningFlags: { expiringSoon, lowBalance },
        fieldCompleteness: complete ? ('complete' as const) : ('incomplete' as const),
      };
    }),
  );
}
