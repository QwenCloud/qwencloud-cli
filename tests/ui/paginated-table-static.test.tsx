import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import type { InteractiveTableProps } from '../../src/ui/InteractiveTable.js';
import { renderPaginatedTable } from '../../src/ui/paginated-table.js';

const sinks = vi.hoisted(() => ({
  interactive: vi.fn<(element: React.ReactNode) => Promise<void>>().mockResolvedValue(),
  static: vi.fn<(element: React.ReactNode) => Promise<void>>().mockResolvedValue(),
}));
const interactive = sinks.interactive;
vi.mock('../../src/ui/render.js', () => ({
  renderInteractive: sinks.interactive,
  renderWithInk: sinks.static,
}));

const stdinTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const stdoutTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
const stdoutRows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
const stdoutColumns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
beforeEach(() => {
  interactive.mockReset().mockResolvedValue();
  sinks.static.mockClear();
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 40 });
  Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 160 });
});
afterEach(() => {
  if (stdinTty) Object.defineProperty(process.stdin, 'isTTY', stdinTty);
  else Reflect.deleteProperty(process.stdin, 'isTTY');
  if (stdoutTty) Object.defineProperty(process.stdout, 'isTTY', stdoutTty);
  else Reflect.deleteProperty(process.stdout, 'isTTY');
  if (stdoutRows) Object.defineProperty(process.stdout, 'rows', stdoutRows);
  else Reflect.deleteProperty(process.stdout, 'rows');
  if (stdoutColumns) Object.defineProperty(process.stdout, 'columns', stdoutColumns);
  else Reflect.deleteProperty(process.stdout, 'columns');
});

