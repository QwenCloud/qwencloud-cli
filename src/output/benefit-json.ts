import type { SwitchItem } from '../types/benefit.js';

type ChangeItem = SwitchItem;
type SwitchReason = NonNullable<ChangeItem['switchReason']>;
type ChangeCounts = Record<ChangeItem['result'], number>;
type SettingChange = Pick<
  ChangeItem,
  'from' | 'to' | 'submitted' | 'result' | 'switchReason' | 'error'
>;

interface GroupedChange extends ChangeItem {
  modelChanges?: {
    counts: ChangeCounts;
    reasons: string[];
    eligibilityReasons: SwitchReason[];
    settings: SettingChange[];
  };
}

const outcomePriority: ChangeItem['result'][] = [
  'failed',
  'unverified',
  'accepted',
  'skipped',
  'observed_target',
  'unchanged',
];

/** Summarize each selected model and expose switch states without template identifiers. */
export function groupModelChanges(
  items: ChangeItem[],
  scope: 'model' | 'models' | 'all',
): GroupedChange[] {
  if (scope === 'all') return items;
  const byModel = new Map<string, ChangeItem[]>();
  const groups: ChangeItem[][] = [];
  for (const item of items) {
    const group = item.modelCode === null ? undefined : byModel.get(item.modelCode);
    if (group) {
      group.push(item);
      continue;
    }
    const next = [item];
    groups.push(next);
    if (item.modelCode !== null) byModel.set(item.modelCode, next);
  }
  return groups.flatMap<GroupedChange>((group) => {
    const [first, ...rest] = group;
    if (rest.every((item) => item.templateCode === first.templateCode)) return group;
    const counts: ChangeCounts = {
      observed_target: 0,
      unchanged: 0,
      skipped: 0,
      accepted: 0,
      failed: 0,
      unverified: 0,
    };
    for (const item of group) counts[item.result]++;
    const reasons = new Set<string>();
    const eligibilityReasons = new Set<SwitchReason>();
    const settings = new Map<string, SettingChange>();
    for (const item of group) {
      // Quota instances from the same template share one switch.
      if (item.templateCode !== null && !settings.has(item.templateCode)) {
        settings.set(item.templateCode, {
          from: item.from,
          to: item.to,
          submitted: item.submitted,
          result: item.result,
          switchReason: item.switchReason,
          error: item.error,
        });
      }
      if (item.error) reasons.add(item.error.message);
      if (
        item.switchReason &&
        (item.result === 'skipped' ||
          item.result === 'accepted' ||
          (item.result === 'failed' && !item.submitted))
      )
        eligibilityReasons.add(item.switchReason);
    }
    return {
      ...first,
      templateCode: null,
      from: rest.every((item) => item.from === first.from) ? first.from : null,
      to: rest.every((item) => item.to === first.to) ? first.to : null,
      submitted: group.some((item) => item.submitted),
      error: group.find((item) => item.error)?.error ?? null,
      switchReason: rest.every((item) => item.switchReason === first.switchReason)
        ? first.switchReason
        : null,
      skipReason: rest.every((item) => item.skipReason === first.skipReason)
        ? first.skipReason
        : undefined,
      result: outcomePriority.find((outcome) => counts[outcome] > 0) ?? first.result,
      modelChanges: {
        counts,
        reasons: [...reasons],
        eligibilityReasons: [...eligibilityReasons],
        settings: [...settings.values()],
      },
    };
  });
}

export function publicBenefitResult(value: unknown, hideUnresolved = true): unknown {
  if (Array.isArray(value)) return value.map((item) => publicBenefitResult(item, hideUnresolved));
  if (value === null || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'templateCode' && key !== 'TemplateCode' && key !== 'Template')
      .map(([key, field]) => {
        const exposed =
          hideUnresolved && key === 'diagnostics' && Array.isArray(field)
            ? field.filter((item: { code?: string } | null) => item?.code !== 'MODEL_UNRESOLVED')
            : field;
        return [key, publicBenefitResult(exposed, hideUnresolved)];
      }),
  );
}
