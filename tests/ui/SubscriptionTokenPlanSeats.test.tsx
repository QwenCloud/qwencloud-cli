import { describe, it, expect, vi } from 'vitest';
import { render } from 'ink-testing-library';
import React from 'react';
import stripAnsi from 'strip-ansi';
import {
  SubscriptionTokenPlanSeatsInk,
  renderSubscriptionTokenPlanSeatsInk,
  tokenPlanSeatsLines,
} from '../../src/ui/SubscriptionTokenPlanSeats.js';
import * as inkRenderer from '../../src/ui/render.js';
import type { InteractiveTableProps } from '../../src/ui/InteractiveTable.js';
import type {
  TokenPlanSeatsResult,
  TokenPlanSeatsRow,
  TokenPlanSeatsViewModel,
} from '../../src/types/tokenplan-subscription.js';
import { buildTokenPlanSeatsViewModel } from '../../src/view-models/subscription/tokenplan-seats.js';

function buildBaseVm(overrides: Partial<TokenPlanSeatsViewModel> = {}): TokenPlanSeatsViewModel {
  return {
    format: 'tui',
    page: { current: 1, size: 10, total: 0 },
    filter: { specType: null },
    items: [],
    header: undefined,
    rows: undefined,
    sections: undefined,
    footer: undefined,
    emptyPlaceholder: undefined,
    warnings: undefined,
    diagnostics: [],
    footnote: null,
    ...overrides,
  };
}

const SAMPLE_ROW: TokenPlanSeatsRow = {
  instanceCode: 'inst-001',
  seatId: 'seat-001',
  specType: 'pro',
  status: 'active',
  statusColor: 'green',
  memberId: 'mock-member',
  memberIdMasked: '138****5678',
  totalValue: '100,000.00',
  surplusValue: '91,284.56',
  assignment: 'ASSIGNED',
};

