import chalk from 'chalk';
import React from 'react';
import type { Key } from 'ink';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from 'ink-testing-library';
import { HttpResponseError, RequestTimeoutError } from '../../src/api/base-client.js';
import { GatewayBusinessError, GatewayEnvelopeError } from '../../src/api/request-adapter.js';
import { stripAnsi, visibleWidth } from '../../src/ui/textWrap.js';
import { formatUsageTime, usageTimeNote } from '../../src/view-models/usage-consumption.js';
import {
  UsageInteractiveTable,
  renderUsageTable,
  isCompleteUsagePage,
  usageOutputLines,
  usageTextLines,
  type UsageTableOptions,
  type UsageTablePage,
} from '../../src/ui/UsageTable.js';
const state = vi.hoisted(() => ({
  columns: 120,
  rows: 32,
  input: undefined as ((input: string, key: Key) => void) | undefined,
  exit: vi.fn(),
}));
vi.mock('ink', async (original) => ({
  ...(await original<typeof import('ink')>()),
  useInput: (handler: (input: string, key: Key) => void) => {
    state.input = handler;
  },
  useApp: () => ({ exit: state.exit }),
}));
const press = (input: string, key: Partial<Key> = {}) => state.input?.(input, key as Key);
const spies = vi.hoisted(() => ({ static: vi.fn(), interactive: vi.fn() }));
vi.mock('../../src/ui/useTerminalSize.js', async (original) => ({
  ...(await original<typeof import('../../src/ui/useTerminalSize.js')>()),
  useTerminalSize: () => state,
}));
vi.mock('../../src/ui/render.js', () => ({
  renderWithInk: spies.static,
  renderInteractive: spies.interactive,
}));
const terminalKeys = ['columns', 'rows', 'isTTY'] as const;
const original = terminalKeys.map(
  (key) => [key, Object.getOwnPropertyDescriptor(process.stdout, key)] as const,
);
const originalInput = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 70));
function options(count = 30): UsageTableOptions {
  const row = (number: number) => ({
    model: `model-${String(number).padStart(2, '0')}`,
    usage: 'Tokens: 9007199254740993 tokens',
  });
  const page = (number: number): UsageTablePage => ({
    rows: Array.from({ length: Math.max(0, Math.min(10, count - (number - 1) * 10)) }, (_, index) =>
      row((number - 1) * 10 + index + 1),
    ),
    metadata: ['Scope: gateway / cn-beijing'],
    totals: ['Total', 'All matches: 18014398509481986 tokens'],
    notes: ['Times: Asia/Shanghai (UTC+8).'],
    totalItems: count,
    hasMore: number * 10 < count,
  });
  return {
    title: 'Consumption',
    columns: [
      { key: 'model', header: 'Model' },
      { key: 'usage', header: 'Usage' },
    ],
    totalItems: count,
    perPage: 10,
    initial: page(1),
    collectionComplete: true,
    loadPage: vi.fn(async (number) => page(number)),
  };
}
function mount(props: UsageTableOptions, fallback = vi.fn()) {
  const element = () => <UsageInteractiveTable {...props} onStaticFallback={fallback} />;
  const view = render(element());
  Object.defineProperties(view.stdin, {
    ref: { value: () => view.stdin },
    unref: { value: () => view.stdin },
  });
  return {
    view,
    fallback,
    resize: async (columns: number, rows: number) => {
      state.columns = columns;
      state.rows = rows;
      view.rerender(element());
      await tick();
    },
    text: () => stripAnsi(view.lastFrame() ?? ''),
  };
}
beforeEach(() => {
  state.exit.mockReset();
  state.columns = 120;
  state.rows = 32;
  spies.static.mockReset().mockResolvedValue(undefined);
  spies.interactive.mockReset().mockResolvedValue(undefined);
  Object.defineProperties(process.stdout, {
    columns: { value: 120, configurable: true },
    rows: { value: 32, configurable: true },
    isTTY: { value: true, configurable: true },
  });
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
});
afterEach(() => {
  cleanup();
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(process.stdout, key, descriptor);
    else Reflect.deleteProperty(process.stdout, key);
  }
  if (originalInput) Object.defineProperty(process.stdin, 'isTTY', originalInput);
  else Reflect.deleteProperty(process.stdin, 'isTTY');
});
describe('Usage terminal presentation', () => {
  it('prints a complete single page statically without waiting or loading another page', async () => {
    const spec = options(3);
    await renderUsageTable(spec, 'table');
    expect(spies.static).toHaveBeenCalledOnce();
    expect(spies.interactive).not.toHaveBeenCalled();
    expect(spec.loadPage).not.toHaveBeenCalled();
    const view = render(spies.static.mock.calls[0][0]);
    const out = stripAnsi(view.lastFrame() ?? '');
    for (const value of [
      'model-01',
      'model-03',
      'Page 1/1',
      'Showing 3 of 3',
      '18014398509481986',
      'Times: Asia/Shanghai',
    ])
      expect(out).toContain(value);
    expect(out).not.toContain('q/↵ quit');
  });
  it.each(['more', 'page', 'count', 'incomplete', 'unknown'])(
    'keeps ambiguous %s collections interactive',
    (kind) => {
      const spec = options(3);
      if (kind === 'more') spec.initial.hasMore = true;
      if (kind === 'page') spec.initialPage = 2;
      if (kind === 'count') spec.initial.totalItems = 4;
      if (kind === 'incomplete') spec.collectionComplete = false;
      if (kind === 'unknown') spec.initial.totalItems = NaN;
      expect(isCompleteUsagePage(spec)).toBe(false);
    },
  );
  it('keeps wide text tabular, narrow text numbered and every collected row intact without ANSI', () => {
    const spec = options(21);
    spec.textPage = {
      ...spec.initial,
      rows: Array.from({ length: 21 }, (_, index) => ({
        model: `record-${index}`,
        usage: 'Tokens: 9007199254740993 tokens',
      })),
      hasMore: false,
    };
    const wide = usageTextLines(spec, 180).join('\n');
    expect(wide).toContain('│');
    expect(wide).toContain('record-20');
    expect(wide).toContain('Showing 21 of 21');
    expect(wide).toContain('Page 1/1');
    expect(wide).not.toContain('\x1b');
    const narrow = usageTextLines(spec, 20);
    const joined = narrow.join('').replace(/\s/g, '');
    expect(joined).toContain('Item21');
    expect(joined).toContain('Model:record-20');
    expect(joined).toContain('9007199254740993');
    expect(narrow.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });
  it('retains total styles and status colors through narrow field wrapping', () => {
    const previous = chalk.level;
    try {
      chalk.level = 3;
      const spec = options(1);
      spec.columns = [{ key: 'status', header: 'Status' }];
      spec.initial.rows = [{ status: chalk.red('FAILED_STATUS_WITH_COMPLETE_REASON') }];
      spec.initial.totals = [chalk.bold('Whole table total')];
      spec.initial.totalsTable = {
        columns: [
          { key: 'metric', header: 'Metric' },
          { key: 'unit', header: 'Unit' },
          { key: 'consumed', header: 'Consumed' },
        ],
        rows: [{ metric: 'tokens', unit: 'token', consumed: '9007199254740993' }],
      };
      spec.initial.notes = [
        'First supplementary guidance wraps onto more than one line.',
        'Second supplementary guidance.',
      ];
      const lines = usageOutputLines(spec, spec.initial, 1, 20, true);
      expect(
        lines.some(
          (line) =>
            line.includes(String.fromCharCode(27) + '[1m') &&
            stripAnsi(line).includes('Whole table total'),
        ),
      ).toBe(true);
      expect(lines).toContain(chalk.bold('Notes:'));
      const plain = lines.map(stripAnsi).join('\n');
      expect(plain).toContain('Consumed:');
      expect(plain).toContain('9007199254740993');
      const notes = plain.slice(plain.indexOf('Notes:')).split('\n');
      expect(notes[1]).toMatch(/^- /);
      expect(notes.some((line) => /^ {2}\S/.test(line))).toBe(true);
      const status = lines.filter(
        (line) =>
          stripAnsi(line).includes('FAILED_STATUS') || stripAnsi(line).includes('COMPLETE_REASON'),
      );
      expect(status.length).toBeGreaterThan(0);
      expect(status.every((line) => line.includes(String.fromCharCode(27) + '[31m'))).toBe(true);
      expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    } finally {
      chalk.level = previous;
    }
  });
  it('puts pagination before whole-table statistics and deduplicated bullet Notes', () => {
    const spec = options(2);
    spec.initial.notes = [
      'Times: Asia/Shanghai (UTC+8).',
      'Context is partial.',
      'Times: Asia/Shanghai (UTC+8).',
    ];
    const text = usageOutputLines(spec, spec.initial, 1, 180).join('\n');
    expect(text.indexOf('Page 1/1')).toBeLessThan(text.indexOf('All matches:'));
    expect(text.indexOf('All matches:')).toBeLessThan(text.indexOf('Notes:'));
    expect(text.match(/Times:/g)).toHaveLength(1);
    expect(text).toContain('Notes:\n- Times: Asia/Shanghai (UTC+8).\n- Context is partial.');
    expect(text).not.toMatch(/^Note:|^\d+\. /m);
  });
  it('keeps table headers, totals and notes visible by default while scrolling and resizing', async () => {
    const spec = options();
    spec.initial.wideTable = {
      columns: [
        { key: 'model', header: 'Model', wrap: false },
        { key: 'usage', header: 'Tokens', wrap: false },
        { key: 'duration', header: 'Duration' },
      ],
      rows: spec.initial.rows.map((row) => ({ ...row, duration: 'Duration: 1 second' })),
    };
    spec.initial.totalsTable = {
      columns: [
        { key: 'metric', header: 'Metric' },
        { key: 'unit', header: 'Unit' },
        { key: 'consumed', header: 'Consumed' },
      ],
      rows: [{ metric: 'tokens', unit: 'token', consumed: '9007199254740993' }],
    };
    const ui = mount(spec);
    await tick();
    expect(ui.text()).toMatch(/^ *Scope:.*\n *Model +│ +Tokens +│ +Duration/m);
    await ui.resize(60, 18);
    for (let index = 0; index < 12; index++) {
      press('j');
      await tick();
    }
    expect(ui.text()).toContain('All matches: 18014398509481986 tokens');
    expect(ui.text()).toContain('Metric');
    expect(ui.text()).toContain('Unit');
    expect(ui.text()).toContain('Consumed');
    expect(ui.text()).toContain('9007199254740993');
    expect(ui.text()).toContain('Times: Asia/Shanghai');
    expect(ui.text()).toContain('q/↵ quit');
    expect(ui.text()).not.toContain('model-01');
    expect(ui.text()).not.toContain('Scope:');
    expect(ui.text()).toMatch(/^ *Consumption[^\n]*\n *Model +│ +Usage\n[^\n]*\n *model-/m);
    expect(ui.text().match(/^ *Model +│ +Usage/gm)).toHaveLength(1);
    expect(ui.text()).toContain('model-10');
    await ui.resize(180, 32);
    expect(ui.text()).toMatch(/^ *Scope:.*\n *Model +│ +Tokens +│ +Duration/m);
    expect(ui.text()).toContain('18014398509481986');
    expect(spec.loadPage).not.toHaveBeenCalled();
  });
  it('keeps compact pagination usable when narrow totals need their own scroll space', async () => {
    const spec = { ...options(11), compact: true };
    spec.initial.rows = spec.initial.rows.slice(0, 1);
    spec.initial.totalsTable = {
      columns: [
        { key: 'metric', header: 'Metric' },
        { key: 'unit', header: 'Unit' },
        { key: 'consumed', header: 'Consumed' },
      ],
      rows: Array.from({ length: 3 }, () => ({
        metric: 'Media count',
        unit: 'items',
        consumed: '9007199254740993',
      })),
    };
    const ui = mount(spec);
    await tick();
    expect(ui.text()).toMatch(/^Consumption/);
    await ui.resize(32, 16);
    expect(ui.fallback).not.toHaveBeenCalled();
    expect(ui.text()).toContain('next →');
    const tableHeader = /^Model +│ +Usage/m;
    expect(ui.text()).toMatch(tableHeader);
    for (let index = 0; index < 20; index++) {
      press('j');
      await tick();
      if (ui.text().includes('Unit: items') && !tableHeader.test(ui.text())) break;
    }
    expect(ui.text()).toContain('Metric: Media count');
    expect(ui.text()).toContain('Unit: items');
    expect(ui.text()).toContain('q/↵ quit');
    expect(ui.text()).not.toMatch(tableHeader);
    expect(spec.loadPage).not.toHaveBeenCalled();
  });
  it('commits new rows with their page summary and reuses cached pages', async () => {
    const spec = options();
    let resolve!: (page: UsageTablePage) => void;
    spec.loadPage = vi.fn(
      () =>
        new Promise<UsageTablePage>((done) => {
          resolve = done;
        }),
    );
    const ui = mount(spec);
    await tick();
    press('n');
    await tick();
    expect(ui.text()).toContain('Page 1/3');
    expect(ui.text()).toContain('model-01');
    expect(ui.text()).toContain('Loading page 2');
    resolve({ ...spec.initial, rows: [{ model: 'second-page', usage: 'Tokens: 2' }] });
    await tick();
    await tick();
    expect(ui.text()).toContain('Page 2/3');
    expect(ui.text()).toContain('second-page');
    expect(ui.text()).not.toContain('model-01');
    press('p');
    await tick();
    await tick();
    expect(ui.text()).toContain('Page 1/3');
    press('n');
    await tick();
    await tick();
    expect(ui.text()).toContain('second-page');
    expect(spec.loadPage).toHaveBeenCalledOnce();
  });

  it('keeps the first page retryable after a failed retry and ignores repeated input', async () => {
    const spec = options(1);
    spec.initial.retryable = true;
    let fail!: (error: Error) => void;
    const pending = new Promise<UsageTablePage>((_, reject) => {
      fail = reject;
    });
    const loadPage = vi
      .fn<typeof spec.loadPage>()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({
        ...spec.initial,
        retryable: false,
        rows: [{ model: 'recovered', usage: 'Tokens: 2' }],
      });
    const ui = mount({ ...spec, loadPage });
    expect(ui.text()).toContain('r retry');
    press('r');
    press('r');
    await vi.waitFor(() => expect(ui.text()).toContain('Loading page 1'));
    expect(loadPage).toHaveBeenCalledOnce();
    fail(new Error('retry failed'));
    await vi.waitFor(() => expect(ui.text()).toContain('retry failed'));
    expect(ui.text()).toContain('model-01');
    expect(ui.text()).toContain('r retry');

    press('rr');
    await vi.waitFor(() => expect(ui.text()).toContain('recovered'));
    expect(ui.text()).not.toMatch(/model-01|retry failed|r retry/);
    press('r');
    await tick();
    expect(loadPage.mock.calls.map(([page]) => page)).toEqual([1, 1]);
  });

  it('retries a cached incomplete page in place and caches the replacement', async () => {
    const spec = options(11);
    const second = await spec.loadPage(2);
    const loadPage = vi
      .fn<typeof spec.loadPage>()
      .mockResolvedValueOnce({ ...second, retryable: true })
      .mockResolvedValueOnce({ ...second, rows: [{ model: 'recovered', usage: 'Tokens: 2' }] });
    const ui = mount({ ...spec, loadPage });
    press('n');
    await vi.waitFor(() => expect(ui.text()).toContain('model-11'));
    press('p');
    await vi.waitFor(() => expect(ui.text()).toContain('model-01'));
    expect(ui.text()).not.toContain('r retry');
    press('n');
    await vi.waitFor(() => expect(ui.text()).toContain('model-11'));
    expect(ui.text()).toContain('r retry');
    expect(loadPage).toHaveBeenCalledOnce();

    press('r');
    await vi.waitFor(() => expect(ui.text()).toContain('recovered'));
    press('p');
    await vi.waitFor(() => expect(ui.text()).toContain('model-01'));
    press('n');
    await vi.waitFor(() => expect(ui.text()).toContain('recovered'));
    expect(ui.text()).toContain('Page 2/2');
    expect(ui.text()).not.toMatch(/model-11|r retry/);
    expect(loadPage.mock.calls.map(([page]) => page)).toEqual([2, 2]);
  });

  it('refreshes shared totals on cached pages without reloading their rows', async () => {
    const spec = options();
    spec.initial.totals = ['Total unavailable.'];
    spec.initial.notes = ['The total could not be read.'];
    let recovered = false;
    spec.loadPage = vi.fn(async () => {
      recovered = true;
      return {
        ...spec.initial,
        rows: [{ model: 'second-page-model', usage: 'Tokens: 12' }],
        totals: ['Latest total: 777 tokens'],
        notes: ['Times: Asia/Shanghai (UTC+8).'],
      };
    });
    spec.refreshPage = vi.fn((data, _page) =>
      recovered
        ? {
            ...data,
            totals: ['Latest total: 777 tokens'],
            notes: ['Times: Asia/Shanghai (UTC+8).'],
          }
        : data,
    );
    const ui = mount(spec);
    await tick();
    expect(ui.text()).toContain('Total unavailable.');
    press('n');
    await tick();
    await tick();
    expect(ui.text()).toContain('Page 2/3');
    expect(ui.text()).toContain('second-page-model');
    expect(ui.text()).toContain('Latest total: 777 tokens');
    press('p');
    await tick();
    await tick();
    expect(ui.text()).toContain('Page 1/3');
    expect(ui.text()).toContain('model-01');
    expect(ui.text()).not.toContain('second-page-model');
    expect(ui.text()).toContain('Latest total: 777 tokens');
    expect(ui.text()).not.toContain('Total unavailable.');
    expect(ui.text()).not.toContain('The total could not be read.');
    expect(spec.refreshPage).toHaveBeenCalledWith(
      expect.objectContaining({ rows: spec.initial.rows }),
      1,
    );
    await ui.resize(40, 8);
    expect(ui.fallback).toHaveBeenCalledWith(
      expect.objectContaining({
        rows: spec.initial.rows,
        totals: ['Latest total: 777 tokens'],
        notes: ['Times: Asia/Shanghai (UTC+8).'],
      }),
      1,
    );
    expect(spec.loadPage).toHaveBeenCalledOnce();
  });

  it.each([
    new GatewayBusinessError('PermissionDenied', 'mock-business-detail'),
    new GatewayEnvelopeError('500', 'mock-envelope-detail'),
    new HttpResponseError(503, 'HTTP 503: Unavailable\n  URL: mock-path\n  Response: mock-body'),
    new Error('Network request failed: mock-cause\n  URL: mock-path'),
    new RequestTimeoutError(30000, 'mock-path'),
  ])('hides $name diagnostics without losing the current page', async (failure) => {
    const spec = options();
    spec.loadPage = vi.fn().mockRejectedValue(failure);
    const ui = mount(spec);
    await tick();
    press('n');
    await tick();
    await tick();
    expect(ui.text()).toContain('Error: Could not load page 2. Please try again later.');
    expect(ui.text()).not.toMatch(/URL:|Response:|mock-(path|body|cause|business|envelope)/);
    expect(ui.text()).toContain('Page 1/3');
  });

  it('keeps the committed page on failure and can retry the failed page', async () => {
    const spec = options();
    spec.loadPage = vi
      .fn()
      .mockRejectedValueOnce(new Error('page unavailable'))
      .mockResolvedValueOnce({
        ...spec.initial,
        rows: [{ model: 'retry-success', usage: 'Tokens: 3' }],
      });
    const ui = mount(spec);
    await tick();
    press('n');
    await tick();
    await tick();
    expect(ui.text()).toContain('Page 1/3');
    expect(ui.text()).toContain('page unavailable');
    expect(ui.text()).toContain('18014398509481986');
    press('n');
    await tick();
    await tick();
    expect(ui.text()).toContain('Page 2/3');
    expect(ui.text()).toContain('retry-success');
  });
  it.each([
    ['resize', 'n', ''],
    ['quit', 'n', 'q'],
    ['retry + quit', 'r', 'rq'],
    ['retry + Ctrl+C', 'r', 'r\x03'],
  ])('invalidates the pending page on %s', async (action, start, input) => {
    const spec = options();
    spec.initial.retryable = start === 'r';
    spec.onInterrupt = vi.fn();
    let pending: AbortSignal | undefined;
    spec.loadPage = vi.fn<typeof spec.loadPage>(async (_, signal) => {
      pending = signal;
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      return spec.initial;
    });
    const ui = mount(spec);
    await tick();
    press(start);
    await tick();
    expect(pending?.aborted).toBe(false);
    if (action === 'resize') await ui.resize(120, 7);
    else press(input);
    expect(pending?.aborted).toBe(true);
    expect(spec.loadPage).toHaveBeenCalledOnce();
    expect(state.exit).toHaveBeenCalledOnce();
    expect(spec.onInterrupt).toHaveBeenCalledTimes(input === 'r\x03' ? 1 : 0);
  });

  it('falls back with the committed second page when the terminal becomes too short', async () => {
    const spec = options();
    spec.loadPage = vi.fn(async () => ({
      ...spec.initial,
      rows: [{ model: 'committed-second', usage: 'Tokens: 7' }],
    }));
    const ui = mount(spec);
    await tick();
    press('n');
    await tick();
    await tick();
    await ui.resize(40, 8);
    expect(ui.fallback).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [{ model: 'committed-second', usage: 'Tokens: 7' }] }),
      2,
    );
    expect(spec.loadPage).toHaveBeenCalledOnce();
  });
  it('bridges Ctrl+C to the command interrupt callback', async () => {
    const spec = options();
    spec.onInterrupt = vi.fn();
    const ui = mount(spec);
    await tick();
    press('c', { ctrl: true });
    await tick();
    expect(spec.onInterrupt).toHaveBeenCalledOnce();
  });
});
describe('Usage human timestamps', () => {
  it('converts known offsets and preserves meaningful fractional seconds', () => {
    expect(formatUsageTime('2026-11-23T03:49:28.123Z', 'Asia/Shanghai')).toBe(
      '2026-11-23 11:49:28.123',
    );
    expect(formatUsageTime('2026-11-23T11:49:28+08:00', 'UTC')).toBe('2026-11-23 03:49:28');
    expect(formatUsageTime('unknown', 'Asia/Shanghai')).toBe('unknown');
    expect(formatUsageTime(123, 'Asia/Shanghai')).toBe('123');
    expect(formatUsageTime(null, 'Asia/Shanghai')).toBe('N/A');
  });
  it('states the effective timezone once and includes an offset transition', () => {
    expect(
      usageTimeNote({
        from: '2026-11-23T00:00:00Z',
        to: '2026-11-24T00:00:00Z',
        timezone: 'UTC',
      }),
    ).toBe('Times: UTC.');
    expect(
      usageTimeNote({
        from: '2026-11-23T00:00:00+08:00',
        to: '2026-11-24T00:00:00+08:00',
        timezone: 'Asia/Shanghai',
      }),
    ).toBe('Times: Asia/Shanghai (UTC+8).');
    expect(
      usageTimeNote({
        from: '2026-03-08T06:00:00Z',
        to: '2026-03-08T08:00:00Z',
        timezone: 'America/New_York',
      }),
    ).toBe('Times: America/New_York (UTC-5/UTC-4).');
  });
});
