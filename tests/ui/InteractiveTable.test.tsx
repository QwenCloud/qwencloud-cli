import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { cleanup } from 'ink-testing-library';
import * as inkRenderer from '../../src/ui/render.js';
import { renderPaginatedTable } from '../../src/ui/paginated-table.js';
import {
  SUBSCRIPTION_ORDERS_COLUMNS,
  subscriptionOrderPageLines,
} from '../../src/ui/SubscriptionOrders.js';
import { COMMERCIAL_MIN_WIDTHS } from '../../src/ui/commercialOutput.js';
import { stripAnsi, visibleWidth } from '../../src/ui/textWrap.js';
import { renderTokenPlanAddons } from '../../src/ui/TokenPlanAddons.js';
import { buildTokenPlanAddonsViewModel } from '../../src/view-models/subscription/tokenplan-addons.js';
import type { TokenPlanAddonsResult } from '../../src/types/tokenplan-addons.js';
import { render } from 'ink-testing-library';

// ── Mock ink: capture useInput callback + provide stub useApp ───────────────
let capturedInputHandler: ((input: string, key: any) => void) | null = null;
const exitMock = vi.fn();

vi.mock('ink', async () => {
  const actual = await vi.importActual<typeof import('ink')>('ink');
  return {
    ...actual,
    useInput: (handler: any) => {
      capturedInputHandler = handler;
    },
    useApp: () => ({ exit: exitMock }),
  };
});

import { InteractiveTable, fixedTableFooterFits } from '../../src/ui/InteractiveTable.js';

function frame(el: React.ReactElement): string {
  const inst = render(el);
  const f = inst.lastFrame() ?? '';
  inst.unmount();
  return f;
}

const cols = [
  { key: 'id', header: 'ID' },
  { key: 'val', header: 'Val' },
];

// ── Terminal height control ────────────────────────────────────────────────
// useTerminalSize() (consumed by InteractiveTable for viewport sizing) reads
// process.stdout.rows. We override it per-test to drive the viewport window
// height (visibleRows ≈ termRows - RESERVED). Restored after each test.
const ORIGINAL_ROWS = process.stdout.rows;
const ORIGINAL_COLUMNS = process.stdout.columns;

function setTermRows(rows: number): void {
  Object.defineProperty(process.stdout, 'rows', { value: rows, configurable: true });
}

// Build N rows with zero-padded, individually identifiable ids: row-01 .. row-NN.
function makeRows(n: number): Record<string, string>[] {
  return Array.from({ length: n }, (_, i) => {
    const idx = String(i + 1).padStart(2, '0');
    return { id: `row-${idx}`, val: `v${idx}` };
  });
}

// Count trailing fully-blank lines in a rendered frame.
function trailingBlankLineCount(frameStr: string): number {
  const lines = frameStr.split('\n');
  let count = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() === '') count++;
    else break;
  }
  return count;
}

beforeEach(() => {
  capturedInputHandler = null;
  exitMock.mockReset();
  // Keep width wide so column wrapping never truncates/obscures the id cells.
  Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true });
});

afterEach(() => {
  Object.defineProperty(process.stdout, 'rows', { value: ORIGINAL_ROWS, configurable: true });
  Object.defineProperty(process.stdout, 'columns', {
    value: ORIGINAL_COLUMNS,
    configurable: true,
  });
});

