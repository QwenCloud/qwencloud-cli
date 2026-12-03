import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import type { PaginatedTableOptions } from '../../src/ui/paginated-table.js';
import type { BillingPaygBreakdown } from '../../src/types/billing-payg.js';
import type { TokenPlanAddonsResult } from '../../src/types/tokenplan-addons.js';
import type { TokenPlanSeatsResult } from '../../src/types/tokenplan-subscription.js';
import { BILLING_UTC_TIME_NOTE } from '../../src/utils/date.js';

const renderer = vi.hoisted(() => vi.fn<(options: PaginatedTableOptions) => Promise<boolean>>());
vi.mock('../../src/ui/paginated-table.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/ui/paginated-table.js')>()),
  renderPaginatedTable: renderer,
}));

import { renderBillingPaygBreakdown } from '../../src/ui/BillingPaygBreakdown.js';
import {
  renderSubscriptionTokenPlanSeatsInk,
  tokenPlanSeatsLines,
} from '../../src/ui/SubscriptionTokenPlanSeats.js';
import { commercialOutputLines } from '../../src/ui/commercialOutput.js';
import {
  TokenPlanAddons,
  renderTokenPlanAddons,
  tokenPlanAddonSpec,
} from '../../src/ui/TokenPlanAddons.js';
import { buildBillingPaygBreakdownViewModel } from '../../src/view-models/billing/payg-breakdown.js';
import { buildTokenPlanSeatsViewModel } from '../../src/view-models/subscription/tokenplan-seats.js';
import { buildTokenPlanAddonsViewModel } from '../../src/view-models/subscription/tokenplan-addons.js';

const navigation = () => ({
  signal: new AbortController().signal,
  onInterrupt: vi.fn(),
});
const addons: TokenPlanAddonsResult = {
  parent: {
    subscriptionId: 'mock-parent',
    commodityCode: 'sfm_tokenplanteams_dp_intl',
    edition: 'team',
    tier: 'standard',
    status: 'active',
    endAt: '2026-12-01T00:00:00Z',
  },
  items: [
    {
      addonId: 'mock-addon-long-identifier',
      status: 'active',
      startAt: '2026-11-01T00:00:00Z',
      endAt: '2026-12-01T00:00:00Z',
      totalCredits: '100000',
      remainingCredits: '0',
      remainingPct: 0,
    },
  ],
  pagination: { page: 1, pageSize: 10, totalCount: 1, hasMore: false },
  completeness: 'complete',
  diagnostics: [],
  exitCode: 0,
};

const seats: TokenPlanSeatsResult = {
  page: { current: 1, size: 20, total: 1 },
  filter: { specType: null },
  diagnostics: [],
  items: [
    {
      instanceCode: 'mock-seat',
      specType: 'standard',
      status: 'NORMAL',
      memberId: '',
      assignable: true,
      assignment: 'unassigned',
      payMode: 'Subscription',
      productType: 'TokenPlan',
      cycle: null,
      config: null,
      subscriptionStartAt: '2026-11-18T12:00:00+08:00',
      subscriptionEndAt: '2026-12-18T12:00:00+08:00',
    },
  ],
};