describe('SubscriptionTokenPlanSeatsInk', () => {
  it.each([40, 240])('renders complete independent seat times in UTC at %s columns', (columns) => {
    const item: TokenPlanSeatsResult['items'][number] = {
      instanceCode: 'first-seat',
      specType: 'pro',
      status: 'NORMAL',
      memberId: '',
      assignable: false,
      assignment: 'Unassigned',
      payMode: '',
      productType: '',
      cycle: null,
      config: null,
      commodityCode: 'sfm_tokenplanteams_dp_intl',
      edition: 'team',
      subscriptionStartAt: null,
      subscriptionEndAt: null,
    };
    const source = {
      page: { current: 1, size: 20, total: 2 },
      filter: { specType: null },
      diagnostics: [],
      items: [
        { ...item, seatStartAt: '2026-11-11T00:00:00.000Z', seatEndAt: '2026-11-12T00:00:00.000Z' },
        {
          ...item,
          instanceCode: 'refunded-seat',
          status: 'REFUNDED',
          seatStartAt: '2026-11-13T00:00:00.000Z',
          seatEndAt: '2026-11-14T00:00:00.000Z',
        },
      ],
    };
    const before = structuredClone(source);
    const original = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: columns });
    const vm = buildTokenPlanSeatsViewModel(source, 'tui');
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    try {
      expect(vm.rows).toMatchObject([
        { seatStartAt: '2026-11-11 00:00:00', seatEndAt: '2026-11-12 00:00:00' },
        { seatStartAt: '2026-11-13 00:00:00', seatEndAt: '2026-11-14 00:00:00' },
      ]);
      const text = tokenPlanSeatsLines(buildTokenPlanSeatsViewModel(source, 'text'), columns).join(
        '\n',
      );
      for (const output of [text, stripAnsi(lastFrame() ?? '')]) {
        expect(output).toContain('SEAT START AT');
        expect(output).toContain('SEAT END AT');
        for (const day of ['11', '12', '13', '14'])
          expect(output).toContain(`2026-11-${day} 00:00:00`);
        expect(output.match(/Times: UTC \(UTC\+0\)\./g)).toHaveLength(1);
        expect(output).not.toContain('Asia/Shanghai');
        expect(output).not.toContain('…');
        if (columns === 40) {
          expect(output.match(/SEAT START AT:/g)).toHaveLength(2);
          expect(output.match(/SEAT END AT:/g)).toHaveLength(2);
        }
      }
      expect(buildTokenPlanSeatsViewModel(source, 'json').items).toBe(source.items);
      expect(source).toStrictEqual(before);
    } finally {
      unmount();
      if (original) Object.defineProperty(process.stdout, 'columns', original);
      else Reflect.deleteProperty(process.stdout, 'columns');
    }
  });

  it('renders empty state when rows is undefined', () => {
    const vm = buildBaseVm({ rows: undefined });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('No seats matched the selected filters.');
    unmount();
  });

  it('renders empty state when rows is empty array', () => {
    const vm = buildBaseVm({ rows: [] });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('No seats matched the selected filters.');
    unmount();
  });

  it('renders custom emptyPlaceholder when provided', () => {
    const vm = buildBaseVm({ rows: [], emptyPlaceholder: 'Nothing here.' });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('Nothing here.');
    expect(out).not.toContain('No seats found.');
    unmount();
  });

  it('renders without header when header is falsy', () => {
    const vm = buildBaseVm({ rows: [SAMPLE_ROW], header: undefined });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).not.toContain('Total:');
    expect(out).not.toContain('Filter:');
    // Row data should still render
    expect(out).toContain('inst-001');
    unmount();
  });

  it('renders header when header is provided', () => {
    const vm = buildBaseVm({
      rows: [SAMPLE_ROW],
      header: { total: '5 seats', filter: 'pro' },
    });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('Total: 5 seats');
    expect(out).toContain('Filter: pro');
    unmount();
  });

  it('renders without footer when footer is falsy', () => {
    const vm = buildBaseVm({ rows: [SAMPLE_ROW], footer: undefined, footnote: null });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    // No pagination info
    expect(out).not.toContain('Page');
    expect(out).toContain('inst-001');
    unmount();
  });

  it('renders footer when footer is provided', () => {
    const vm = buildBaseVm({
      rows: [SAMPLE_ROW],
      footer: {
        pagination: 'Page 1/3 | Page size 10 | Showing 1 of 30 | Has more: yes',
        total: 'Total: 30',
        warnings: [],
      },
    });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('Page 1/3');
    expect(out).toContain('Showing 1/30');
    expect(out).not.toContain('Total: 30');
    unmount();
  });

  it('renders footnote as footer fallback when footer is undefined', () => {
    const vm = buildBaseVm({
      rows: [SAMPLE_ROW],
      footer: undefined,
      footnote: 'Data refreshed daily.',
    });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('Data refreshed daily.');
    unmount();
  });

  it('renders warnings block in empty state', () => {
    const vm = buildBaseVm({
      rows: [],
      warnings: ['Quota exceeded', 'Plan expiring soon'],
    });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('Quota exceeded');
    expect(out).toContain('Plan expiring soon');
    unmount();
  });

  it('does not render warnings block in empty state when warnings is undefined', () => {
    const vm = buildBaseVm({ rows: [], warnings: undefined });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('No seats matched the selected filters.');
    // Only the placeholder text, no extra warning lines
    unmount();
  });

  it('does not render warnings block in empty state when warnings is empty array', () => {
    const vm = buildBaseVm({ rows: [], warnings: [] });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('No seats matched the selected filters.');
    unmount();
  });

  it('renders warnings block with rows present', () => {
    const vm = buildBaseVm({
      rows: [SAMPLE_ROW],
      warnings: ['Rate limit approaching'],
    });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('inst-001');
    expect(out).toContain('Rate limit approaching');
    unmount();
  });

  it('does not render warnings block with rows when warnings is undefined', () => {
    const vm = buildBaseVm({ rows: [SAMPLE_ROW], warnings: undefined });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('inst-001');
    expect(out).not.toContain('Rate limit');
    unmount();
  });

  it('renders row data with correct column content', () => {
    const vm = buildBaseVm({ rows: [SAMPLE_ROW] });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('inst-001');
    expect(out).toContain('pro');
    expect(out).toContain('active');
    expect(out).toContain('138****5678');
    expect(out).toContain('100,000.00');
    expect(out).toContain('91,284.56');
    expect(out).toContain('ASSIGNED');
    unmount();
  });

  it('renders table header labels when rows are present', () => {
    const vm = buildBaseVm({ rows: [SAMPLE_ROW] });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('SEAT ID');
    expect(out).toContain('SEAT TYPE');
    expect(out).toContain('SEAT STATUS');
    expect(out).toContain('MEMBER');
    expect(out).toContain('TOTAL CREDITS');
    expect(out).toContain('REMAINING CREDITS');
    expect(out).toContain('ASSIGNMENT');
    unmount();
  });

  it('displays Instance Code as Seat ID while retaining backend Seat ID in the view model', () => {
    const vm = buildBaseVm({ rows: [SAMPLE_ROW], sections: [{ fields: [], rows: [SAMPLE_ROW] }] });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    try {
      const out = stripAnsi(lastFrame() ?? '');
      expect(out).toContain('SEAT ID');
      expect(out).not.toContain('INSTANCE CODE');
      expect(out).not.toContain('seat-001');
      expect(vm.rows![0].seatId).toBe('seat-001');
      expect(out).toContain('inst-001');
    } finally {
      unmount();
    }
  });

  it('renders header in empty state when header is provided', () => {
    const vm = buildBaseVm({
      rows: [],
      header: { total: '0 seats', filter: 'all' },
    });
    const { lastFrame, unmount } = render(<SubscriptionTokenPlanSeatsInk vm={vm} />);
    const out = stripAnsi(lastFrame() ?? '');
    expect(out).toContain('Total: 0 seats');
    expect(out).toContain('Filter: all');
    expect(out).toContain('No seats matched the selected filters.');
    unmount();
  });
});

