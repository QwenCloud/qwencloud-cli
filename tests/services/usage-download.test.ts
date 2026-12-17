import { afterEach, describe, expect, it, vi } from 'vitest';
import { usageDownloadReader } from '../../src/services/usage/series.js';
import { HttpResponseError, RequestTimeoutError } from '../../src/api/base-client.js';
const url = 'https://usage.test.qwencloud.com/result.json';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Usage download transport', () => {
  it('reads the raw JSON body without adding authentication', async () => {
    const fetch = vi.fn(
      async (_url: unknown, _init: RequestInit) => new Response('[{"points":[]}]'),
    );
    vi.stubGlobal('fetch', fetch);
    expect(await usageDownloadReader.read(url)).toBe('[{"points":[]}]');
    expect(fetch.mock.calls[0][0]).toBe(url);
    expect(fetch.mock.calls[0][1]).not.toHaveProperty('headers');
  });
  it('does not accept an insecure download address', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(
      usageDownloadReader.read('http://usage.test.qwencloud.com/data'),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('keeps an HTTP download failure as a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('failed', { status: 503 })),
    );
    await expect(usageDownloadReader.read(url)).rejects.toBeInstanceOf(HttpResponseError);
  });
  it('propagates caller cancellation while reading', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (_url: unknown, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
          ),
      ),
    );
    const controller = new AbortController();
    const error = new DOMException('Canceled', 'AbortError');
    const read = usageDownloadReader.read(url, controller.signal);
    const rejection = expect(read).rejects.toBe(error);
    controller.abort(error);
    await rejection;
  });
  it('times out a stalled download and clears its timer', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (_url: unknown, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
          ),
      ),
    );
    const read = usageDownloadReader.read(url);
    const rejection = expect(read).rejects.toBeInstanceOf(RequestTimeoutError);
    await vi.advanceTimersByTimeAsync(30_000);
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
  });
});
