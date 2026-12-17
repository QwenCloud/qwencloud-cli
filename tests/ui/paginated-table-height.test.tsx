/** Verify complete static pages when a terminal cannot support interactive paging. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import type { Key } from 'ink';
import stripAnsi from 'strip-ansi';
import { renderPaginatedTable } from '../../src/ui/paginated-table.js';

const io = vi.hoisted(() => ({
  interactive: vi.fn<(element: React.ReactElement) => Promise<void>>(),
  static: vi.fn<(element: React.ReactElement) => Promise<void>>(),
  exit: vi.fn(),
  input: undefined as ((input: string, key: Key) => void) | undefined,
}));
vi.mock('ink', async (original) => ({
  ...(await original<typeof import('ink')>()),
  useInput: (handler: (input: string, key: Key) => void) => {
    io.input = handler;
  },
  useApp: () => ({ exit: io.exit }),
}));
vi.mock('../../src/ui/render.js', async (original) => ({
  ...(await original<typeof import('../../src/ui/render.js')>()),
  renderInteractive: io.interactive,
  renderWithInk: io.static,
}));

const descriptors = [
  [process.stdin, 'isTTY'],
  [process.stdout, 'isTTY'],
  [process.stdout, 'rows'],
  [process.stdout, 'columns'],
] as const;
const originals = descriptors.map(([stream, key]) => Object.getOwnPropertyDescriptor(stream, key));
const frames: string[] = [];

function setHeight(rows: number): void {
  Object.defineProperty(process.stdout, 'rows', { configurable: true, value: rows });
}

beforeEach(() => {
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
  Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 160 });
  setHeight(40);
  frames.length = 0;
  io.input = undefined;
  io.exit.mockReset();
  io.interactive.mockReset().mockResolvedValue();
  io.static.mockReset().mockImplementation(async (element) => {
    const view = render(element);
    try {
      frames.push(stripAnsi(view.lastFrame() ?? ''));
    } finally {
      view.unmount();
    }
  });
});
afterEach(() => {
  cleanup();
  descriptors.forEach(([stream, key], index) => {
    const original = originals[index];
    if (original) Object.defineProperty(stream, key, original);
    else Reflect.deleteProperty(stream, key);
  });
});

describe('Shared table minimum terminal height', () => {
  it.each([1, 7])(
    'prints every loaded row without entering interaction at %i terminal rows',
    async (height) => {
      setHeight(height);
      const rows = Array.from({ length: 10 }, (_, index) => [`loaded-record-${index + 11}`]);
      const loadPage = vi.fn().mockResolvedValue({ rows: [['unrequested-record']] });
      expect(
        await renderPaginatedTable({
          title: 'Loaded results',
          headers: ['ID'],
          total: 30,
          pageSize: 10,
          page: 2,
          initial: { rows },
          loadPage,
        }),
      ).toBe(true);
      expect(io.interactive).not.toHaveBeenCalled();
      expect(io.static).toHaveBeenCalledOnce();
      expect(loadPage).not.toHaveBeenCalled();
      const output = frames[0]!;
      expect(output).toContain('Loaded results');
      expect(output).toContain('Page 2/3');
      for (const [id] of rows) expect(output).toContain(id);
      expect(output).not.toContain('unrequested-record');
      expect(output).not.toMatch(/quit|scroll|Loading page/);
    },
  );

  it('retains the current period, totals and notes in the complete static page', async () => {
    setHeight(7);
    const loadPage = vi.fn();
    await renderPaginatedTable({
      title: 'Usage records',
      headers: ['Model', 'Tokens'],
      total: 6,
      pageSize: 3,
      page: 2,
      initial: {
        rows: [
          ['qwen-alpha', '0'],
          ['qwen-beta', '1.2500'],
          ['qwen-gamma', '11.2500'],
        ],
        before: ['Period: 2026-12-01 to 2026-12-02'],
        after: ['Metering is complete.'],
        totals: ['TOTAL: 12.5000 tokens'],
        notes: ['Times: UTC.'],
      },
      loadPage,
    });
    expect(io.interactive).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
    expect(io.static).toHaveBeenCalledOnce();
    const output = frames[0]!;
    for (const value of [
      'Usage records',
      'Period: 2026-12-01 to 2026-12-02',
      'qwen-alpha',
      'qwen-beta',
      'qwen-gamma',
      '0',
      '1.2500',
      '11.2500',
      'Metering is complete.',
      'Page 2/2',
      'TOTAL: 12.5000 tokens',
      'Times: UTC.',
    ])
      expect(output).toContain(value);
    expect(output.indexOf('Page 2/2')).toBeLessThan(output.indexOf('TOTAL:'));
    expect(output.indexOf('TOTAL:')).toBeLessThan(output.indexOf('Times: UTC.'));
  });

  it('allows an eight-row terminal to enter a minimally decorated multi-page view', async () => {
    setHeight(8);
    const loadPage = vi.fn();
    await renderPaginatedTable({
      title: 'Rows',
      headers: ['ID'],
      total: 3,
      pageSize: 1,
      page: 1,
      initial: { rows: [['record-one']] },
      loadPage,
    });
    expect(io.interactive).toHaveBeenCalledOnce();
    expect(io.static).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
  });

  it('still falls back above the minimum when fixed decorations do not fit', async () => {
    setHeight(9);
    const loadPage = vi.fn();
    await renderPaginatedTable({
      title: 'Statistics',
      headers: ['ID'],
      total: 2,
      pageSize: 1,
      page: 1,
      summaryFooter: true,
      initial: {
        rows: [['record-one']],
        totals: ['TOTAL: 1 token', 'Requests: 2', 'Successful requests: 1'],
        notes: ['All loaded records are included.'],
      },
      loadPage,
    });
    expect(io.interactive).not.toHaveBeenCalled();
    expect(io.static).toHaveBeenCalledOnce();
    expect(loadPage).not.toHaveBeenCalled();
    expect(frames[0]).toContain('Successful requests: 1');
  });

  it.each(['resolve', 'reject'] as const)(
    'keeps the committed page when shrinking to seven rows during a late %s',
    async (outcome) => {
      let resolvePage: ((page: { rows: string[][] }) => void) | undefined;
      let rejectPage: ((error: Error) => void) | undefined;
      const pending = new Promise<{ rows: string[][] }>((resolve, reject) => {
        resolvePage = resolve;
        rejectPage = reject;
      });
      const loadPage = vi.fn(async (page: number) =>
        page === 2 ? { rows: [['page-two-first'], ['page-two-last']] } : pending,
      );
      io.interactive.mockImplementation(async (element) => {
        const view = render(element);
        try {
          await vi.waitFor(() => expect(view.lastFrame()).toContain('Page 1/3'));
          io.input?.('n', {} as Key);
          await vi.waitFor(() => expect(view.lastFrame()).toContain('Page 2/3'));
          io.input?.('n', {} as Key);
          await vi.waitFor(() => expect(loadPage).toHaveBeenNthCalledWith(2, 3));
          setHeight(7);
          process.stdout.emit('resize');
          await vi.waitFor(() => expect(io.exit).toHaveBeenCalledOnce());
          if (outcome === 'resolve') resolvePage?.({ rows: [['late-page-three']] });
          else rejectPage?.(new Error('Late page failure'));
          await new Promise((resolve) => setImmediate(resolve));
          expect(io.exit).toHaveBeenCalledOnce();
        } finally {
          resolvePage?.({ rows: [['late-page-three']] });
          view.unmount();
        }
      });
      await renderPaginatedTable({
        title: 'Committed results',
        headers: ['ID'],
        total: 6,
        pageSize: 2,
        page: 1,
        initial: { rows: [['initial-page-first'], ['initial-page-last']] },
        loadPage,
      });
      expect(io.static).toHaveBeenCalledOnce();
      expect(loadPage).toHaveBeenCalledTimes(2);
      expect(loadPage).toHaveBeenNthCalledWith(1, 2);
      expect(loadPage).toHaveBeenNthCalledWith(2, 3);
      expect(frames[0]).toContain('Page 2/3');
      expect(frames[0]).toContain('page-two-first');
      expect(frames[0]).toContain('page-two-last');
      expect(frames[0]).not.toContain('initial-page');
      expect(frames[0]).not.toContain('Page 3/3');
      expect(frames[0]).not.toContain('late-page-three');
      expect(frames[0]).not.toContain('Late page failure');
    },
  );
});