describe('Commercial paging contracts through real UI components', () => {
  const descriptors = new Map<object, Map<string, PropertyDescriptor | undefined>>();
  const staticFrames: string[] = [];
  const resize = (width: number, height: number) => {
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: height });
    process.stdout.emit('resize');
  };
  const addonPage = (page: number, pagination: Partial<TokenPlanAddonsResult['pagination']> = {}) =>
    buildTokenPlanAddonsViewModel(
      {
        parent: null,
        items: [
          {
            addonId: `addon-page-${page}`,
            status: 'active',
            startAt: null,
            endAt: null,
            totalCredits: '20000.000000000001',
            remainingCredits: '0',
            remainingPct: 0,
          },
        ],
        pagination: { page, pageSize: 1, totalCount: 3, hasMore: page < 3, ...pagination },
        completeness: 'complete',
        diagnostics: [],
        exitCode: 0,
      },
      'team',
    );
  const navigation = (loadPage: (page: number) => Promise<ReturnType<typeof addonPage>>) => ({
    loadPage,
    signal: new AbortController().signal,
    onInterrupt: vi.fn(),
  });
  const orderRows = (page: number): Record<string, string>[] => [
    {
      orderId: `order-page-${page}`,
      subscriptionName: 'Enterprise',
      planOrSeatName: 'Team 5',
      orderTypeLabel: 'New',
      billingTerm: 'Yearly',
      createdAt: '2026-11-01 12:34:56',
      paidAt: '2026-11-01 12:35:00',
      statusLabel: 'Paid',
      pretax: '0.100000000001 USD',
      tax: '0.023456789011 USD',
      amount: '0.123456789012 USD',
    },
  ];
  const tablePage = (page: number, totals: number) => ({
    rows: orderRows(page).map((row) => SUBSCRIPTION_ORDERS_COLUMNS.map(({ key }) => row[key])),
    renderLines: (width: number) =>
      subscriptionOrderPageLines(orderRows(page), width, page - 1) ?? [],
    totals: Array.from({ length: totals }, (_, index) => `total-${index}: 0.123456789012 USD`),
    notes: ['Complete note.'],
  });
  beforeEach(() => {
    for (const [stream, keys] of [
      [process.stdin, ['isTTY']],
      [process.stdout, ['isTTY', 'columns', 'rows']],
    ] as const) {
      descriptors.set(
        stream,
        new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(stream, key)])),
      );
      Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
    }
    resize(240, 40);
    staticFrames.length = 0;
    vi.spyOn(inkRenderer, 'renderWithInk').mockImplementation(async (element) => {
      const view = render(element);
      try {
        staticFrames.push(stripAnsi(view.lastFrame() ?? ''));
      } finally {
        view.unmount();
      }
    });
  });
  afterEach(async () => {
    cleanup();
    await new Promise((done) => setImmediate(done));
    vi.restoreAllMocks();
    for (const [stream, keys] of descriptors)
      for (const [key, descriptor] of keys) {
        if (descriptor) Object.defineProperty(stream, key, descriptor);
        else Reflect.deleteProperty(stream, key);
      }
    descriptors.clear();
  });

  it.each([
    { totalCount: 4 },
    { totalCount: 2 },
    { page: 1 },
    { pageSize: 2 },
    { totalCount: null },
  ])('rejects changed addon pagination before committing the next page: %j', async (pagination) => {
    const loadPage = vi.fn(async () => addonPage(2, pagination));
    const onInterrupt = vi.fn();
    vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
      const view = render(element);
      try {
        await vi.waitFor(() => expect(view.lastFrame()).toContain('addon-page-1'));
        capturedInputHandler?.('n', {});
        await vi.waitFor(() => expect(exitMock).toHaveBeenCalledOnce());
        expect(view.lastFrame()).toContain('Rerun the query to refresh the pages.');
        expect(view.lastFrame()).toContain('Page 1/3');
        expect(view.lastFrame()).not.toContain('addon-page-2');
      } finally {
        view.unmount();
      }
    });
    await expect(
      renderTokenPlanAddons(addonPage(1), { ...navigation(loadPage), onInterrupt }),
    ).rejects.toMatchObject({ code: 'PAGINATION_CHANGED', exitCode: 1 });
    expect(loadPage).toHaveBeenCalledExactlyOnceWith(2);
    expect(onInterrupt).not.toHaveBeenCalled();
    expect(staticFrames).toEqual([]);
  });

  it('keeps verified addon totals, metadata and zero Credits on normal and cached returns', async () => {
    const loadPage = vi.fn(async (page: number) => addonPage(page));
    vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
      const view = render(element);
      try {
        await vi.waitFor(() => expect(view.lastFrame()).toContain('addon-page-1'));
        for (const [key, page] of [
          ['n', 2],
          ['p', 1],
          ['n', 2],
        ] as const) {
          capturedInputHandler?.(key, {});
          await vi.waitFor(() => expect(view.lastFrame()).toContain(`addon-page-${page}`));
          expect(view.lastFrame()).toContain(`Page ${page}/3`);
          expect(view.lastFrame()).toContain('Showing 1 of 3');
          expect(view.lastFrame()).toContain('20000.000000000001');
        }
        expect(loadPage).toHaveBeenCalledExactlyOnceWith(2);
        resize(60, 30);
        await vi.waitFor(() => expect(view.lastFrame()).toContain('Add-on ID: addon-page-2'));
        expect(view.lastFrame()).toContain('Remaining Credits: 0');
        resize(240, 40);
        await vi.waitFor(() => expect(view.lastFrame()).toContain(' │ '));
        expect(view.lastFrame()).toContain('addon-page-2');
        expect(exitMock).not.toHaveBeenCalled();
        capturedInputHandler?.('q', {});
        expect(exitMock).toHaveBeenCalledOnce();
      } finally {
        view.unmount();
      }
    });
    await renderTokenPlanAddons(addonPage(1), navigation(loadPage));
    expect(staticFrames).toEqual([]);
  });

  it('prints the full addon page without entering interaction at 12 by 6', async () => {
    resize(12, 6);
    const interactive = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
    const loadPage = vi.fn(async (page: number) => addonPage(page));
    await renderTokenPlanAddons(addonPage(1), navigation(loadPage));
    expect(interactive).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
    expect(staticFrames).toHaveLength(1);
    const compact = staticFrames[0].replace(/\s/g, '');
    expect(compact).toContain('addon-page-1');
    expect(compact).toContain('20000.000000000001');
    expect(compact).toContain('Page1/3Pagesize1Showing1/3Hasmore:yes');
    expect(compact).toContain('Thecurrentpageisshowninfull.');
  });

  it('propagates Ctrl+C as exit 130 while the real addon paginator is loading', async () => {
    let finish: ((page: ReturnType<typeof addonPage>) => void) | undefined;
    const loadPage = vi.fn(
      () =>
        new Promise<ReturnType<typeof addonPage>>((resolve) => {
          finish = resolve;
        }),
    );
    const options = navigation(loadPage);
    vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
      const view = render(element);
      try {
        await vi.waitFor(() => expect(view.lastFrame()).toContain('addon-page-1'));
        capturedInputHandler?.('n', {});
        await vi.waitFor(() => expect(view.lastFrame()).toContain('Loading page 2'));
        expect(view.lastFrame()).toContain('Page 1/3');
        capturedInputHandler?.('c', { ctrl: true });
        expect(exitMock).toHaveBeenCalledOnce();
      } finally {
        view.unmount();
      }
    });
    try {
      await expect(renderTokenPlanAddons(addonPage(1), options)).rejects.toMatchObject({
        code: 'INTERRUPTED',
        exitCode: 130,
      });
      expect(options.onInterrupt).toHaveBeenCalledOnce();
      expect(staticFrames).toEqual([]);
    } finally {
      finish?.(addonPage(2));
    }
  });

  it.each([0, 1, 3])('prints full commercial orders at 12 by 6 with %s totals', async (totals) => {
    resize(12, 6);
    const interactive = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
    const loadPage = vi.fn(async () => tablePage(2, totals));
    await renderPaginatedTable({
      title: 'SUBSCRIPTION ORDERS',
      headers: SUBSCRIPTION_ORDERS_COLUMNS.map(({ header }) => header),
      total: 3,
      pageSize: 1,
      page: 1,
      summaryFooter: true,
      minWidths: COMMERCIAL_MIN_WIDTHS.orders,
      initial: tablePage(1, totals),
      loadPage,
    });
    expect(interactive).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
    expect(staticFrames).toHaveLength(1);
    const compact = staticFrames[0].replace(/\s/g, '');
    for (const { key, header } of SUBSCRIPTION_ORDERS_COLUMNS)
      expect(compact).toContain(`${header}:${orderRows(1)[0][key]}`.replace(/\s/g, ''));
    expect(compact).toContain('Page1/3Pagesize1Showing1/3Hasmore:yes');
    for (let index = 0; index < totals; index++)
      expect(compact).toContain(`total-${index}:0.123456789012USD`);
    expect(compact).toContain('Completenote.');
    expect(compact).toContain('Thecurrentpageisshowninfull.');
    expect(staticFrames[0].split('\n').every((line) => visibleWidth(line) <= 12)).toBe(true);
  });

  it.each([
    { totals: 0, height: 8 },
    { totals: 1, height: 8 },
    { totals: 3, height: 9 },
  ])(
    'reserves body and loading space above both height limits with $totals totals',
    async ({ totals, height }) => {
      const loadPage = vi.fn(async () => ({ rows: [['second']], renderLines: () => ['second'] }));
      const options = {
        title: 'ORDERS',
        headers: ['ID'],
        total: 2,
        pageSize: 1,
        page: 1,
        summaryFooter: true,
        initial: {
          rows: [['first']],
          renderLines: () => ['first'],
          totals: Array.from({ length: totals }, (_, index) => `total-${index}`),
        },
        loadPage,
      };
      resize(240, height - 1);
      const interactive = vi.spyOn(inkRenderer, 'renderInteractive').mockResolvedValue(undefined);
      await renderPaginatedTable(options);
      expect(interactive).not.toHaveBeenCalled();
      expect(staticFrames).toHaveLength(1);
      resize(240, height);
      interactive.mockImplementation(async (element) => {
        const view = render(element);
        try {
          await vi.waitFor(() => expect(view.lastFrame()).toContain('first'));
          expect(exitMock).not.toHaveBeenCalled();
          expect((view.lastFrame() ?? '').split('\n').length).toBeLessThan(height);
          capturedInputHandler?.('n', {});
          await vi.waitFor(() => expect(view.lastFrame()).toContain('second'));
          expect(exitMock).not.toHaveBeenCalled();
        } finally {
          view.unmount();
        }
      });
      await renderPaginatedTable(options);
      expect(interactive).toHaveBeenCalledOnce();
      expect(staticFrames).toHaveLength(1);
    },
  );

  describe.each([0, 1, 3])('committed-page fallback with %s totals', (totals) => {
    it.each(['committed', 'loading-resolve', 'loading-reject'] as const)(
      'ignores late requests and keys after %s resize',
      async (state) => {
        let finish: ((page: ReturnType<typeof tablePage>) => void) | undefined;
        let fail: ((error: Error) => void) | undefined;
        const pending = new Promise<ReturnType<typeof tablePage>>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        });
        const loadPage = vi.fn(async (page: number) =>
          page === 2 ? tablePage(2, totals) : pending,
        );
        const onInterrupt = vi.fn();
        vi.spyOn(inkRenderer, 'renderInteractive').mockImplementation(async (element) => {
          const view = render(element);
          try {
            await vi.waitFor(() => expect(view.lastFrame()).toContain('order-page-1'));
            capturedInputHandler?.('n', {});
            await vi.waitFor(() => expect(view.lastFrame()).toContain('order-page-2'));
            if (state !== 'committed') {
              capturedInputHandler?.('n', {});
              await vi.waitFor(() => expect(view.lastFrame()).toContain('Loading page 3'));
              expect(view.lastFrame()).toContain('Page 2/3');
            }
            resize(12, 6);
            await vi.waitFor(() => expect(exitMock).toHaveBeenCalledOnce());
            if (state === 'loading-reject') fail?.(new Error('late failure'));
            else finish?.(tablePage(3, totals));
            capturedInputHandler?.('c', { ctrl: true });
            capturedInputHandler?.('n', {});
            await new Promise((done) => setImmediate(done));
            expect(exitMock).toHaveBeenCalledOnce();
            expect(view.lastFrame()).not.toContain('late failure');
          } finally {
            view.unmount();
          }
        });
        await renderPaginatedTable({
          title: 'SUBSCRIPTION ORDERS',
          headers: SUBSCRIPTION_ORDERS_COLUMNS.map(({ header }) => header),
          total: 3,
          pageSize: 1,
          page: 1,
          summaryFooter: true,
          minWidths: COMMERCIAL_MIN_WIDTHS.orders,
          initial: tablePage(1, totals),
          loadPage,
          onInterrupt,
        });
        expect(staticFrames).toHaveLength(1);
        const compact = staticFrames[0].replace(/\s/g, '');
        for (const { key, header } of SUBSCRIPTION_ORDERS_COLUMNS)
          expect(compact).toContain(`${header}:${orderRows(2)[0][key]}`.replace(/\s/g, ''));
        expect(compact).not.toMatch(/order-page-[13]|latefailure/);
        expect(compact).toContain('Page2/3Pagesize1Showing1/3Hasmore:yes');
        expect(compact).toContain('Completenote.');
        expect(compact).toContain('Thecurrentpageisshowninfull.');
        for (let index = 0; index < totals; index++)
          expect(compact).toContain(`total-${index}:0.123456789012USD`);
        expect(onInterrupt).not.toHaveBeenCalled();
        expect(loadPage.mock.calls.map(([page]) => page)).toEqual(
          state === 'committed' ? [2] : [2, 3],
        );
      },
    );
  });
});