const longSeatCredits = '123456789012345.123456789012';
const displayedLongSeatCredits = '123,456,789,012,345.123456789012';
type SeatPageRows = NonNullable<InteractiveTableProps['initialRows']>;
type SeatSectionsMode = 'original' | 'missing' | 'empty';

function seatCreditsPage(current: number, credits: string): TokenPlanSeatsResult {
  return {
    page: { current, size: 1, total: 2 },
    filter: { specType: null },
    diagnostics: [],
    items: [
      {
        instanceCode: `seat-${current}`,
        seatId: `seat-${current}`,
        specType: 'standard',
        status: 'NORMAL',
        memberId: `member-${current}`,
        memberDisplayName: 'Member',
        assignable: false,
        assignment: 'Unassigned',
        payMode: '',
        productType: '',
        cycle: {
          startTime: null,
          endTime: null,
          totalValue: credits,
          surplusValue: credits,
          unit: 'Credits',
        },
        config: null,
        commodityCode: 'sfm_tokenplanteams_dp_intl',
        edition: 'team',
        subscriptionId: `subscription-page-${current}`,
        subscriptionStartAt: '2026-11-01T00:00:00.000Z',
        subscriptionEndAt: '2026-12-01T00:00:00.000Z',
        seatStartAt: '2026-11-11T00:00:00.000Z',
        seatEndAt: '2026-11-12T00:00:00.000Z',
        totalCredits: credits,
        remainingCredits: credits,
      },
    ],
  };
}

function seatCreditsSectionsPage(
  current: number,
  credits: readonly [string, string],
): TokenPlanSeatsResult {
  const first = seatCreditsPage(current, credits[0]).items[0];
  const second = seatCreditsPage(current, credits[1]).items[0];
  return {
    page: { current, size: 2, total: 4 },
    filter: { specType: null },
    diagnostics: [],
    items: [
      {
        ...first,
        instanceCode: `first-${current}`,
        seatId: `first-${current}`,
        memberId: `first-${current}`,
        subscriptionId: `subscription-first-page-${current}`,
      },
      {
        ...second,
        instanceCode: `second-${current}`,
        seatId: `second-${current}`,
        memberId: `second-${current}`,
        subscriptionId: `subscription-second-page-${current}`,
      },
    ],
  };
}

function currentSeatPageOutput(
  props: InteractiveTableProps,
  rows: SeatPageRows,
  page: number,
  width: number,
) {
  Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
  const bodyLines = props.renderPageLines?.(rows, width, page);
  expect(bodyLines).toBeDefined();
  const summary = props.paginationSummary?.(page) ?? '';
  const footer = [
    ...(props.formatSummary?.(summary, page, width) ?? [summary]),
    ...(props.footerNotes?.(page, width) ?? []),
  ].join('\n');
  return { body: stripAnsi((bodyLines ?? []).join('\n')), footer: stripAnsi(footer) };
}