describe('Verified full-page terminal output', () => {
  it('requests immediate exit on a page failure and propagates the original error', async () => {
    const failure = new Error('Mock page unavailable');
    const loadPage = vi.fn().mockRejectedValue(failure);
    interactive.mockImplementation(async (element) => {
      const { props } = element as React.ReactElement<InteractiveTableProps>;
      expect(props.exitOnLoadError).toBe(true);
      try {
        await props.loadPage(2);
      } catch (error) {
        props.onLoadError?.(error);
      }
    });
    await expect(
      renderPaginatedTable({
        title: 'Mock list',
        headers: ['ID'],
        total: 2,
        pageSize: 1,
        page: 1,
        initial: { rows: [['record-one']] },
        loadPage,
      }),
    ).rejects.toBe(failure);
    expect(loadPage).toHaveBeenCalledExactlyOnceWith(2);
    expect(sinks.static).not.toHaveBeenCalled();
  });

  it('stays static from the start when fixed statistics cannot fit in the short terminal', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 5 });
    expect(
      await renderPaginatedTable({
        title: 'Mock list',
        headers: ['ID'],
        total: 2,
        pageSize: 1,
        page: 1,
        initial: { rows: [['record-one']], totals: ['total-one', 'total-two', 'total-three'] },
        loadPage: vi.fn(),
      }),
    ).toBe(true);
    expect(interactive).not.toHaveBeenCalled();
    expect(sinks.static).toHaveBeenCalledTimes(1);
    const view = render(sinks.static.mock.calls[0]![0] as React.ReactElement);
    try {
      const out = stripAnsi(view.lastFrame() ?? '');
      expect(out).toContain('record-one');
      expect(out).toContain('total-one');
      expect(out).toContain('total-two');
      expect(out).toContain('total-three');
      expect(out.indexOf('Page 1/2')).toBeLessThan(out.indexOf('total-one'));
      expect(out.indexOf('total-three')).toBeLessThan(out.indexOf('The terminal is too short'));
      expect(out).toContain('Increase the terminal height and rerun the command.');
    } finally {
      view.unmount();
    }
  });

  it('reserves pinned notes and a loading line before starting pagination', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 9 });
    const loadPage = vi.fn();
    expect(
      await renderPaginatedTable({
        title: 'Mock list',
        headers: ['ID'],
        total: 2,
        pageSize: 1,
        page: 1,
        minWidths: [10],
        summaryFooter: true,
        initial: { rows: [['record-one']], totals: ['TOTAL: 1 USD'], notes: ['Pinned note.'] },
        loadPage,
      }),
    ).toBe(true);
    expect(interactive).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
    expect(sinks.static).toHaveBeenCalledTimes(1);
  });

  it('keeps normal-height pagination without a height fallback note', async () => {
    const loadPage = vi.fn();
    await renderPaginatedTable({
      title: 'Mock list',
      headers: ['ID'],
      total: 2,
      pageSize: 1,
      page: 1,
      minWidths: [10],
      summaryFooter: true,
      initial: { rows: [['record-one']], totals: ['TOTAL: 1 USD'], notes: ['Pinned note.'] },
      loadPage,
    });
    expect(interactive).toHaveBeenCalledTimes(1);
    expect(sinks.static).not.toHaveBeenCalled();
    const { props } = interactive.mock.calls[0]![0] as React.ReactElement<InteractiveTableProps>;
    expect(props.footerNotes?.(1, 160).join('\n')).toContain('Pinned note.');
    expect(props.footerNotes?.(1, 160).join('\n')).not.toContain('The terminal is too short');
  });

  it('reprints the committed second page and all totals after an interactive fallback', async () => {
    interactive.mockImplementation(async (element) => {
      const { props } = element as React.ReactElement<InteractiveTableProps>;
      await props.loadPage(2);
      props.onStaticFallback?.(2);
    });
    const loadPage = vi.fn().mockResolvedValue({
      rows: [['record-two']],
      totals: ['TOTAL: -9007199254740993.123456789012 USD'],
      notes: ['Complete note.'],
    });
    await renderPaginatedTable({
      title: 'Mock list',
      headers: ['ID'],
      total: 2,
      pageSize: 1,
      page: 1,
      minWidths: [10],
      summaryFooter: true,
      initial: { rows: [['record-one']], totals: ['TOTAL: 0 USD'] },
      loadPage,
    });
    expect(loadPage).toHaveBeenCalledExactlyOnceWith(2);
    expect(sinks.static).toHaveBeenCalledTimes(1);
    const view = render(sinks.static.mock.calls[0]![0] as React.ReactElement);
    try {
      const out = stripAnsi(view.lastFrame() ?? '');
      expect(out).toContain('record-two');
      expect(out).not.toContain('record-one');
      expect(out).toContain('Page 2/2');
      expect(out.indexOf('Page 2/2')).toBeLessThan(out.indexOf('TOTAL:'));
      expect(out).toContain('TOTAL: -9007199254740993.123456789012 USD');
      expect(out.indexOf('TOTAL:')).toBeLessThan(out.indexOf('Complete note.'));
      expect(out.indexOf('Complete note.')).toBeLessThan(out.indexOf('The terminal is too short'));
    } finally {
      view.unmount();
    }
  });
  it('returns to the static renderer without starting keyboard navigation', async () => {
    const loadPage = vi.fn().mockResolvedValue({ rows: [['mock-next']] });
    expect(
      await renderPaginatedTable({
        title: 'Mock list',
        headers: ['ID'],
        initial: { rows: [['mock-full-id']] },
        total: 1,
        pageSize: 20,
        page: 1,
        hasMore: false,
        loadPage,
      }),
    ).toBe(false);
    expect(interactive).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
  });
  it.each([
    { total: 21, page: 1, hasMore: true },
    { total: 21, page: 2, hasMore: false },
    { total: 1, page: 1, hasMore: null },
    { total: 2, page: 1, hasMore: false },
  ])('keeps navigation when completeness is unproven: %j', async (metadata) => {
    expect(
      await renderPaginatedTable({
        title: 'Mock list',
        headers: ['ID'],
        initial: { rows: [['mock-id']] },
        pageSize: 20,
        ...metadata,
        loadPage: vi.fn(),
      }),
    ).toBe(true);
    expect(interactive).toHaveBeenCalledTimes(1);
  });
});