describe('<InteractiveTable /> rendering branches', () => {
  it('wraps the complete summary without confusing data rows and viewport lines', () => {
    Object.defineProperty(process.stdout, 'columns', { value: 32, configurable: true });
    setTermRows(22);
    const summary = 'Page 1/2 | Page size 40 | Showing 40 of 80 | Has more: yes';
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={80}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
        paginationSummary={() => summary}
      />,
    );
    expect(out.replace(/\s+/g, '')).toContain(summary.replace(/\s+/g, ''));
    expect(out).toContain('row-01');
    expect(out).not.toContain('row-40');
    expect(out.split('\n').length).toBeLessThanOrEqual(22);
    expect(out.split('\n').every((line) => line.length <= 32)).toBe(true);
  });

  it('scrolls long scope context together with rows when the summary uses multiple lines', () => {
    Object.defineProperty(process.stdout, 'columns', { value: 32, configurable: true });
    setTermRows(22);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={80}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
        contextLines={Array.from({ length: 10 }, (_, index) => `scope-${index}`)}
        paginationSummary={() => 'Page 1/2 | Page size 40 | Showing 40 of 80 | Has more: yes'}
      />,
    );
    try {
      expect(lastFrame()).toContain('scope-0');
      expect((lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(22);
      for (let index = 0; index < 11; index++) capturedInputHandler!('j', {});
      expect(lastFrame()).not.toContain('scope-0');
      expect(lastFrame()).toContain('row-01');
      expect((lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(22);
    } finally {
      unmount();
    }
  });

  it('keeps summaries on the displayed page through pending loads and cached navigation', async () => {
    let resolvePage: (rows: Record<string, string>[]) => void = () => {};
    const loadPage = vi.fn<(page: number) => Promise<Record<string, string>[]>>(
      () =>
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
    );
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={2}
        perPage={1}
        loadPage={loadPage}
        initialRows={[{ id: 'first-record', val: 'one' }]}
        paginationSummary={(page) => `summary-of-page-${page}`}
        footerTotals={(page) => [`total-of-page-${page}`]}
        footerNotes={(page) => [`note-of-page-${page}`]}
      />,
    );
    try {
      capturedInputHandler!('n', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('summary-of-page-1');
      expect(lastFrame()).not.toContain('summary-of-page-2');
      expect(lastFrame()).toContain('total-of-page-1');
      expect(lastFrame()).not.toContain('total-of-page-2');
      resolvePage([{ id: 'second-record', val: 'two' }]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('summary-of-page-2');
      expect(lastFrame()).toContain('total-of-page-2');
      expect(lastFrame()).not.toContain('total-of-page-1');
      expect(lastFrame()!.indexOf('q/↵ quit')).toBeLessThan(
        lastFrame()!.indexOf('total-of-page-2'),
      );
      expect(lastFrame()!.indexOf('total-of-page-2')).toBeLessThan(
        lastFrame()!.indexOf('note-of-page-2'),
      );
      capturedInputHandler!('p', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('summary-of-page-1');
      expect(lastFrame()).not.toContain('second-record');
      expect(lastFrame()).toContain('total-of-page-1');
      expect(loadPage).toHaveBeenCalledExactlyOnceWith(2);
    } finally {
      unmount();
    }
  });

  it('shows loading state when no initialRows', () => {
    const loadPage = vi.fn().mockReturnValue(new Promise(() => {})); // never resolves
    const out = frame(
      <InteractiveTable columns={cols} totalItems={10} perPage={5} loadPage={loadPage} />,
    );
    expect(out).toContain('Loading');
  });

  it('uses initialRows immediately without loading state', () => {
    const loadPage = vi.fn();
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={3}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    expect(out).toContain('r1');
    expect(out).not.toContain('Loading');
    expect(loadPage).not.toHaveBeenCalled();
  });

  it('renders error state when loadPage rejects', async () => {
    const loadPage = vi.fn().mockRejectedValue(new Error('network down'));
    const { lastFrame, unmount } = render(
      <InteractiveTable columns={cols} totalItems={5} perPage={5} loadPage={loadPage} />,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(lastFrame()).toMatch(/Error.*network down/);
    unmount();
  });

  it('renders title when title is provided', () => {
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
        title="My Title"
        subtitle="My Sub"
      />,
    );
    expect(out).toContain('My Title');
  });

  it('renders persistent footer row', () => {
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
        footer={{ id: 'TOTAL', val: '1' }}
      />,
    );
    expect(out).toContain('TOTAL');
  });

  it('shows page X/Y info bar with nav hints', () => {
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    expect(out).toMatch(/Page 1\/4/);
    expect(out).toContain('next');
    expect(out).toContain('quit');
  });
});

describe('<InteractiveTable /> keyboard interactions (via mocked useInput)', () => {
  it.each(['next', 'previous'])(
    'retries a failed %s page from the page still displayed',
    async (direction) => {
      const loadPage = vi
        .fn<(page: number) => Promise<Record<string, string>[]>>()
        .mockRejectedValueOnce(new Error('Mock unavailable'))
        .mockResolvedValueOnce([{ id: 'retry-success', val: 'ready' }]);
      const { lastFrame, unmount } = render(
        <InteractiveTable
          columns={cols}
          totalItems={3}
          perPage={1}
          loadPage={loadPage}
          initialPage={2}
          initialRows={[{ id: 'page-two', val: 'current' }]}
          footerTotals={(page) => [`TOTAL: page-${page}`]}
        />,
      );
      try {
        const key = direction === 'next' ? 'n' : 'p';
        const requested = direction === 'next' ? 3 : 1;
        capturedInputHandler!(key, {});
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(lastFrame()).toContain('Page 2/3');
        expect(lastFrame()).toContain(`(page ${requested})`);
        expect(lastFrame()).toContain('TOTAL: page-2');
        expect(lastFrame()).not.toContain(`TOTAL: page-${requested}`);
        capturedInputHandler!(key, {});
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(loadPage.mock.calls).toEqual([[requested], [requested]]);
        expect(lastFrame()).toContain('retry-success');
        expect(lastFrame()).toContain(`Page ${requested}/3`);
        expect(lastFrame()).toContain(`TOTAL: page-${requested}`);
        expect(lastFrame()).not.toContain('Mock unavailable');
        expect(exitMock).not.toHaveBeenCalled();
      } finally {
        unmount();
      }
    },
  );

  it('exits after notifying a page error when the consumer explicitly requests it', async () => {
    const failure = new Error('Mock unavailable');
    const onLoadError = vi.fn();
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={2}
        perPage={1}
        loadPage={vi.fn().mockRejectedValue(failure)}
        initialRows={[{ id: 'first', val: 'current' }]}
        onLoadError={onLoadError}
        exitOnLoadError
      />,
    );
    try {
      capturedInputHandler!('n', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(onLoadError).toHaveBeenCalledExactlyOnceWith(failure);
      expect(exitMock).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });

  it('clamps the stored scroll position when the terminal grows and then shrinks', async () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={10}
        perPage={10}
        loadPage={vi.fn()}
        initialRows={makeRows(10)}
      />,
    );
    try {
      for (let index = 0; index < 20; index++) capturedInputHandler!('j', {});
      expect(lastFrame()).toContain('row-10');
      setTermRows(40);
      process.stdout.emit('resize');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('row-01');
      setTermRows(12);
      process.stdout.emit('resize');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('row-01');
      expect(lastFrame()).not.toContain('row-10');
    } finally {
      unmount();
    }
  });
  it('calls exit() on q', () => {
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={5}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    expect(capturedInputHandler).toBeTruthy();
    capturedInputHandler!('q', {});
    expect(exitMock).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('calls exit() on Escape', () => {
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={5}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('', { escape: true });
    expect(exitMock).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('calls exit() on Enter', () => {
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={5}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('', { return: true });
    expect(exitMock).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('navigates next page via "n" when not on last page', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'p2', val: 'v2' }]);
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'p1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('n', {});
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledWith(2);
    unmount();
  });

  it('navigates next via rightArrow', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'p2', val: 'v2' }]);
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'p1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('', { rightArrow: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledWith(2);
    unmount();
  });

  it('does not advance past totalPages', () => {
    const loadPage = vi.fn();
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={3}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('n', {});
    capturedInputHandler!('', { rightArrow: true });
    expect(loadPage).not.toHaveBeenCalled();
    unmount();
  });

  it('navigates previous via "p" when page > 1', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'r1', val: 'v1' }]);
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialPage={3}
      />,
    );
    await new Promise((r) => setTimeout(r, 20));
    loadPage.mockClear();
    capturedInputHandler!('p', {});
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledWith(2);
    unmount();
  });

  it('navigates previous via leftArrow', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'x', val: 'y' }]);
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialPage={2}
      />,
    );
    await new Promise((r) => setTimeout(r, 20));
    loadPage.mockClear();
    capturedInputHandler!('', { leftArrow: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledWith(1);
    unmount();
  });

  it('does not navigate previous when on page 1', () => {
    const loadPage = vi.fn();
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    loadPage.mockClear();
    capturedInputHandler!('p', {});
    capturedInputHandler!('', { leftArrow: true });
    expect(loadPage).not.toHaveBeenCalled();
    unmount();
  });

  it('ignores keys while loading', async () => {
    let resolver: (v: any) => void = () => {};
    const loadPage = vi.fn(
      () =>
        new Promise<any>((r) => {
          resolver = r;
        }),
    );
    const { unmount } = render(
      <InteractiveTable columns={cols} totalItems={20} perPage={5} loadPage={loadPage} />,
    );
    // Wait for the initial useEffect to fire loadPage(1)
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledTimes(1);
    // Now press 'n' while still loading (resolver hasn't been called)
    capturedInputHandler!('n', {});
    await new Promise((r) => setTimeout(r, 20));
    // Still 1 call - 'n' was ignored because loading=true
    expect(loadPage).toHaveBeenCalledTimes(1);
    // Cleanup
    resolver([{ id: 'x', val: 'y' }]);
    unmount();
  });

  it('caches pages: revisiting does not re-call loadPage', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'r2', val: 'v2' }]);
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('n', {});
    await new Promise((r) => setTimeout(r, 20));
    expect(loadPage).toHaveBeenCalledTimes(1);

    capturedInputHandler!('p', {});
    await new Promise((r) => setTimeout(r, 20));
    // page 1 was cached from initialRows → no new call
    expect(loadPage).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('shows a later-page failure without exiting and restores synchronized cached pages', async () => {
    const failure = new Error('Mock later page unavailable');
    const onLoadError = vi.fn<(error: unknown) => void>();
    const controller = new AbortController();
    const loadPage = vi
      .fn<(page: number) => Promise<Record<string, string>[]>>()
      .mockResolvedValueOnce([{ id: 'cached-page-two', val: 'second' }])
      .mockRejectedValueOnce(failure);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={3}
        perPage={1}
        loadPage={loadPage}
        initialRows={[{ id: 'cached-page-one', val: 'first' }]}
        onLoadError={onLoadError}
        signal={controller.signal}
      />,
    );
    try {
      expect(lastFrame()).toContain('cached-page-one');
      expect(lastFrame()).toContain('Page 1/3');
      capturedInputHandler!('n', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('cached-page-two');
      expect(lastFrame()).toContain('Page 2/3');

      capturedInputHandler!('n', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toMatch(/Error.*Mock later page unavailable/);
      expect(onLoadError).toHaveBeenCalledExactlyOnceWith(failure);
      expect(exitMock).not.toHaveBeenCalled();

      capturedInputHandler!('p', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('cached-page-one');
      expect(lastFrame()).toContain('Page 1/3');
      expect(lastFrame()).not.toContain('Mock later page unavailable');
      expect(lastFrame()).not.toContain('cached-page-two');

      capturedInputHandler!('p', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('cached-page-one');
      expect(lastFrame()).toContain('Page 1/3');
      expect(lastFrame()).not.toContain('cached-page-two');

      capturedInputHandler!('n', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lastFrame()).toContain('cached-page-two');
      expect(lastFrame()).toContain('Page 2/3');
      expect(lastFrame()).not.toContain('cached-page-one');
      expect(loadPage.mock.calls).toEqual([[2], [3]]);
      expect(onLoadError).toHaveBeenCalledTimes(1);
      expect(exitMock).not.toHaveBeenCalled();
    } finally {
      unmount();
    }
  });

  it('clamps initialPage > totalPages down to totalPages', async () => {
    const loadPage = vi.fn().mockResolvedValue([{ id: 'last', val: '99' }]);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={5}
        perPage={5}
        loadPage={loadPage}
        initialPage={99}
      />,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(lastFrame()).toMatch(/Page 1\/1/);
    unmount();
  });

  it('ignores other unrecognized keys (no exit, no nav)', () => {
    const loadPage = vi.fn();
    const { unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={20}
        perPage={5}
        loadPage={loadPage}
        initialRows={[{ id: 'r1', val: 'v1' }]}
      />,
    );
    capturedInputHandler!('z', {});
    capturedInputHandler!('x', {});
    expect(exitMock).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
    unmount();
  });
});

describe('<InteractiveTable /> viewport windowing (row-level scroll)', () => {
  it('renders only the viewport window, not the entire page', () => {
    setTermRows(12);
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    // Head of the page is inside the window.
    expect(out).toContain('row-01');
    // Tail row is far beyond the window (40 rows, ~12-row terminal) → must be sliced out.
    expect(out).not.toContain('row-40');
  });

  it('scrolls the window down on ↓ revealing later rows', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    // Initially row-20 is below the window.
    expect(lastFrame() ?? '').not.toContain('row-20');

    // Scroll down enough rows for row-20 to enter the viewport.
    for (let i = 0; i < 19; i++) {
      capturedInputHandler!('', { downArrow: true });
    }

    const after = lastFrame() ?? '';
    expect(after).toContain('row-20');
    // The original top row has scrolled out of the window.
    expect(after).not.toContain('row-01');
    unmount();
  });

  it('scrolls the window down on "j" (vim key)', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    expect(lastFrame() ?? '').not.toContain('row-15');
    for (let i = 0; i < 14; i++) {
      capturedInputHandler!('j', {});
    }
    expect(lastFrame() ?? '').toContain('row-15');
    unmount();
  });

  // ── Scroll up rolls back ──────────────────────────────────────────────────
  it('scrolls back up on ↑ returning to earlier rows', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    // Scroll down so the top is no longer visible.
    for (let i = 0; i < 19; i++) {
      capturedInputHandler!('', { downArrow: true });
    }
    expect(lastFrame() ?? '').not.toContain('row-01');

    // Scroll all the way back up.
    for (let i = 0; i < 19; i++) {
      capturedInputHandler!('', { upArrow: true });
    }
    const back = lastFrame() ?? '';
    expect(back).toContain('row-01');
    expect(back).not.toContain('row-20');
    unmount();
  });

  it('scrolls back up on "k" (vim key)', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    for (let i = 0; i < 14; i++) {
      capturedInputHandler!('j', {});
    }
    expect(lastFrame() ?? '').not.toContain('row-01');
    for (let i = 0; i < 14; i++) {
      capturedInputHandler!('k', {});
    }
    expect(lastFrame() ?? '').toContain('row-01');
    unmount();
  });

  // ── Page navigation resets scroll offset ──────────────────────────────────
  // After scrolling within a page, navigating to the next page must reset the
  // scroll offset to 0 so the new page renders from its first row.
  it('resets scroll offset to 0 after navigating to next page', async () => {
    setTermRows(12);
    // Page 1 = rows 1..40, page 2 = rows 41..80 (distinct ids).
    const page2 = Array.from({ length: 40 }, (_, i) => {
      const idx = String(i + 41).padStart(2, '0');
      return { id: `row-${idx}`, val: `v${idx}` };
    });
    const loadPage = vi.fn().mockResolvedValue(page2);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={80}
        perPage={40}
        loadPage={loadPage}
        initialRows={makeRows(40)}
      />,
    );
    // Scroll down inside page 1 first.
    for (let i = 0; i < 19; i++) {
      capturedInputHandler!('', { downArrow: true });
    }
    expect(lastFrame() ?? '').not.toContain('row-01');

    // Navigate to page 2.
    capturedInputHandler!('', { rightArrow: true });
    await new Promise((r) => setTimeout(r, 20));

    const p2 = lastFrame() ?? '';
    // New page renders from its first row (offset reset to 0).
    expect(p2).toContain('row-41');
    // The deep tail of page 2 stays below the window (proves we are at top, not bottom).
    expect(p2).not.toContain('row-80');
    unmount();
  });

  // ── Boundary: cannot scroll past the end / before the start ───────────────
  it('clamps scroll at the bottom: over-scrolling down stays stable at the end', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    // Scroll far beyond maxOffset.
    for (let i = 0; i < 200; i++) {
      capturedInputHandler!('', { downArrow: true });
    }
    const atBottom = lastFrame() ?? '';
    // The last row is now visible and stable.
    expect(atBottom).toContain('row-40');
    // One more down must NOT advance past the end (row-40 still present, window unchanged).
    capturedInputHandler!('', { downArrow: true });
    const after = lastFrame() ?? '';
    expect(after).toContain('row-40');
    expect(after).toBe(atBottom);
    unmount();
  });

  it('clamps scroll at the top: over-scrolling up stays at the first row', () => {
    setTermRows(12);
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={40}
        perPage={40}
        loadPage={vi.fn()}
        initialRows={makeRows(40)}
      />,
    );
    const initial = lastFrame() ?? '';
    expect(initial).toContain('row-01');
    // Attempt to scroll up while already at the top.
    for (let i = 0; i < 5; i++) {
      capturedInputHandler!('', { upArrow: true });
    }
    const after = lastFrame() ?? '';
    expect(after).toContain('row-01');
    // Offset never went negative — frame is unchanged from the initial top view.
    expect(after).toBe(initial);
    unmount();
  });

  // ── Loading guard: scrolling ignored while loading ────────────────────────
  it('ignores scroll keys while loading', async () => {
    setTermRows(12);
    const loadPage = vi.fn().mockReturnValue(new Promise(() => {})); // never resolves
    const { lastFrame, unmount } = render(
      <InteractiveTable columns={cols} totalItems={40} perPage={40} loadPage={loadPage} />,
    );
    await new Promise((r) => setTimeout(r, 20));
    const loadingFrame = lastFrame() ?? '';
    expect(loadingFrame).toContain('Loading');
    // Scroll keys during loading must not throw and must not change the loading screen.
    for (let i = 0; i < 10; i++) {
      capturedInputHandler!('', { downArrow: true });
    }
    expect(lastFrame() ?? '').toBe(loadingFrame);
    unmount();
  });
});