function expectSeatPageLayout(
  output: { body: string; footer: string },
  page: number,
  credits: string,
  layout: 'table' | 'item',
) {
  expect(output.body).toContain(credits);
  expect(output.body).toContain('TOTAL CREDITS');
  expect(output.body).toContain('REMAINING CREDITS');
  if (layout === 'table') {
    expect(output.body).toContain(' │ ');
    expect(output.body).not.toContain('SEAT ID:');
  } else {
    expect(output.body).toContain('SEAT ID:');
    expect(output.body).toContain(`TOTAL CREDITS: ${credits}`);
    expect(output.body).toContain(`REMAINING CREDITS: ${credits}`);
    expect(output.body).not.toContain(' │ ');
  }
  expect(output.body).toContain('2026-11-11 00:00:00');
  expect(output.body).toContain('2026-11-12 00:00:00');
  expect(output.body).not.toContain('…');
  expect(output.body).not.toContain('Widen the terminal');
  expect(output.footer.replace(/\s+/g, ' ')).toContain(`Page ${page}/2`);
  const allOutput = `${output.body}\n${output.footer}`;
  expect(allOutput.match(/Times: UTC \(UTC\+0\)\./g)).toHaveLength(1);
  expect(allOutput).not.toContain('Asia/Shanghai');
  expect.soft(allOutput.match(/Widen the terminal/g) ?? []).toHaveLength(layout === 'item' ? 1 : 0);
}

function expectStaticSeatLayout(
  vm: TokenPlanSeatsViewModel,
  width: number,
  credits: string,
  itemSections: number,
  totalSections: number,
) {
  const output = stripAnsi(tokenPlanSeatsLines(vm, width).join('\n'));
  expect(output).toContain(credits);
  expect(output.match(/SEAT ID:/g) ?? []).toHaveLength(itemSections);
  if (itemSections < totalSections) expect(output).toContain(' │ ');
  else expect(output).not.toContain(' │ ');
  expect(output).toContain('2026-11-11 00:00:00');
  expect(output).toContain('2026-11-12 00:00:00');
  expect(output.match(/Times: UTC \(UTC\+0\)\./g)).toHaveLength(1);
  expect(output).not.toContain('Asia/Shanghai');
  expect(output).not.toContain('…');
  expect.soft(output.match(/Widen the terminal/g) ?? []).toHaveLength(itemSections > 0 ? 1 : 0);
}

async function withSeatPageRendering(
  sources: TokenPlanSeatsResult[],
  inspect: (props: InteractiveTableProps, viewModels: TokenPlanSeatsViewModel[]) => Promise<void>,
  expectedLoadedPages: number[] = [2],
  sectionsMode: SeatSectionsMode = 'original',
) {
  const descriptors = [
    { stream: process.stdin, key: 'isTTY' },
    { stream: process.stdout, key: 'isTTY' },
    { stream: process.stdout, key: 'columns' },
    { stream: process.stdout, key: 'rows' },
  ].map(({ stream, key }) => ({
    stream,
    key,
    descriptor: Object.getOwnPropertyDescriptor(stream, key),
  }));
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 180 });
  Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 100 });
  const before = structuredClone(sources);
  const viewModels = sources.map((source) => {
    const vm = buildTokenPlanSeatsViewModel(source, 'tui');
    if (sectionsMode === 'empty') return { ...vm, sections: [] };
    if (sectionsMode === 'missing') {
      const legacy = { ...vm, sections: undefined };
      Reflect.deleteProperty(legacy, 'sections');
      return legacy;
    }
    return vm;
  });
  const loadedPages: number[] = [];
  const interactive = vi
    .spyOn(inkRenderer, 'renderInteractive')
    .mockImplementation(async (element) => {
      await inspect(element.props as InteractiveTableProps, viewModels);
    });
  try {
    await renderSubscriptionTokenPlanSeatsInk(viewModels[0], {
      loadPage: async (page) => {
        loadedPages.push(page);
        const index = sources.findIndex((candidate) => candidate.page.current === page);
        if (index < 0) throw new Error(`Missing seat page fixture ${page}`);
        return viewModels[index];
      },
      signal: new AbortController().signal,
      onInterrupt: () => undefined,
    });
    expect(interactive).toHaveBeenCalledOnce();
    expect(loadedPages).toEqual(expectedLoadedPages);
    for (const [index, source] of sources.entries()) {
      const json = buildTokenPlanSeatsViewModel(source, 'json');
      expect(json.items).toBe(source.items);
      expect(json.items).toEqual(before[index].items);
    }
    expect(sources).toStrictEqual(before);
  } finally {
    interactive.mockRestore();
    for (const { stream, key, descriptor } of descriptors) {
      if (descriptor) Object.defineProperty(stream, key, descriptor);
      else Reflect.deleteProperty(stream, key);
    }
  }
}

