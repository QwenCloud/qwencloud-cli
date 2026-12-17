import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { withSpinner } from '../../src/ui/spinner.js';
import { visibleWidth } from '../../src/ui/textWrap.js';

describe('withSpinner', () => {
  let writeSpy: any;
  let originalIsTTY: boolean | undefined;

  beforeEach(() => {
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    originalIsTTY = process.stdout.isTTY;
    // Simulate TTY using Object.defineProperty
    Object.defineProperty(process.stdout, 'isTTY', {
      value: true,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    writeSpy.mockRestore();
    // Restore original isTTY value
    Object.defineProperty(process.stdout, 'isTTY', {
      value: originalIsTTY,
      writable: true,
      configurable: true,
    });
    vi.useRealTimers();
  });

  it('shows spinner during async operation', async () => {
    vi.useFakeTimers();

    const workFn = vi.fn().mockResolvedValue('done');
    const promise = withSpinner('Loading', workFn);

    // Initial frame rendered
    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining('⠋'));
    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining('Loading'));

    // Advance timers to trigger interval and resolve the work
    await vi.advanceTimersByTimeAsync(200);
    const result = await promise;

    expect(result).toBe('done');
    expect(workFn).toHaveBeenCalledOnce();
    // Line cleared at the end
    expect(writeSpy).toHaveBeenCalledWith('\r\x1b[K');
  });

  it('keeps spinner frames on one line when a terminal shrinks', async () => {
    vi.useFakeTimers();
    const columns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    const setColumns = (value: number) =>
      Object.defineProperty(process.stdout, 'columns', { value, configurable: true });
    const label = 'Fetching PAYG consumption time series · 正在查询';
    try {
      setColumns(80);
      const pending = withSpinner(label, () => new Promise((resolve) => setTimeout(resolve, 500)));
      expect(writeSpy.mock.lastCall![0]).toContain(label);
      for (const width of [42, 14, 4]) {
        setColumns(width);
        await vi.advanceTimersByTimeAsync(80);
        const frame = writeSpy.mock.lastCall![0];
        expect(frame.startsWith('\r\x1b[J')).toBe(true);
        expect(frame.endsWith('\r')).toBe(true);
        expect(visibleWidth(frame)).toBeLessThan(width);
      }
      await vi.advanceTimersByTimeAsync(500);
      await pending;
      expect(writeSpy.mock.lastCall![0]).toBe('\r\x1b[K');
    } finally {
      if (columns) Object.defineProperty(process.stdout, 'columns', columns);
      else Reflect.deleteProperty(process.stdout, 'columns');
    }
  });

  it('clears spinner even on error', async () => {
    vi.useFakeTimers();

    const workFn = vi.fn().mockRejectedValue(new Error('fail'));
    await expect(withSpinner('Loading', workFn)).rejects.toThrow('fail');

    // Line cleared even on error
    expect(writeSpy).toHaveBeenCalledWith('\r\x1b[K');
  });

  it('skips spinner in non-TTY mode', async () => {
    // Set isTTY to false for this test
    Object.defineProperty(process.stdout, 'isTTY', {
      value: false,
      writable: true,
      configurable: true,
    });

    const workFn = vi.fn().mockResolvedValue('done');
    const result = await withSpinner('Loading', workFn);

    expect(result).toBe('done');
    expect(workFn).toHaveBeenCalledOnce();
    // No write calls should happen in non-TTY mode
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it.each(['json', 'text'])('skips spinner when format is %s', async (format) => {
    const workFn = vi.fn().mockResolvedValue({ data: 42 });
    const result = await withSpinner('Loading', workFn, format);

    expect(result).toEqual({ data: 42 });
    expect(workFn).toHaveBeenCalledOnce();
    // No write calls should happen in JSON mode
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('cycles through Braille frames', async () => {
    vi.useFakeTimers();

    const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
    const workFn = vi
      .fn()
      .mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 500)));
    const promise = withSpinner('Loading', workFn);

    // Initial frame: ⠋
    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining(frames[0]));

    // Advance through several frames and verify each
    for (let i = 1; i <= 5; i++) {
      await vi.advanceTimersByTimeAsync(80);
      // Check the most recent write call contains the expected frame
      const allCalls = writeSpy.mock.calls;
      const lastCall = allCalls[allCalls.length - 1][0];
      expect(lastCall).toContain(frames[i % frames.length]);
    }

    // Resolve
    await vi.advanceTimersByTimeAsync(500);
    await promise;
  });
});