describe('Billing and subscription list pagination', () => {
  it.each([40, 160])(
    'explains UTC seat times once in both static layouts at %i columns',
    (width) => {
      const before = structuredClone(seats);
      const vm = buildTokenPlanSeatsViewModel(seats, 'text');
      for (const styled of [false, true]) {
        const out = stripAnsi(tokenPlanSeatsLines(vm, width, styled).join('\n'));
        const wrapped = out.replace(/\s+/g, ' ');
        expect(wrapped).toContain('Subscription Start At: 2026-11-18 04:00:00');
        expect(wrapped).toContain('Subscription End At: 2026-12-18 04:00:00');
        expect(out.split(BILLING_UTC_TIME_NOTE)).toHaveLength(2);
      }
      expect(seats).toEqual(before);
    },
  );

  it.each([true, false])(
    'shows a timezone note only on pages with seat timestamps: %s',
    async (hasTimes) => {
      renderer.mockResolvedValue(true);
      const data: TokenPlanSeatsResult = hasTimes
        ? seats
        : {
            ...seats,
            items: [
              { ...seats.items[0]!, subscriptionStartAt: undefined, subscriptionEndAt: undefined },
            ],
          };
      const vm = buildTokenPlanSeatsViewModel(data, 'tui');
      await renderSubscriptionTokenPlanSeatsInk(vm, {
        ...navigation(),
        loadPage: vi.fn().mockResolvedValue(vm),
      });
      const options = renderer.mock.calls.at(-1)![0];
      expect(options.initial.notes?.includes(BILLING_UTC_TIME_NOTE)).toBe(hasTimes);
      expect((await options.loadPage(2)).notes?.includes(BILLING_UTC_TIME_NOTE)).toBe(hasTimes);
      expect(tokenPlanSeatsLines(vm, 160).join('\n').includes(BILLING_UTC_TIME_NOTE)).toBe(
        hasTimes,
      );
    },
  );

  it('paginates monthly PAYG rows without an amount footer', async () => {
    renderer.mockResolvedValue(true);
    const data: BillingPaygBreakdown = {
      period: { from: '2026-11', to: '2026-11' },
      items: [
        {
          billingMonth: '2026-11',
          model: 'qwen-plus',
          pretaxPayableAmount: '1.00',
          taxAmount: '0.10',
          payableAmount: null,
          currency: 'USD',
        },
      ],
      pagination: { page: 1, pageSize: 20, totalCount: 1, hasMore: false },
      collectionCompleteness: 'complete',
    };
    const vm = buildBillingPaygBreakdownViewModel(data, 'month');
    const loadPage = vi.fn().mockResolvedValue(vm);
    await renderBillingPaygBreakdown(vm, { ...navigation(), loadPage });
    const options = renderer.mock.calls.at(-1)![0];
    expect(options.summaryFooter).toBe(true);
    expect(options.initial.before).toEqual([
      'Period: 2026-11 → 2026-11    Region: —',
      'Filters: none',
    ]);
    expect(options.initial.after).toBeUndefined();
    expect(options.initial.totals).toBeUndefined();
    expect((await options.loadPage(2)).totals).toBeUndefined();
    expect(options.initial.rows).toEqual([['2026-11', 'qwen-plus', '1.00', '0.10', '—', 'USD']]);
  });

  it('enables seat summaries using the actual committed row count', async () => {
    renderer.mockResolvedValue(true);
    const vm = buildTokenPlanSeatsViewModel(
      {
        page: { current: 1, size: 20, total: 1 },
        filter: { specType: null },
        items: [
          {
            instanceCode: 'mock-seat',
            specType: 'standard',
            status: 'NORMAL',
            memberId: '',
            assignable: true,
            assignment: 'unassigned',
            payMode: 'Subscription',
            productType: 'TokenPlan',
            cycle: null,
            config: null,
          },
        ],
        diagnostics: [],
      },
      'tui',
    );
    await renderSubscriptionTokenPlanSeatsInk(vm, {
      ...navigation(),
      loadPage: vi.fn().mockResolvedValue(vm),
    });
    const options = renderer.mock.calls.at(-1)![0];
    expect(options.summaryFooter).toBe(true);
    expect(options.initial.rows).toHaveLength(1);
    expect(options.title).toBe('TEAM TOKEN PLAN SEATS');
  });

  it('preserves verified parent context and gives a narrow add-on hint in paginated output', async () => {
    renderer.mockResolvedValue(true);
    const vm = buildTokenPlanAddonsViewModel(addons, 'team');
    await renderTokenPlanAddons(vm, { ...navigation(), loadPage: vi.fn().mockResolvedValue(vm) });
    const options = renderer.mock.calls.at(-1)![0];
    expect(options.summaryFooter).toBe(true);
    expect(options.initial.before).toContain('Commodity: sfm_tokenplanteams_dp_intl');
    const lines = options.initial.renderLines!(28).map((line) => stripAnsi(line));
    expect(lines.join('').replace(/\s+/g, '')).toContain('mock-addon-long-identifier');
    expect(
      commercialOutputLines(tokenPlanAddonSpec(vm), 28).join(' ').replace(/\s+/g, ' '),
    ).toContain('Widen the terminal and rerun the command to view this section as a table.');
  });

  it('keeps static narrow add-ons and their summary complete', () => {
    const vm = buildTokenPlanAddonsViewModel(addons, 'team');
    const instance = render(<TokenPlanAddons vm={vm} width={32} />);
    try {
      const out = stripAnsi(instance.lastFrame() ?? '');
      expect(out.replace(/\s+/g, '')).toContain('mock-addon-long-identifier');
      expect(out.replace(/\s+/g, '')).toContain('Page1/1Pagesize10Showing1/1Hasmore:no');
      expect(out).toContain('Times: UTC (UTC+0).');
      expect(out.split('\n').every((line) => line.length <= 32)).toBe(true);
    } finally {
      instance.unmount();
    }
  });
});
