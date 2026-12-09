import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBaseClient } from '../../src/api/base-client.js';
import { createApiClient } from '../../src/api/api-client.js';

type RequestOptions = Parameters<ReturnType<typeof createBaseClient>['request']>[0];

function blockedFetch() {
  let signal: AbortSignal | undefined;
  const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
    signal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      if (signal?.aborted) reject(signal.reason);
      else signal?.addEventListener('abort', () => reject(signal?.reason), { once: true });
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, signal: () => signal };
}

describe('benefit transport cancellation seams', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('propagates a real external abort to fetch and preserves exit 130', async () => {
    const network = blockedFetch();
    const controller = new AbortController();
    const client = createBaseClient({
      baseUrl: 'https://mock-api.test.qwencloud.com',
      timeout: 1000,
    });
    const pending = client.request({ url: '/quota', authMode: 'none', signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(network.signal()).toBeInstanceOf(AbortSignal);
    const rejected = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    controller.abort();
    await rejected;
    expect(network.signal()?.aborted).toBe(true);
    expect(network.fetchMock).toHaveBeenCalledTimes(1);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('classifies the internal request timeout as network exit three and cleans its timer', async () => {
    const network = blockedFetch();
    const client = createBaseClient({
      baseUrl: 'https://mock-api.test.qwencloud.com',
      timeout: 100,
    });
    const pending = client.request({ url: '/quota', authMode: 'none' });
    const rejected = expect(pending).rejects.toMatchObject({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(network.signal()?.aborted).toBe(true);
    expect(network.fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the timeout active while response JSON parsing is blocked', async () => {
    const response = new Response('{}');
    const json = vi
      .spyOn(response, 'json')
      .mockImplementation(() => new Promise<unknown>(() => {}));
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const client = createBaseClient({
      baseUrl: 'https://mock-api.test.qwencloud.com',
      timeout: 100,
    });
    const pending = client.request({ url: '/quota', authMode: 'none', signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(0);
    expect(json).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(controller.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['json', 'text'])(
    'classifies a non-Error external abort during blocked response %s as user interruption',
    async (stage) => {
      const response = new Response('{}', { status: stage === 'text' ? 503 : 200 });
      const read =
        stage === 'json'
          ? vi.spyOn(response, 'json').mockImplementation(() => new Promise<unknown>(() => {}))
          : vi.spyOn(response, 'text').mockImplementation(() => new Promise<string>(() => {}));
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response));
      const controller = new AbortController();
      const client = createBaseClient({
        baseUrl: 'https://mock-api.test.qwencloud.com',
        timeout: 1000,
      });
      const pending = client.request({
        url: '/quota',
        authMode: 'none',
        signal: controller.signal,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(1);
      const rejected = expect(pending).rejects.toMatchObject({
        code: 'USER_INTERRUPT',
        exitCode: 130,
      });
      controller.abort('stop');
      await rejected;
      expect(controller.signal.reason).toBe('stop');
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('cleans caller listeners and internal timers after successful JSON parsing', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"value":0}'));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const client = createBaseClient({
      baseUrl: 'https://mock-api.test.qwencloud.com',
      timeout: 100,
    });
    expect(
      await client.request({ url: '/quota', authMode: 'none', signal: controller.signal }),
    ).toEqual({ value: 0 });
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(controller.signal.aborted).toBe(false);
  });

  it('forwards the same caller signal through both flat and envelope API calls', async () => {
    const requests: RequestOptions[] = [];
    const request = vi.fn(async (options: RequestOptions) => {
      requests.push(options);
      if (requests.length === 1) return { code: '200', data: { value: 0 } };
      return {
        code: '200',
        data: { DataV2: { ret: ['SUCCESS::OK'], data: { data: { value: 'ok' } } } },
      };
    });
    const baseClient = { request } as unknown as ReturnType<typeof createBaseClient>;
    const api = createApiClient({ baseClient });
    const controller = new AbortController();
    expect(
      await api.callFlatApi({
        product: 'freetier',
        action: 'ListBailianFreetier',
        params: {},
        signal: controller.signal,
      }),
    ).toEqual({ value: 0 });
    expect(
      await api.callEnvelopeApi({
        api: 'benefit-test-action',
        data: {},
        signal: controller.signal,
      }),
    ).toEqual({ value: 'ok' });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.signal).toBe(controller.signal);
    expect(requests[1]?.signal).toBe(controller.signal);
  });
});
