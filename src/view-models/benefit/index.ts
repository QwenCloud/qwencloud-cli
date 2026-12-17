import { groupModelChanges } from '../../output/benefit-json.js';
import type {
  CouponResult,
  QuotaResult,
  StatusResult,
  SafeState,
  SwitchResult,
  SwitchReason,
  SwitchItem,
} from '../../types/benefit.js';
import type { Column } from '../../ui/Table.js';
import { formatTextTable } from '../../output/format.js';
import { isUnfilteredEmptyQuota, modelQuotaDetails } from '../../services/benefit/quota-utils.js';
import { uniqueSettingResults } from '../../services/benefit/common.js';
import { stripAnsi, visibleWidth } from '../../ui/textWrap.js';
import { couponAmountText } from '../../utils/benefit-values.js';
import { formatBenefitAmount } from './format.js';

export interface BenefitViewModel {
  title: string;
  columns: Column[];
  rows: Record<string, string>[];
  details: string[][];
  footer: string[];
  summary?: {
    columns: Column[];
    rows: Record<string, string>[];
    narrow: { columns: Column[]; rows: Record<string, string>[] };
  };
}
const labels: Record<string, string> = {
  eligible: 'Eligible',
  active: 'Active',
  expired: 'Expired',
  exhausted: 'Exhausted',
  'fully-redeemed': 'Fully redeemed',
  voided: 'Voided',
  voucher: 'Voucher',
  'full-reduction': 'Full reduction',
  discount: 'Discount',
};
const label = (v: string | null) => (v === null ? 'unknown' : (labels[v] ?? stripAnsi(v)));
const value = (v: unknown): string =>
  v === null || v === undefined
    ? 'unknown'
    : stripAnsi(typeof v === 'string' ? v : JSON.stringify(v));
const amount = (numericValue: string | null, raw: unknown, currency: string | null) =>
  numericValue === null ? value(couponAmountText(raw)) : `${numericValue} ${currency ?? ''}`.trim();
function displayUnit(unit: string | null, reference: string | null): string | null {
  return unit === 'words' &&
    reference &&
    /^(?:ten\s*thousand\s*word|万字)$/i.test(reference.replace(/_/g, ' '))
    ? 'chars'
    : unit;
}