describe('<InteractiveTable /> natural height (no padding inflation)', () => {
  // Padding the frame to terminal height triggers Ink's full-screen clearing path.
  it('does not pad the frame with trailing blank lines up to terminal height', () => {
    setTermRows(40);
    const out = frame(
      <InteractiveTable
        columns={cols}
        totalItems={3}
        perPage={5}
        loadPage={vi.fn()}
        initialRows={makeRows(3)}
      />,
    );
    const totalLines = out.split('\n').length;
    const trailingBlanks = trailingBlankLineCount(out);

    // Sanity: content is actually rendered.
    expect(out).toContain('row-01');
    expect(out).toContain('row-03');

    expect(trailingBlanks).toBeLessThan(8);
    expect(totalLines).toBeLessThan(20);
  });
});

it('keeps quit, page and navigation visible in a 60-column viewport', async () => {
  Object.defineProperty(process.stdout, 'columns', { value: 60, configurable: true });
  setTermRows(25);
  const rows = makeRows(10);
  const secondRows = Array.from({ length: 10 }, (_, index) => ({
    id: `second-page-${index + 11}`,
    val: `second-value-${index + 11}`,
  }));
  const loadPage = vi.fn(async (page: number) => (page === 2 ? secondRows : rows));
  const view = render(
    <InteractiveTable
      columns={cols}
      totalItems={30}
      perPage={10}
      initialRows={rows}
      loadPage={loadPage}
      title="Consumption Breakdown"
      subtitle="Model · 2026-10-01 → 2026-10-31 · Daily"
    />,
  );
  const assertCompleteFrame = (page: string) => {
    const text = stripAnsi(view.lastFrame() ?? '');
    const normalized = text.replace(/\s+/g, ' ');
    for (const value of [
      'Consumption Breakdown',
      'Model',
      '2026-10-01',
      '2026-10-31',
      'Daily',
      'next',
      'q/↵ quit',
      page,
    ])
      expect(normalized).toContain(value);
    for (const line of text.split('\n')) expect(visibleWidth(line)).toBeLessThanOrEqual(60);
    return text;
  };
  try {
    await vi.waitFor(() => expect(view.lastFrame() ?? '').toContain('Page 1/3'));
    expect(assertCompleteFrame('Page 1/3')).toContain('row-01');
    capturedInputHandler!('n', {});
    await vi.waitFor(() => expect(view.lastFrame() ?? '').toContain('Page 2/3'));
    const second = assertCompleteFrame('Page 2/3');
    expect(second).toContain('prev');
    expect(second).toContain('second-page-11');
    expect(second).toContain('second-page-20');
    expect(second).not.toContain('row-01');
    expect(loadPage).toHaveBeenCalledTimes(1);
    expect(loadPage).toHaveBeenCalledWith(2);
  } finally {
    view.unmount();
  }
});

