import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadBenefitMetadata } from '../../../src/services/benefit/metadata.js';
import { getGlobalCache } from '../../../src/utils/cache.js';
import { OBSERVED_AT } from '../../helpers/benefit-fixtures.js';

const URLS = {
  mapping: 'https://alioth-intl.alicdn.com/model-mapping',
  sort: 'https://alioth-intl.alicdn.com/model-sort',
  category: 'https://alioth-intl.alicdn.com/model-category',
};
const valid: Record<string, unknown> = {
  [URLS.mapping]: { 'qwen-plus': 'quota-plus-intl' },
  [URLS.sort]: ['qwen-plus'],
  [URLS.category]: [{ code: 'speech', templateCodes: ['quota-plus-intl'] }],
};

function network(payloads: Record<string, unknown> = valid) {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!(url in payloads)) throw new Error(`Unexpected URL: ${url}`);
    return new Response(JSON.stringify(payloads[url]), {
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('benefit static metadata', () => {
  beforeEach(() => {
    getGlobalCache().clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(OBSERVED_AT);
  });
  afterEach(() => {
    getGlobalCache().clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('validates and normalizes all three independent metadata sources', async () => {
    const fetchMock = network();
    const result = await loadBenefitMetadata();
    expect(result).toMatchObject({
      mapping: { 'qwen-plus': 'quota-plus-intl' },
      sort: ['qwen-plus'],
      categories: [{ models: ['quota-plus-intl'], type: 'speech' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('reuses valid metadata for ten minutes and refreshes it after expiry', async () => {
    const fetchMock = network();
    await loadBenefitMetadata();
    vi.setSystemTime('2026-11-09T04:09:59.000Z');
    await loadBenefitMetadata();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.setSystemTime('2026-11-09T04:10:01.000Z');
    await loadBenefitMetadata();
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it.each<{ source: keyof typeof URLS; bad: unknown }>([
    { source: 'mapping', bad: { 'qwen-plus': 123 } },
    { source: 'sort', bad: ['qwen-plus', 123] },
    { source: 'category', bad: [{ code: 'speech', templateCodes: [123] }] },
  ])('discards a bad cached $source value and refetches it once', async ({ source, bad }) => {
    getGlobalCache().set(`benefit:${URLS[source]}`, bad);
    const fetchMock = network();
    const result = await loadBenefitMetadata();
    expect(result).toMatchObject({
      mapping: { 'qwen-plus': 'quota-plus-intl' },
      sort: ['qwen-plus'],
      categories: [{ models: ['quota-plus-intl'], type: 'speech' }],
    });
    const calls = fetchMock.mock.calls.filter(([input]) => String(input) === URLS[source]);
    expect(calls).toHaveLength(1);
  });

  it('does not cache an invalid new response and retains other successful metadata', async () => {
    const fetchMock = network({
      ...valid,
      [URLS.category]: [{ code: 'speech', templateCodes: null }],
    });
    const first = await loadBenefitMetadata();
    expect(first).toMatchObject({
      mapping: { 'qwen-plus': 'quota-plus-intl' },
      sort: ['qwen-plus'],
      categories: [],
      diagnostics: [expect.objectContaining({ code: 'METADATA_UNAVAILABLE' })],
    });
    await loadBenefitMetadata();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === URLS.category)).toHaveLength(
      2,
    );
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === URLS.mapping)).toHaveLength(
      1,
    );
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === URLS.sort)).toHaveLength(1);
  });

  it('settles cancellation even if a mocked external fetch ignores the supplied signal', async () => {
    const controller = new AbortController();
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal('fetch', fetchMock);
    const pending = loadBenefitMetadata(controller.signal);
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
    const startedRequests = fetchMock.mock.calls.length;
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(startedRequests);
  });

  it('passes actual cancellation to blocked metadata fetches and settles without retrying', async () => {
    const controller = new AbortController();
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const pending = loadBenefitMetadata(controller.signal);
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
    const startedRequests = fetchMock.mock.calls.length;
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(startedRequests);
  });
});