export function quotaExpiry(end: string | null, raw: unknown, observedAt: string): string {
  if (end === null)
    return raw === null || raw === undefined || raw === '' ? 'Never expires' : 'unknown';
  const date = new Date(end),
    now = new Date(observedAt);
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = (day(date) - day(now)) / 86400000;
  if (!Number.isFinite(days)) return 'unknown';
  if (days > 50 * 365) return 'Never expires';
  const text = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${text}${days < 0 ? ' (expired)' : days < 7 ? ' (expires soon)' : ''}`;
}
function utc(date: string | null): string {
  return date ? date.slice(0, 19).replace('T', ' ') : 'unknown';
}
function footer(data: { collectionCompleteness: string }): string[] {
  return data.collectionCompleteness === 'incomplete'
    ? ['Some data could not be fetched. Results may be incomplete.']
    : [];
}
export function buildQuotaViewModel(data: QuotaResult): BenefitViewModel {
  const details = modelQuotaDetails([...data.items, ...data.unresolvedItems], data.observedAt);
  const claimGuidance =
    data.guidance?.reason === 'payment_info_incomplete' && isUnfilteredEmptyQuota(data)
      ? data.guidance
      : null;
  return {
    title: `Model Free Quotas (${details.length} ${details.length === 1 ? 'instance' : 'instances'})`,
    columns: [
      { key: 'model', header: 'Model Code' },
      { key: 'remaining', header: 'Remaining' },
      { key: 'total', header: 'Total' },
      { key: 'expiry', header: 'Expire Date' },
      { key: 'status', header: 'Status' },
    ],
    rows: details.map((item) => {
      const unit = displayUnit(item.quota.unit, item.initCapacity.showUnit);
      return {
        model: value(item.modelCode),
        remaining: formatBenefitAmount(item.quota.remaining, unit),
        total: formatBenefitAmount(item.quota.total, unit),
        status: label(item.status),
        expiry: quotaExpiry(item.endTime, item.rawEndTime, data.observedAt),
      };
    }),
    details: details.map(() => []),
    footer: claimGuidance
      ? [claimGuidance.action]
      : [
          ...(!details.length && data.guidance?.reason !== 'risk_blocked'
            ? [
                data.isAwaitingQuota === true
                  ? 'Setting up your free quota, almost ready...'
                  : data.collectionCompleteness === 'incomplete'
                    ? 'No matching quota could be confirmed from the incomplete collection.'
                    : data.filters.model || data.filters.models?.length || data.filters.status
                      ? 'No quota matches these filters.'
                      : 'No free model quota is available for this account.',
              ]
            : []),
          ...(data.guidance?.reason === 'risk_blocked' ? [] : footer(data)),
          ...(data.guidance
            ? [data.guidance.action, data.guidance.url, `Recheck: ${data.guidance.recheckCommand}`]
            : []),
        ],
  };
}
const switchReasonLabels: Record<SwitchReason, string> = {
  unsupported: 'unsupported model',
  support_unknown: 'model support unknown',
  status_unknown: 'switch status unknown',
  templates_incomplete: 'model data incomplete',
  quota_incomplete: 'quota data incomplete',
  no_valid_quota: 'no valid free quota',
};
export function buildStatusViewModel(data: StatusResult): BenefitViewModel {
  const { modelCount, settingCount, on, off, unknown } = data.summary;
  const associationNotes = data.diagnostics
    .filter(({ code }) => code === 'MODEL_ASSOCIATION_UNCONFIRMED')
    .map(({ message }) => value(message));
  return {
    title: `Free Quota Only Status (${modelCount} ${modelCount === 1 ? 'model' : 'models'}, ${settingCount} ${settingCount === 1 ? 'setting' : 'settings'}, ${on} on / ${off} off${unknown ? ` / ${unknown} unknown` : ''})`,
    columns: [
      { key: 'model', header: 'Model' },
      { key: 'state', header: 'Status' },
      { key: 'supportSafe', header: 'supportSafe' },
      { key: 'canSwitch', header: 'Can Switch' },
    ],
    rows: data.items.map((t) => ({
      model: value(t.modelCode),
      state: value(t.status),
      supportSafe: value(t.supportSafe),
      canSwitch:
        t.canSwitch === true
          ? 'yes'
          : `${t.canSwitch === false ? 'no' : 'unknown'}${t.switchReason ? ` (${switchReasonLabels[t.switchReason]})` : ''}`,
    })),
    details: data.items.map(() => []),
    footer: [
      ...(!data.items.length ? ['No matching free quota only settings.'] : []),
      ...footer(data),
      ...associationNotes,
    ],
  };
}
export function buildCouponViewModel(data: CouponResult): BenefitViewModel {
  return {
    title: `Account Coupons (${data.summary.observedCount} observed)`,
    columns: [
      { key: 'coupon', header: 'Coupon' },
      { key: 'type', header: 'Type' },
      { key: 'amount', header: 'Face Value' },
      { key: 'balance', header: 'Balance' },
      { key: 'limit', header: 'Order Amount Limit' },
      { key: 'effective', header: 'Effective Time' },
      { key: 'expiry', header: 'Expiry Time' },
      { key: 'status', header: 'Status' },
      { key: 'orderTypes', header: 'Applicable Order Types' },
    ],
    rows: data.items.map((c) => ({
      coupon: value(c.couponNo),
      type: label(c.type),
      amount: amount(c.amount, c.rawAmount, c.currency),
      balance: amount(c.remainAmount, c.rawRemainAmount, c.currency),
      limit: value(c.moneyLimit),
      effective: utc(c.startTime),
      expiry: utc(c.endTime),
      status: label(c.status),
      orderTypes:
        c.applicableOrderTypes === null
          ? 'unknown'
          : c.applicableOrderTypes.length
            ? c.applicableOrderTypes.map(value).join(', ')
            : 'Not specified; eligibility depends on the order.',
    })),
    details: data.items.map(() => []),
    footer: [
      'Times: UTC.',
      ...(!data.items.length ? ['No matching account coupons.'] : []),
      ...footer(data),
    ],
  };
}
const changeResultLabels: Record<SwitchItem['result'], string> = {
  observed_target: 'success',
  unchanged: 'unchanged',
  skipped: 'skipped',
  accepted: 'not changed',
  failed: 'failed',
  unverified: 'request unknown',
};

function changeResultLabel(result: SwitchItem['result'], stateUnknown: boolean): string {
  return result === 'accepted' && stateUnknown ? 'state unknown' : changeResultLabels[result];
}

const cannotSwitch = (item: SwitchItem): boolean =>
  item.switchReason === 'unsupported' || item.switchReason === 'no_valid_quota';
function changePresentation(data: SwitchResult) {
  const unassociated = data.diagnostics.filter((d) => d.code === 'UNASSOCIATED_FAILURE');
  const missingDetails =
    data.diagnostics.find((d) => d.code === 'BATCH_FAILURE_DETAILS_INCOMPLETE')?.count ?? 0;
  const items = data.items.filter(
    (item) =>
      !(
        item.result === 'failed' &&
        !item.submitted &&
        item.modelCode === null &&
        unassociated.some(
          (d) =>
            (d.templateCode ?? null) === item.templateCode && d.message === item.error?.message,
        )
      ),
  );
  const counts = { success: 0, unchanged: 0, skipped: 0, notChanged: 0, failed: 0, unverified: 0 };
  for (const item of uniqueSettingResults(items, data.scope)) {
    if (item.result === 'observed_target') counts.success++;
    else if (item.result === 'accepted') {
      if (item.to === null) counts.unverified++;
      else counts.notChanged++;
    } else if (item.result === 'unverified') counts.unverified++;
    else counts[item.result]++;
  }
  const groupedItems = groupModelChanges(items, data.scope);
  const hasGroupedChanges = groupedItems.some((item) => item.modelChanges);
  const associatedFailures = new Set(
    items.flatMap((item) =>
      item.result === 'failed' &&
      item.submitted &&
      item.templateCode !== null &&
      item.error?.code !== 'BENEFIT_SWITCH_NOT_ALLOWED'
        ? [item.templateCode]
        : [],
    ),
  ).size;
  // Selected batches report missing and unassociated details directly from the receipt.
  const unassociatedFailures =
    data.scope !== 'all'
      ? unassociated.length
      : Math.max(
          unassociated.length,
          (data.counts?.failed ?? 0) - associatedFailures - missingDetails,
          (data.serverCounts?.failed ?? 0) - associatedFailures - missingDetails,
        );
  const hasFailure =
    counts.failed > 0 ||
    missingDetails > 0 ||
    unassociatedFailures > 0 ||
    data.outcome === 'failed' ||
    data.outcome === 'partial_failure';
  const scopeDiagnostics = data.diagnostics.filter(
    ({ code }) => code === 'MODEL_SWITCH_SCOPE_INCOMPLETE',
  );
  const incompleteModels = new Set(scopeDiagnostics.map(({ modelCode }) => modelCode));
  const hasUnprocessedSettings =
    data.outcome === 'success' &&
    (scopeDiagnostics.length > 0 || items.some((item) => item.skipReason === 'quota_incomplete'));
  const incomplete = data.resultCompleteness === 'incomplete' || data.outcome === 'unverified';
  const accepted = items.some((item) => item.result === 'accepted');
  const needsRecheck =
    counts.unverified > 0 ||
    items.some((item) => item.result === 'accepted' && !cannotSwitch(item));
  const notes = [
    hasFailure
      ? `Operation result: ${data.outcome === 'partial_failure' ? 'partially failed' : 'failed'}.`
      : hasUnprocessedSettings
        ? 'Operation completed with unprocessed settings.'
        : incomplete || items.some((item) => item.result === 'unverified')
          ? 'Operation result: not confirmed.'
          : accepted
            ? counts.notChanged
              ? needsRecheck
                ? 'Operation result: accepted; some models did not reach the target state.'
                : 'Operation result: accepted; models that cannot be switched were not changed.'
              : 'Operation result: accepted; new switch states could not be confirmed.'
            : 'Operation result: completed.',
  ];
  if (hasGroupedChanges) notes.push('Counts reflect individual settings for the selected models.');
  if (counts.unverified)
    notes.push('Some write responses or new switch states could not be confirmed.');
  if (counts.notChanged) {
    const subject = hasGroupedChanges ? 'setting' : 'model';
    notes.push(
      `Not changed: ${counts.notChanged} ${subject}${counts.notChanged === 1 ? ' remains' : 's remain'} different from target ${data.requestedState}; see each model's reason.`,
    );
  }
  if (counts.skipped)
    notes.push(
      hasGroupedChanges
        ? 'Skipped settings were not submitted. See the reason for each model.'
        : "Skipped models were not submitted; see each model's eligibility reason.",
    );
  notes.push(...scopeDiagnostics.map(({ message }) => message));
  if (incomplete && !hasUnprocessedSettings) notes.push('Result verification is incomplete.');
  if (missingDetails) {
    notes.push(
      `The service reported ${missingDetails} failed processing item${missingDetails === 1 ? '' : 's'} without failure details.`,
    );
    if (counts.success)
      notes.push(
        'Updated states were observed in the follow-up read, not confirmed by the write receipt.',
      );
  }
  if (unassociatedFailures)
    notes.push(
      unassociatedFailures > unassociated.length
        ? `The service reported ${unassociatedFailures} failed processing item${unassociatedFailures === 1 ? '' : 's'} that could not be associated with a model.`
        : `The service returned ${unassociated.length} failure detail${unassociated.length === 1 ? '' : 's'} that could not be associated with a model.`,
      ...unassociated.map((failure) => `Service failure: ${value(failure.message)}`),
    );
  if (hasFailure || incomplete || needsRecheck)
    notes.push('Recheck: benefit free-tier free-quota-only status');
  if (
    needsRecheck &&
    items.some(
      (item) => item.submitted && (item.result === 'accepted' || item.result === 'unverified'),
    )
  )
    notes.push('Writes are not automatically retried.');
  return { items: groupedItems, counts, notes, incompleteModels, hasGroupedChanges };
}