describe('<InteractiveTable /> long query context', () => {
  it('scrolls context and complete page fields within a short terminal while retaining navigation', () => {
    setTermRows(10);
    Object.defineProperty(process.stdout, 'columns', { value: 60, configurable: true });
    const contextLines = Array.from(
      { length: 30 },
      (_, index) => `ctx-${String(index + 1).padStart(2, '0')}`,
    );
    const fullId = 'mock-full-bill-identifier-12345678901234567890';
    const { lastFrame, unmount } = render(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={1}
        loadPage={vi.fn()}
        initialRows={[{ id: fullId, val: '0.30 USD' }]}
        contextLines={contextLines}
        renderPageLines={(rows) => [
          `Bill Item: ${rows[0]!.id}`,
          `Pretax: ${rows[0]!.val}`,
          'Tax: unknown',
        ]}
      />,
    );
    try {
      const initial = lastFrame() ?? '';
      expect(initial).toContain('ctx-01');
      expect(initial).not.toContain('ctx-30');
      expect(initial).toContain('Page 1/1');
      expect(initial).toContain('quit');
      expect(initial.split('\n').length).toBeLessThanOrEqual(10);

      const visibleFrames = [initial];
      for (let index = 0; index < 100; index++) {
        capturedInputHandler!('j', {});
        const current = lastFrame() ?? '';
        expect(current.split('\n').length).toBeLessThanOrEqual(10);
        visibleFrames.push(current);
      }
      const observed = visibleFrames.join('\n');
      const observedLines = observed.split('\n').map((line) => line.trim());
      for (const contextLine of contextLines) expect(observedLines).toContain(contextLine);
      expect(observed).toContain('ctx-30');
      expect(observed).toContain(fullId);
      expect(observed).toContain('Pretax: 0.30 USD');
      expect(observed).toContain('Tax: unknown');
      const bottom = lastFrame() ?? '';
      expect(bottom).toContain('Pretax: 0.30 USD');
      expect(bottom).toContain('Tax: unknown');
      expect(bottom).not.toContain('ctx-01');
      expect(bottom).toContain('Page 1/1');
      expect(bottom).toContain('quit');
      expect(bottom.split('\n').length).toBeLessThanOrEqual(10);

      for (let index = 0; index < 100; index++) capturedInputHandler!('k', {});
      const top = lastFrame() ?? '';
      expect(top).toContain('ctx-01');
      expect(top).not.toContain('ctx-30');
      expect(top).toContain('Page 1/1');
      expect(top.split('\n').length).toBeLessThanOrEqual(10);
      expect(exitMock).not.toHaveBeenCalled();
    } finally {
      unmount();
    }
  });
});