describe('Width hints for the current seat page', () => {
  it('matches the layout with a single footer hint when moving from short to long content at 180 columns and back through cache', async () => {
    await withSeatPageRendering(
      [seatCreditsPage(1, '100'), seatCreditsPage(2, longSeatCredits)],
      async (props) => {
        const firstRows = props.initialRows ?? [];
        expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
        const secondRows = await props.loadPage(2);
        expectSeatPageLayout(
          currentSeatPageOutput(props, secondRows, 2, 180),
          2,
          displayedLongSeatCredits,
          'item',
        );
        expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
        expectSeatPageLayout(
          currentSeatPageOutput(props, secondRows, 2, 180),
          2,
          displayedLongSeatCredits,
          'item',
        );
      },
    );
  });

  it('hides the hint for short content at 180 columns and restores it once on returning to cached long content', async () => {
    await withSeatPageRendering(
      [seatCreditsPage(1, longSeatCredits), seatCreditsPage(2, '100')],
      async (props) => {
        const firstRows = props.initialRows ?? [];
        expectSeatPageLayout(
          currentSeatPageOutput(props, firstRows, 1, 180),
          1,
          displayedLongSeatCredits,
          'item',
        );
        const secondRows = await props.loadPage(2);
        expectSeatPageLayout(currentSeatPageOutput(props, secondRows, 2, 180), 2, '100', 'table');
        expectSeatPageLayout(
          currentSeatPageOutput(props, firstRows, 1, 180),
          1,
          displayedLongSeatCredits,
          'item',
        );
        expectSeatPageLayout(currentSeatPageOutput(props, secondRows, 2, 180), 2, '100', 'table');
      },
    );
  });

  it('recomputes the layout and hint at 180, 240, and 180 columns while preserving complete Credits and UTC', async () => {
    await withSeatPageRendering(
      [seatCreditsPage(1, longSeatCredits), seatCreditsPage(2, '100')],
      async (props) => {
        const rows = props.initialRows ?? [];
        for (const width of [180, 240, 180]) {
          expectSeatPageLayout(
            currentSeatPageOutput(props, rows, 1, width),
            1,
            displayedLongSeatCredits,
            width === 180 ? 'item' : 'table',
          );
        }
      },
      [],
    );
  });

  it('lays out short and long subscriptions independently and updates one shared hint on resize and cached navigation', async () => {
    const sources = [
      seatCreditsSectionsPage(1, ['100', '100']),
      seatCreditsSectionsPage(2, ['100', longSeatCredits]),
    ];
    await withSeatPageRendering(sources, async (props, viewModels) => {
      const secondVm = viewModels[1];
      expect(secondVm.sections).toHaveLength(2);
      const firstRows = props.initialRows ?? [];
      expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
      const secondRows = await props.loadPage(2);
      for (const width of [180, 240, 180]) {
        expectStaticSeatLayout(secondVm, width, displayedLongSeatCredits, width === 180 ? 1 : 0, 2);
        const output = currentSeatPageOutput(props, secondRows, 2, width);
        const shortStart = output.body.indexOf('subscription-first-page-2');
        const longStart = output.body.indexOf('subscription-second-page-2');
        expect(shortStart).toBeGreaterThanOrEqual(0);
        expect(longStart).toBeGreaterThan(shortStart);
        const shortSection = output.body.slice(shortStart, longStart);
        const longSection = output.body.slice(longStart);
        expect(shortSection).toContain(' │ ');
        expect(shortSection).not.toContain('SEAT ID:');
        expect(shortSection).toContain('100');
        expect(longSection).toContain(displayedLongSeatCredits);
        expect(longSection).not.toContain('…');
        if (width === 180) {
          expect(longSection).toContain(`TOTAL CREDITS: ${displayedLongSeatCredits}`);
          expect(longSection).toContain(`REMAINING CREDITS: ${displayedLongSeatCredits}`);
          expect(longSection).toContain('SEAT ID:');
          expect(longSection).not.toContain(' │ ');
        } else {
          expect(longSection).toContain(' │ ');
          expect(longSection).not.toContain('SEAT ID:');
        }
        expect(output.body).not.toContain('Widen the terminal');
        expect(output.body).toContain('2026-11-11 00:00:00');
        expect(output.body).toContain('2026-11-12 00:00:00');
        expect(output.footer.replace(/\s+/g, ' ')).toContain('Page 2/2');
        const allOutput = `${output.body}\n${output.footer}`;
        expect(allOutput.match(/Times: UTC \(UTC\+0\)\./g)).toHaveLength(1);
        expect(allOutput).not.toContain('Asia/Shanghai');
        expect
          .soft(allOutput.match(/Widen the terminal/g) ?? [])
          .toHaveLength(width === 180 ? 1 : 0);
      }
      expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
    });
  });

  it('shows one hint for two itemized subscriptions, hides it in table layout at 240 columns, and restores it on resize back', async () => {
    const sources = [
      seatCreditsSectionsPage(1, ['100', '100']),
      seatCreditsSectionsPage(2, [longSeatCredits, longSeatCredits]),
    ];
    await withSeatPageRendering(sources, async (props, viewModels) => {
      const secondVm = viewModels[1];
      expect(secondVm.sections).toHaveLength(2);
      const firstRows = props.initialRows ?? [];
      expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
      const secondRows = await props.loadPage(2);
      for (const width of [180, 240, 180]) {
        expectStaticSeatLayout(secondVm, width, displayedLongSeatCredits, width === 180 ? 2 : 0, 2);
        const output = currentSeatPageOutput(props, secondRows, 2, width);
        const firstStart = output.body.indexOf('subscription-first-page-2');
        const secondStart = output.body.indexOf('subscription-second-page-2');
        expect(firstStart).toBeGreaterThanOrEqual(0);
        expect(secondStart).toBeGreaterThan(firstStart);
        for (const section of [
          output.body.slice(firstStart, secondStart),
          output.body.slice(secondStart),
        ]) {
          expect(section).toContain(displayedLongSeatCredits);
          expect(section).not.toContain('…');
          if (width === 180) {
            expect(section).toContain(`TOTAL CREDITS: ${displayedLongSeatCredits}`);
            expect(section).toContain(`REMAINING CREDITS: ${displayedLongSeatCredits}`);
            expect(section).toContain('SEAT ID:');
            expect(section).not.toContain(' │ ');
          } else {
            expect(section).toContain(' │ ');
            expect(section).not.toContain('SEAT ID:');
          }
        }
        expectSeatPageLayout(output, 2, displayedLongSeatCredits, width === 180 ? 'item' : 'table');
      }
      expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
    });
  });

  it.each(['missing', 'empty'] as const)(
    'uses legacy rows with sections=%s for static and paginated output, preserving cached pages and matching width hints',
    async (sectionsMode) => {
      await withSeatPageRendering(
        [seatCreditsPage(1, '100'), seatCreditsPage(2, longSeatCredits)],
        async (props, viewModels) => {
          for (const vm of viewModels) {
            expect(vm.rows).toHaveLength(1);
            if (sectionsMode === 'missing') {
              expect(Object.hasOwn(vm, 'sections')).toBe(false);
            } else {
              expect(vm.sections).toEqual([]);
            }
          }
          const firstRows = props.initialRows ?? [];
          expectStaticSeatLayout(viewModels[0], 180, '100', 0, 1);
          expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
          const secondRows = await props.loadPage(2);
          for (const width of [180, 240, 180]) {
            expectStaticSeatLayout(
              viewModels[1],
              width,
              displayedLongSeatCredits,
              width === 180 ? 1 : 0,
              1,
            );
            expectSeatPageLayout(
              currentSeatPageOutput(props, secondRows, 2, width),
              2,
              displayedLongSeatCredits,
              width === 180 ? 'item' : 'table',
            );
          }
          expectSeatPageLayout(currentSeatPageOutput(props, firstRows, 1, 180), 1, '100', 'table');
        },
        [2],
        sectionsMode,
      );
    },
  );
});