function summarizeSettingState(states: (SafeState | null)[]): string {
  const observed = new Set(states);
  if (observed.has('on') && observed.has('off')) return 'mixed';
  return observed.size === 1 ? value(states[0]) : 'unknown';
}
export function buildSwitchViewModel(data: SwitchResult): BenefitViewModel {
  const { items, counts, notes, incompleteModels, hasGroupedChanges } = changePresentation(data);
  const columns: Column[] = [
    { key: 'success', header: 'Updated' },
    { key: 'unchanged', header: 'Unchanged' },
    { key: 'skipped', header: 'Skipped' },
    { key: 'notChanged', header: 'Not changed' },
    { key: 'failed', header: 'Failed' },
    { key: 'unverified', header: 'Not confirmed' },
  ];
  const summaryRow = Object.fromEntries(
    Object.entries(counts).map(([key, count]) => [key, String(count)]),
  );
  const visible = items.filter(
    (i) =>
      data.scope === 'model' ||
      i.modelChanges !== undefined ||
      incompleteModels.has(i.modelCode ?? undefined) ||
      ['failed', 'skipped', 'unverified', 'accepted'].includes(i.result),
  );
  return {
    title: `Free Quota Only Update (${data.scope === 'all' ? 'account-wide' : `${data.summary.requestedModels} requested models`}, target: ${data.requestedState})`,
    summary: {
      columns,
      rows: [summaryRow],
      narrow: {
        columns: [
          { key: 'metric', header: 'Metric' },
          { key: 'count', header: 'Count' },
        ],
        rows: columns.map((column) => ({ metric: column.header, count: summaryRow[column.key] })),
      },
    },
    columns: [
      { key: 'model', header: 'Model' },
      { key: 'from', header: 'From' },
      { key: 'to', header: 'To' },
      { key: 'result', header: 'Result' },
      { key: 'diagnosis', header: 'Reason' },
      ...(hasGroupedChanges ? [{ key: 'settings', header: 'Settings' }] : []),
    ],
    rows: visible.map((i) => {
      const scopeIncomplete = incompleteModels.has(i.modelCode ?? undefined);
      const grouped = i.modelChanges;
      if (grouped) {
        const counts = grouped.counts;
        const partlyApplied =
          counts.observed_target > 0 || (counts.failed > 0 && counts.unchanged > 0);
        const remaining = counts.failed + counts.skipped + counts.accepted + counts.unverified;
        const acceptedStateUnknown = grouped.settings.some(
          (setting) => setting.result === 'accepted' && setting.to === null,
        );
        return {
          model: value(i.modelCode),
          from: summarizeSettingState(grouped.settings.map(({ from }) => from)),
          to: summarizeSettingState(grouped.settings.map(({ to }) => to)),
          settings: grouped.settings
            .map(
              ({ from, to, result }) =>
                `${value(from)} → ${value(to)} (${changeResultLabel(result, to === null)})`,
            )
            .join(', '),
          result:
            remaining || scopeIncomplete
              ? partlyApplied
                ? 'partially applied'
                : changeResultLabel(i.result, acceptedStateUnknown)
              : counts.observed_target
                ? 'success'
                : 'unchanged',
          diagnosis: [
            counts.observed_target && `${counts.observed_target} updated`,
            counts.unchanged && `${counts.unchanged} unchanged`,
            counts.failed && `${counts.failed} failed`,
            counts.skipped && `${counts.skipped} skipped`,
            counts.accepted && `${counts.accepted} target not confirmed`,
            counts.unverified && `${counts.unverified} unverified`,
            ...grouped.reasons.map(value),
            ...grouped.eligibilityReasons.map((reason) => switchReasonLabels[reason]),
          ]
            .filter(Boolean)
            .join(' · '),
        };
      }
      return {
        model: value(i.modelCode),
        from: value(i.from),
        to: value(i.to),
        ...(hasGroupedChanges ? { settings: '—' } : {}),
        result:
          scopeIncomplete && i.result === 'observed_target'
            ? 'partially applied'
            : scopeIncomplete && i.result === 'unchanged'
              ? 'scope incomplete'
              : changeResultLabel(i.result, i.to === null),
        diagnosis: i.error
          ? value(i.error.message)
          : i.result === 'skipped'
            ? `Not submitted: ${i.skipReason ? switchReasonLabels[i.skipReason] : 'eligibility unknown'}.`
            : i.result === 'unverified'
              ? `Write response not confirmed; observed state: ${value(i.to)}.`
              : i.result === 'accepted'
                ? i.to === null
                  ? 'Request accepted; new switch state unavailable.'
                  : i.switchReason
                    ? `${cannotSwitch(i) ? 'Cannot switch' : 'Current eligibility'}: ${switchReasonLabels[i.switchReason]}.`
                    : `Request accepted; switch remains ${i.to} (target: ${data.requestedState}).`
                : '—',
      };
    }),
    details: visible.map(() => []),
    footer: notes,
  };
}
export function benefitPageLines(
  vm: BenefitViewModel,
  start: number,
  end: number,
  width: number,
): string[] {
  const rows = vm.rows.slice(start, end);
  if (!rows.length) return [];
  const table = formatTextTable(
    vm.columns.map((c) => c.header),
    rows.map((row) => vm.columns.map((c) => row[c.key] ?? '')),
    0,
  ).split('\n');
  return table.some((line) => visibleWidth(line) > width)
    ? rows.flatMap((row) => [...vm.columns.map((c) => `${c.header}: ${row[c.key] ?? ''}`), ''])
    : table;
}
