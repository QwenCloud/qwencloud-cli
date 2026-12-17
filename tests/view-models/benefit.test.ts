import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCouponViewModel,
  buildQuotaViewModel,
  buildStatusViewModel,
  buildSwitchViewModel,
  quotaExpiry,
} from '../../src/view-models/benefit/index.js';
import { formatBenefitAmount, formatRemainingRate } from '../../src/view-models/benefit/format.js';
import { renderBenefitText } from '../../src/output/text/benefit.js';
import { benefitDetailLines } from '../../src/ui/benefitLayout.js';
import { OBSERVED_AT } from '../helpers/benefit-fixtures.js';
import {
  couponResult,
  parsedCoupon,
  quotaGroup,
  quotaInstance,
  quotaResult,
  statusResult,
  switchResult,
} from '../helpers/benefit-result-fixtures.js';

describe('benefit view models and plain text', () => {
  it('shows template issuance separately from payment guidance', () => {
    const vm = buildQuotaViewModel(quotaResult({ items: [], isAwaitingQuota: true }));
    expect(vm.footer).toContain('Setting up your free quota, almost ready...');
    expect(vm.footer.join(' ')).not.toContain('payment');
  });

  it('shows risk action without ordinary empty or incomplete collection messages', () => {
    const vm = buildQuotaViewModel(
      quotaResult({
        items: [],
        collectionCompleteness: 'incomplete',
        isAwaitingQuota: null,
        guidance: {
          reason: 'risk_blocked',
          verificationState: 'unknown',
          autoDialogSupported: false,
          action: 'Review payment information.',
          url: 'https://home.qwencloud.com/billing/overview',
          recheckCommand: 'qwencloud benefit free-tier',
        },
      }),
    );
    expect(vm.footer).toEqual([
      'Review payment information.',
      'https://home.qwencloud.com/billing/overview',
      'Recheck: qwencloud benefit free-tier',
    ]);
  });

  it('retains quota rows while showing incomplete payment guidance', () => {
    const vm = buildQuotaViewModel(
      quotaResult({
        items: [quotaGroup()],
        paymentInfoComplete: false,
        guidance: {
          reason: 'payment_info_incomplete',
          verificationState: 'incomplete',
          autoDialogSupported: false,
          action: 'Complete payment information.',
          url: 'https://home.qwencloud.com/billing/overview',
          recheckCommand: 'qwencloud benefit free-tier',
        },
      }),
    );
    expect(vm.rows).toHaveLength(1);
    expect(vm.footer).toContain('Complete payment information.');
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(OBSERVED_AT);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('shows public fields for every grant while keeping full service data', () => {
    const result = quotaResult({
      items: [
        quotaGroup({
          instances: [
            quotaInstance({ instanceName: 'trial-current' }),
            quotaInstance({
              instanceName: 'trial-older',
              status: 'expired',
              rawStatus: 'expire',
              startTime: '2026-09-01T00:00:00.000Z',
              endTime: '2026-10-01T00:00:00.000Z',
            }),
          ],
        }),
      ],
    });
    const vm = buildQuotaViewModel(result);
    const text = renderBenefitText(vm);
    expect(vm.columns.map((column) => column.header)).toEqual([
      'Model Code',
      'Remaining',
      'Total',
      'Expire Date',
      'Status',
    ]);
    expect(vm.rows.map((row) => row.status)).toEqual(['Eligible', 'Expired']);
    expect(text).toContain('qwen-plus');
    expect(text).not.toContain('quota-plus-intl');
    expect(text).not.toContain('trial-current');
    expect(text).not.toContain('trial-older');
    expect(text).not.toContain('Multiple');
    expect(text).toContain('20 tokens');
    expect(result.items[0]?.instances).toHaveLength(2);
    expect(result.items[0]?.instances[1]?.startTime).toBe('2026-09-01T00:00:00.000Z');
    expect(text).toContain('tokens');
    expect(text).not.toContain(OBSERVED_AT);
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/\u001b\[/);
  });

  it('shows unknown public values and collection warnings without internal diagnostics', () => {
    const result = quotaResult({
      items: [
        quotaGroup({
          fieldCompleteness: 'incomplete',
          quota: { remaining: null, total: '100', used: null, unit: 'tokens' },
          instances: [
            quotaInstance({
              quota: { remaining: null, total: '100', used: null, unit: 'tokens' },
              endTime: null,
              rawEndTime: 'invalid-date',
            }),
          ],
        }),
      ],
      collectionCompleteness: 'incomplete',
      diagnostics: [{ code: 'INVALID_DATE', message: 'invalid-date' }],
    });
    const text = renderBenefitText(buildQuotaViewModel(result));
    expect(text).toMatch(/unknown/i);
    expect(text).toMatch(/incomplete/i);
    expect(text).not.toContain('invalid-date');
    expect(text).not.toContain('INVALID_DATE');
    expect(result.diagnostics).toEqual([{ code: 'INVALID_DATE', message: 'invalid-date' }]);
  });

  it('renders missing expiry as never expiring and a past calendar date as expired', () => {
    const text = renderBenefitText(
      buildQuotaViewModel(
        quotaResult({
          items: [
            quotaGroup({
              instances: [
                quotaInstance({ instanceName: 'permanent', endTime: null, rawEndTime: null }),
              ],
            }),
            quotaGroup({
              modelCode: 'expired-model',
              instances: [
                quotaInstance({
                  instanceName: 'old',
                  endTime: '2026-10-01T12:00:00.000Z',
                  rawEndTime: '2026-10-01T12:00:00.000Z',
                }),
              ],
            }),
          ],
        }),
      ),
    );
    expect(text).toContain('Never expires');
    expect(text).toContain('(expired)');
  });

  it('keeps the original word display scale as chars while preserving the canonical JSON quota', () => {
    const originalQuota = { remaining: '9826', total: '10000', used: '174', unit: 'words' };
    const result = quotaResult({
      items: [
        quotaGroup({
          quota: originalQuota,
          instances: [
            quotaInstance({
              quota: originalQuota,
              initCapacity: {
                baseValue: '10000',
                baseUnit: null,
                showValue: '1',
                showUnit: 'TenThousand Word',
              },
              currCapacity: {
                baseValue: '9826',
                baseUnit: null,
                showValue: '9826',
                showUnit: 'word',
              },
            }),
          ],
        }),
      ],
    });
    const text = renderBenefitText(buildQuotaViewModel(result));
    expect(text).toContain('chars');
    expect(result.items[0]?.quota).toEqual({
      remaining: '9826',
      total: '10000',
      used: '174',
      unit: 'words',
    });
  });

  it('uses local calendar days across a daylight saving transition for expiry labels', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const observedAt = '2026-03-07T17:00:00.000Z';
    vi.setSystemTime(observedAt);
    const result = quotaResult({
      observedAt,
      items: [
        quotaGroup({
          instances: [
            quotaInstance({
              endTime: '2026-03-14T16:00:00.000Z',
              rawEndTime: '2026-03-14T16:00:00.000Z',
            }),
          ],
        }),
      ],
    });
    const text = renderBenefitText(buildQuotaViewModel(result));
    expect(text).toContain('2026-03-14');
    expect(text).not.toContain('(expires soon)');
  });

  it('keeps an earlier time today in the current local calendar day', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const observedAt = '2026-03-08T18:00:00.000Z';
    vi.setSystemTime(observedAt);
    const result = quotaResult({
      observedAt,
      items: [
        quotaGroup({
          instances: [
            quotaInstance({
              endTime: '2026-03-08T06:00:00.000Z',
              rawEndTime: '2026-03-08T06:00:00.000Z',
            }),
          ],
        }),
      ],
    });
    const text = renderBenefitText(buildQuotaViewModel(result));
    expect(text).toContain('(expires soon)');
    expect(text).not.toContain('(expired)');
  });

  it('retains every group in the view model before table pagination', () => {
    const groups = Array.from({ length: 16 }, (_, index) =>
      quotaGroup({
        modelCode: `model-${index}`,
        templateCode: `quota-${index}`,
        instances: [quotaInstance({ instanceName: `trial-${index}` })],
      }),
    );
    const vm = buildQuotaViewModel(quotaResult({ items: groups }));
    expect(vm.rows).toHaveLength(16);
    expect(renderBenefitText(vm)).toContain('model-15');
    expect(renderBenefitText(vm)).not.toContain('trial-15');
  });

  it('projects known off, unknown, and unsupported states separately', () => {
    const vm = buildStatusViewModel(
      statusResult({
        items: [
          {
            templateCode: 'known',
            name: 'known-model',
            modelCode: 'known-model',
            status: 'off',
            rawStatus: 'off',
            supportSafe: true,
            canSwitch: true,
            switchReason: null,
          },
          {
            templateCode: 'unknown',
            name: 'unknown-model',
            modelCode: 'unknown-model',
            status: null,
            rawStatus: 'pending',
            supportSafe: null,
            canSwitch: null,
            switchReason: 'support_unknown',
          },
          {
            templateCode: 'unsupported',
            name: 'unsupported-model',
            modelCode: 'unsupported-model',
            status: 'on',
            rawStatus: 'on',
            supportSafe: false,
            canSwitch: false,
            switchReason: 'unsupported',
          },
        ],
        summary: { models: 3, modelCount: 3, settingCount: 3, on: 1, off: 1, unknown: 1 },
      }),
    );
    const text = renderBenefitText(vm);
    expect(vm.rows).toHaveLength(3);
    expect(text).toContain('known-model');
    expect(text).toContain('unknown-model');
    expect(text).toContain('unsupported-model');
    expect(text).toMatch(/unknown/i);
    expect(vm.columns.map((column) => column.header)).toContain('supportSafe');
    expect(text).toMatch(/false/i);
    expect(buildStatusViewModel(statusResult()).title).toBe(
      'Free Quota Only Status (1 model, 1 setting, 0 on / 1 off)',
    );
  });

  it('shows a distinct model count, the settings count, and the selected association warning', () => {
    const current = statusResult();
    const warning =
      'Some settings for qwen-plus could not be associated with the model. Results may be incomplete.';
    const vm = buildStatusViewModel(
      statusResult({
        items: [current.items[0]!, { ...current.items[0]!, templateCode: 'second-setting' }],
        filters: { model: 'qwen-plus' },
        summary: { models: 2, modelCount: 1, settingCount: 2, on: 0, off: 2, unknown: 0 },
        diagnostics: [
          {
            code: 'MODEL_ASSOCIATION_UNCONFIRMED',
            modelCode: 'qwen-plus',
            count: 1,
            message: warning,
          },
        ],
      }),
    );

    expect.soft(vm.title).toBe('Free Quota Only Status (1 model, 2 settings, 0 on / 2 off)');
    expect(renderBenefitText(vm)).toContain(warning);
  });

  it('renders coupon UTC dates, original currency, zero balance, and all order limits', () => {
    const text = renderBenefitText(
      buildCouponViewModel(
        couponResult({
          items: [parsedCoupon({ moneyLimit: '20', applicableOrderTypes: ['NEW', 'RENEW'] })],
        }),
      ),
    );
    expect(text).toContain('INTL-TRIAL-001');
    expect(text).not.toContain('10001');
    expect(text).toContain('EUR');
    expect(text).not.toContain('USD');
    expect(text).toContain('2026-11-01 00:00:00');
    expect(text).toContain('2026-12-01 00:00:00');
    expect(text.match(/UTC/g)).toEqual(['UTC']);
    expect(text).toContain('Note: Times: UTC.');
    expect(text).toContain('NEW');
    expect(text).toContain('RENEW');
    expect(text).toContain('20');
  });

  it('distinguishes empty order restrictions from unknown restrictions', () => {
    const result = couponResult({
      items: [
        parsedCoupon(),
        parsedCoupon({
          couponNo: 'UNKNOWN-ORDERS',
          couponId: '10002',
          applicableOrderTypes: null,
          currency: null,
          amount: null,
          remainAmount: null,
          fieldCompleteness: 'incomplete',
        }),
      ],
    });
    const text = renderBenefitText(buildCouponViewModel(result));
    expect(text).toContain('Not specified');
    expect(text).toMatch(/unknown/i);
    expect(text).toContain('UNKNOWN-ORDERS');
  });

  it('keeps failed and unconfirmed batch items visible with public diagnosis', () => {
    const result = switchResult({
      scope: 'models',
      outcome: 'partial_failure',
      items: [
        {
          modelCode: 'accepted-model',
          templateCode: 'accepted-template',
          from: 'off',
          to: 'off',
          result: 'accepted',
          submitted: true,
          switchReason: null,
          error: null,
        },
        {
          modelCode: 'failed-model',
          templateCode: 'failed-template',
          from: 'off',
          to: 'on',
          result: 'failed',
          submitted: true,
          switchReason: null,
          error: { code: 'MODEL_DENIED', message: 'Denied' },
        },
        {
          modelCode: 'unverified-model',
          templateCode: 'unverified-template',
          from: 'off',
          to: null,
          result: 'unverified',
          submitted: true,
          switchReason: null,
          error: { code: 'UNCONFIRMED', message: 'Unknown acceptance' },
        },
      ],
      summary: {
        requestedModels: 3,
        observedChanged: 0,
        skipped: 0,
        unchanged: 0,
        accepted: 1,
        failed: 1,
        unverified: 1,
      },
      diagnostics: [{ code: 'COUNTS_NORMALIZED', message: 'Counts estimated' }],
    });
    const text = renderBenefitText(buildSwitchViewModel(result));
    expect(text).toContain('failed-model');
    expect(text).toContain('unverified-model');
    expect(text).toContain('accepted-model');
    expect(text).toContain('Denied');
    expect(text).toContain('Unknown acceptance');
    expect(text).not.toContain('MODEL_DENIED');
    expect(text).not.toContain('UNCONFIRMED');
    expect(text).not.toContain('COUNTS_NORMALIZED');
    expect(text).toContain('partially failed');
    expect(text).toContain('Recheck:');
  });

  it('derives model statistics from individual outcomes without changing machine results', () => {
    const data = switchResult({
      scope: 'models',
      items: [
        {
          modelCode: 'updated',
          templateCode: 'updated',
          from: null,
          to: 'on',
          result: 'observed_target',
          submitted: true,
          switchReason: null,
          error: null,
        },
        {
          modelCode: 'unchanged',
          templateCode: 'unchanged',
          from: 'on',
          to: 'on',
          result: 'unchanged',
          submitted: true,
          switchReason: null,
          error: null,
        },
        {
          modelCode: 'failed',
          templateCode: 'failed',
          from: 'off',
          to: 'off',
          result: 'failed',
          submitted: true,
          switchReason: null,
          error: { code: 'DENIED', message: 'Denied' },
        },
        {
          modelCode: 'accepted',
          templateCode: 'accepted',
          from: 'off',
          to: 'off',
          result: 'accepted',
          submitted: true,
          switchReason: null,
          error: null,
        },
        {
          modelCode: 'unverified',
          templateCode: 'unverified',
          from: 'off',
          to: null,
          result: 'unverified',
          submitted: true,
          switchReason: null,
          error: null,
        },
      ],
      outcome: 'partial_failure',
      summary: {
        requestedModels: 5,
        observedChanged: 0,
        skipped: 0,
        unchanged: 400,
        accepted: 90,
        failed: 70,
        unverified: 30,
      },
    });
    const original = structuredClone(data);
    const vm = buildSwitchViewModel(data);
    expect(vm.summary?.columns.map((column) => column.header)).toEqual([
      'Updated',
      'Unchanged',
      'Skipped',
      'Not changed',
      'Failed',
      'Not confirmed',
    ]);
    expect(vm.summary?.rows).toEqual([
      { success: '1', unchanged: '1', skipped: '0', notChanged: '1', failed: '1', unverified: '1' },
    ]);
    expect(vm.rows.map((row) => row.model)).toEqual(['failed', 'accepted', 'unverified']);
    expect(data).toEqual(original);
  });

  it('maps observed_target to success only in the human result', () => {
    const data = switchResult();
    const vm = buildSwitchViewModel(data);
    expect(vm.rows[0]?.result).toBe('success');
    expect(vm.columns.map(({ header }) => header)).not.toContain('Settings');
    expect(renderBenefitText(vm)).not.toContain('observed_target');
    expect(data.items[0]?.result).toBe('observed_target');
  });

  it.each([
    {
      from: 'on',
      to: 'off',
      label: 'mixed',
      settings: 'off → on (success), on → off (not changed)',
    },
    {
      from: null,
      to: null,
      label: 'unknown',
      settings: 'off → on (success), unknown → unknown (state unknown)',
    },
  ] as const)(
    'renders distinct setting states as $label in the result row',
    ({ from, to, label, settings }) => {
      const data = switchResult();
      data.items.push({
        ...data.items[0]!,
        templateCode: 'other-setting',
        from,
        to,
        result: 'accepted',
      });

      const view = buildSwitchViewModel(data);

      expect.soft(view.rows).toMatchObject([{ model: 'qwen-plus', from: label, to: label }]);
      expect(view.columns.map(({ header }) => header)).toContain('Settings');
      expect(view.rows).toMatchObject([{ settings, result: 'partially applied' }]);
      expect(benefitDetailLines(view, 76)?.join('\n')).toContain(settings);
    },
  );

  it.each([
    { first: 'accepted', second: 'accepted', to: 'off', label: 'not changed' },
    { first: 'accepted', second: 'accepted', to: null, label: 'state unknown' },
    { first: 'accepted', second: 'unverified', to: 'off', label: 'request unknown' },
    { first: 'unchanged', second: 'accepted', to: null, label: 'state unknown' },
    { first: 'unchanged', second: 'unverified', to: 'off', label: 'request unknown' },
  ] as const)('shows $label for grouped $first and $second settings ($to)', (scenario) => {
    const data = switchResult();
    const first = data.items[0]!;
    data.items = [
      scenario.first === 'unchanged'
        ? { ...first, from: 'on', to: 'on', result: 'unchanged', submitted: false }
        : { ...first, to: 'off', result: 'accepted' },
      { ...first, templateCode: 'other-setting', to: scenario.to, result: scenario.second },
    ];

    expect(buildSwitchViewModel(data).rows).toMatchObject([{ result: scenario.label }]);
  });

  it.each(['unsupported', 'no_valid_quota'] as const)(
    'shows a known accepted refusal (%s) as not changed and cannot switch',
    (reason) => {
      const data = switchResult({
        scope: 'all',
        items: [
          {
            ...switchResult().items[0]!,
            from: 'off',
            to: 'off',
            result: 'accepted',
            switchReason: reason,
          },
        ],
      });
      const original = structuredClone(data);
      const vm = buildSwitchViewModel(data);
      expect(vm.summary?.rows).toEqual([
        {
          success: '0',
          unchanged: '0',
          skipped: '0',
          notChanged: '1',
          failed: '0',
          unverified: '0',
        },
      ]);
      expect(vm.columns.map((column) => column.header)).toContain('Reason');
      expect(vm.rows[0]?.result).toBe('not changed');
      expect(renderBenefitText(vm)).toMatch(/Cannot switch/i);
      expect(renderBenefitText(vm)).not.toContain('Recheck:');
      expect(data).toEqual(original);
      expect(data.items[0]?.result).toBe('accepted');
    },
  );

  it.each([
    { result: 'accepted' as const, label: 'state unknown' },
    { result: 'unverified' as const, label: 'request unknown' },
  ])('keeps an unresolved $result result explicitly $label', ({ result, label }) => {
    const data = switchResult({
      scope: 'all',
      resultCompleteness: 'incomplete',
      outcome: 'unverified',
      items: [{ ...switchResult().items[0]!, to: null, result, switchReason: 'status_unknown' }],
    });
    const vm = buildSwitchViewModel(data);
    expect(vm.rows[0]?.result).toBe(label);
    expect(vm.summary?.rows).toEqual([
      { success: '0', unchanged: '0', skipped: '0', notChanged: '0', failed: '0', unverified: '1' },
    ]);
    expect(renderBenefitText(vm)).toContain('Recheck:');
  });

  it('keeps an unsubmitted skip in its own statistic without presenting a changed post-state', () => {
    const data = switchResult({
      scope: 'models',
      items: [
        {
          ...switchResult().items[0]!,
          from: 'off',
          to: 'off',
          result: 'skipped',
          submitted: false,
          skipReason: 'unsupported',
          switchReason: 'unsupported',
        },
      ],
      summary: {
        requestedModels: 1,
        observedChanged: 0,
        unchanged: 0,
        skipped: 1,
        accepted: 0,
        failed: 0,
        unverified: 0,
      },
    });
    const vm = buildSwitchViewModel(data);
    expect(vm.summary?.rows).toEqual([
      { success: '0', unchanged: '0', skipped: '1', notChanged: '0', failed: '0', unverified: '0' },
    ]);
    expect(vm.rows[0]).toMatchObject({ from: 'off', to: 'off' });
    expect(renderBenefitText(vm)).not.toContain('Recheck:');
  });

  it('describes an accepted known non-target state as not changed and permits recheck when the reason is unresolved', () => {
    const data = switchResult({
      items: [
        {
          modelCode: 'qwen-plus',
          templateCode: 'quota-plus-intl',
          from: 'off',
          to: 'off',
          result: 'accepted',
          submitted: true,
          switchReason: null,
          error: null,
        },
      ],
    });
    const vm = buildSwitchViewModel(data);
    expect(vm.summary?.rows).toEqual([
      { success: '0', unchanged: '0', skipped: '0', notChanged: '1', failed: '0', unverified: '0' },
    ]);
    expect(vm.rows[0]?.result).toBe('not changed');
    expect(renderBenefitText(vm)).toContain('Recheck:');
  });

  it.each([40, 120])(
    'keeps processing count differences out of human output at width %s',
    (width) => {
      const originalColumns = process.stdout.columns;
      Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
      try {
        const data = switchResult({
          scope: 'all',
          items: Array.from({ length: 508 }, (_, index) => ({
            modelCode: `model-${index}`,
            templateCode: `template-${index}`,
            from: 'off',
            to: 'off',
            result: 'unchanged',
            submitted: true,
            switchReason: null,
            error: null,
          })),
          counts: { success: 0, ignore: 516, failed: 0 },
          serverCounts: { success: 0, ignore: 516, failed: 0 },
          diagnostics: [{ code: 'COUNTS_NORMALIZED', message: 'Internal processing counts' }],
        });
        const original = structuredClone(data);
        const vm = buildSwitchViewModel(data);
        expect(vm.summary?.rows).toEqual([
          {
            success: '0',
            unchanged: '508',
            skipped: '0',
            notChanged: '0',
            failed: '0',
            unverified: '0',
          },
        ]);
        expect(vm.footer).toEqual(['Operation result: completed.']);
        const text = renderBenefitText(vm);
        expect(text).toContain('508');
        expect(text).not.toContain('516');
        expect(text).not.toContain('counting scopes');
        expect(text).not.toContain('processing counts');
        expect(text).not.toContain('use --format json');
        expect(data).toEqual(original);
      } finally {
        Object.defineProperty(process.stdout, 'columns', {
          configurable: true,
          value: originalColumns,
        });
      }
    },
  );

  it('separates unassociated service failures from model statistics and retains failure hints', () => {
    const data = switchResult({
      scope: 'all',
      outcome: 'partial_failure',
      resultCompleteness: 'incomplete',
      items: [
        {
          modelCode: 'qwen-plus',
          templateCode: 'quota-plus-intl',
          from: 'on',
          to: 'on',
          result: 'unchanged',
          submitted: true,
          switchReason: null,
          error: null,
        },
        {
          modelCode: null,
          templateCode: 'unassociated-template',
          from: null,
          to: null,
          result: 'failed',
          submitted: false,
          switchReason: null,
          error: { code: 'SERVICE_DENIED', message: 'External processing denied' },
        },
      ],
      counts: { success: 0, ignore: 1, failed: 1 },
      serverCounts: { success: 0, ignore: 1, failed: 1 },
      diagnostics: [
        {
          code: 'UNASSOCIATED_FAILURE',
          templateCode: 'unassociated-template',
          message: 'External processing denied',
        },
      ],
    });
    const vm = buildSwitchViewModel(data);
    expect(vm.summary?.rows).toEqual([
      { success: '0', unchanged: '1', skipped: '0', notChanged: '0', failed: '0', unverified: '0' },
    ]);
    expect(vm.rows).toEqual([]);
    const text = renderBenefitText(vm);
    expect(text).toContain('1 failure detail that could not be associated with a model');
    expect(text).not.toContain('without failure details');
    expect(text).toContain('External processing denied');
    expect(text).toContain('partially failed');
    expect(text).toContain('Result verification is incomplete');
    expect(text).toContain('Recheck:');
    expect(text).not.toContain('counting scopes');
    expect(text).not.toContain('processing counts differ');
  });

  it('retains a service failure reported only by its count', () => {
    const data = switchResult({
      scope: 'all',
      items: [],
      outcome: 'failed',
      resultCompleteness: 'incomplete',
      counts: { success: 0, ignore: 0, failed: 3 },
      serverCounts: { success: 0, ignore: 0, failed: 3 },
      diagnostics: [
        {
          code: 'BATCH_FAILURE_DETAILS_INCOMPLETE',
          count: 3,
          message: 'The service reported more failures than it returned in the failure list.',
        },
      ],
    });
    const original = structuredClone(data);
    const vm = buildSwitchViewModel(data);
    expect(vm.summary?.rows).toEqual([
      { success: '0', unchanged: '0', skipped: '0', notChanged: '0', failed: '0', unverified: '0' },
    ]);
    const text = renderBenefitText(vm);
    expect(text).toContain('3 failed processing items without failure details');
    expect(text).toContain('Result verification is incomplete');
    expect(text).not.toContain('could not be associated');
    expect(text).toContain('Operation result: failed.');
    expect(text).toContain('Recheck:');
    expect(text).not.toContain('counting scopes');
    expect(text).not.toContain('processing counts differ');
    expect(data).toEqual(original);
  });

  it('does not sum server counts with model counts or print an empty detail header', () => {
    const data = switchResult({
      scope: 'all',
      items: [
        {
          modelCode: 'model-a',
          templateCode: 'template-a',
          from: 'off',
          to: 'off',
          result: 'unchanged',
          submitted: true,
          switchReason: null,
          error: null,
        },
        {
          modelCode: 'model-b',
          templateCode: 'template-b',
          from: 'off',
          to: 'off',
          result: 'unchanged',
          submitted: true,
          switchReason: null,
          error: null,
        },
      ],
      counts: { success: 0, ignore: 3, failed: 0 },
      serverCounts: { success: 0, ignore: 3, failed: 0 },
    });
    const vm = buildSwitchViewModel(data);
    expect(vm.summary?.rows).toEqual([
      { success: '0', unchanged: '2', skipped: '0', notChanged: '0', failed: '0', unverified: '0' },
    ]);
    expect(vm.rows).toEqual([]);
    const text = renderBenefitText(vm);
    expect(text).not.toContain('2 models');
    expect(text).not.toContain('3 processing items');
    expect(text).not.toContain('From');
    expect(text).not.toContain('Reason');
    expect(data.serverCounts?.ignore).toBe(3);
  });

  it('projects local expiry boundary dates correctly', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expect(quotaExpiry('2026-11-08T12:00:00.000Z', null, OBSERVED_AT)).toBe('2026-11-08 (expired)');
    expect(quotaExpiry('2026-11-09T01:00:00.000Z', null, OBSERVED_AT)).toBe(
      '2026-11-09 (expires soon)',
    );
    expect(quotaExpiry('2026-11-15T12:00:00.000Z', null, OBSERVED_AT)).toBe(
      '2026-11-15 (expires soon)',
    );
    expect(quotaExpiry('2026-11-16T12:00:00.000Z', null, OBSERVED_AT)).toBe('2026-11-16');
  });
});

describe('benefit exact display formatting', () => {
  it.each([
    ['0', '0 tokens'],
    ['999', '999 tokens'],
    ['1000', '1K tokens'],
    ['123000', '123K tokens'],
    ['1000000', '1M tokens'],
    ['1000000000', '1B tokens'],
    ['0.00000000000000000001', '0.00000000000000000001 tokens'],
  ])('formats %s without altering its decimal precision', (input, expected) => {
    expect(formatBenefitAmount(input, 'tokens')).toBe(expected);
  });
  it.each<[string | null, string | null, string]>([
    ['877000', '1000000', '87.7%'],
    ['1', '3', '33.33%'],
    ['1', '32', '3.13%'],
    ['0', '10', '0%'],
    ['1', '0', 'unknown'],
    [null, '100', 'unknown'],
    ['1', null, 'unknown'],
    ['1', '-10', 'unknown'],
    ['0.00000000000000000001', '0.00000000000000000003', '33.33%'],
  ])('formats remaining %s / total %s as %s', (remaining, total, expected) => {
    expect(formatRemainingRate(remaining, total)).toBe(expected);
  });
});