describe('Commercial summary and notes in a short viewport', () => {
  it.each(['resolve', 'reject'] as const)(
    'ignores keys and a late %s after the committed page falls back',
    async (outcome) => {
      setTermRows(40);
      let resolvePage: ((rows: Record<string, string>[]) => void) | undefined;
      let rejectPage: ((error: Error) => void) | undefined;
      const pending = new Promise<Record<string, string>[]>((resolve, reject) => {
        resolvePage = resolve;
        rejectPage = reject;
      });
      const loadPage = vi.fn().mockReturnValue(pending);
      const onStaticFallback = vi.fn();
      const onLoadError = vi.fn();
      const onExit = vi.fn();
      const props = {
        columns: cols,
        totalItems: 2,
        perPage: 1,
        initialRows: [{ id: 'committed-record', val: '1' }],
        loadPage,
        footerTotals: () => Array.from({ length: 10 }, (_, index) => `total-${index}`),
        onStaticFallback,
        onLoadError,
        onExit,
      };
      const view = render(<InteractiveTable {...props} />);
      try {
        capturedInputHandler?.('n', {});
        await vi.waitFor(() => expect(loadPage).toHaveBeenCalledExactlyOnceWith(2));
        setTermRows(5);
        process.stdout.emit('resize');
        view.rerender(<InteractiveTable {...props} />);
        await vi.waitFor(() => expect(onStaticFallback).toHaveBeenCalledExactlyOnceWith(1));
        capturedInputHandler?.('q', {});
        if (outcome === 'resolve') resolvePage?.([{ id: 'late-record', val: '2' }]);
        else rejectPage?.(new Error('Late failure.'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        setTermRows(40);
        process.stdout.emit('resize');
        view.rerender(<InteractiveTable {...props} />);
        await vi.waitFor(() => expect(view.lastFrame()).toContain('Page 1/2'));
        expect(view.lastFrame()).toContain('committed-record');
        expect(view.lastFrame()).not.toContain('late-record');
        expect(view.lastFrame()).not.toContain('Late failure.');
        expect(onLoadError).not.toHaveBeenCalled();
        expect(onExit).not.toHaveBeenCalled();
        expect(exitMock).toHaveBeenCalledTimes(1);
        expect(onStaticFallback).toHaveBeenCalledTimes(1);
      } finally {
        view.unmount();
      }
    },
  );

  it.each([
    [12, 9, 1, true],
    [12, 10, 1, false],
    [5, 3, 1, false],
  ] as const)(
    'checks fixed footer capacity for %s rows and %s footer rows',
    (rows, footer, decoration, fits) => {
      expect(fixedTableFooterFits(rows, footer, decoration)).toBe(fits);
    },
  );
  it('falls back using the last committed page when a pending load meets a short resize', async () => {
    setTermRows(40);
    const onStaticFallback = vi.fn();
    const loadPage = vi.fn().mockReturnValue(new Promise(() => {}));
    const totals = () => Array.from({ length: 10 }, (_, index) => `total-${index}`);
    const props = {
      columns: cols,
      totalItems: 2,
      perPage: 1,
      initialRows: makeRows(1),
      loadPage,
      footerTotals: totals,
      onStaticFallback,
    };
    const view = render(<InteractiveTable {...props} />);
    try {
      capturedInputHandler?.('n', {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      setTermRows(5);
      process.stdout.emit('resize');
      view.rerender(<InteractiveTable {...props} />);
      await vi.waitFor(() => expect(onStaticFallback).toHaveBeenCalledExactlyOnceWith(1));
      expect(exitMock).toHaveBeenCalledTimes(1);
      expect(view.lastFrame()).not.toContain('total-9');
    } finally {
      view.unmount();
    }
  });
  it('pins totals and navigation while overflowing notes scroll with the records', async () => {
    setTermRows(12);
    Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true });
    const inst = render(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={1}
        initialRows={[{ id: 'record', val: '1' }]}
        loadPage={vi.fn()}
        contentPadding={0}
        renderPageLines={() => ['record-body']}
        paginationSummary={() => 'summary-fixed'}
        footerTotals={() => ['TOTAL: 9007199254740993.123456789012 USD']}
        footerNotes={() => ['Notes:', ...Array.from({ length: 12 }, (_, index) => `note-${index}`)]}
      />,
    );
    try {
      expect(inst.lastFrame()).toContain('record-body');
      expect(inst.lastFrame()).toContain('summary-fixed');
      expect(inst.lastFrame()).toContain('TOTAL: 9007199254740993.123456789012 USD');
      for (let i = 0; i < 30; i++) capturedInputHandler?.('j', {});
      await vi.waitFor(() => expect(inst.lastFrame()).toContain('note-11'));
      expect(inst.lastFrame()).toContain('summary-fixed');
      expect(inst.lastFrame()).toContain('q/↵ quit');
      expect(inst.lastFrame()).toContain('TOTAL: 9007199254740993.123456789012 USD');
      expect((inst.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(12);
      for (let i = 0; i < 30; i++) capturedInputHandler?.('k', {});
      await vi.waitFor(() => expect(inst.lastFrame()).toContain('record-body'));
    } finally {
      inst.unmount();
    }
  });
  it('keeps navigation visible while the full summary and all notes can be scrolled', async () => {
    setTermRows(12);
    Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true });
    const inst = render(
      <InteractiveTable
        columns={cols}
        totalItems={1}
        perPage={1}
        initialRows={[{ id: 'record', val: '1' }]}
        loadPage={vi.fn()}
        contentPadding={0}
        renderPageLines={() => ['record-body']}
        paginationSummary={() => 'complete summary'}
        formatSummary={() => ['summary-part-1', 'summary-part-2']}
        footerNotes={() => [
          'Notes:',
          'note-first',
          'note-2',
          'note-3',
          'note-4',
          'note-5',
          'note-6',
          'note-last',
        ]}
      />,
    );
    try {
      await vi.waitFor(() => expect(inst.lastFrame()).toContain('record-body'));
      expect(inst.lastFrame()).toContain('q/↵ quit');
      for (let i = 0; i < 30; i++) capturedInputHandler?.('j', {});
      await vi.waitFor(() => expect(inst.lastFrame()).toContain('note-last'));
      expect(inst.lastFrame()).toContain('q/↵ quit');
      expect((inst.lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(12);
      for (let i = 0; i < 30; i++) capturedInputHandler?.('k', {});
      await vi.waitFor(() => expect(inst.lastFrame()).toContain('record-body'));
    } finally {
      inst.unmount();
    }
  });
});
