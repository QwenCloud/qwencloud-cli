import type { BenefitMetadata } from '../../types/benefit.js';
import { getGlobalCache } from '../../utils/cache.js';
import { site } from '../../site.js';
import { abortable, benefitError, checkSignal, diagnostic, object, string } from './common.js';

function valid(name: string, raw: unknown): boolean {
  if (name === 'model-mapping')
    return (
      object(raw) !== null &&
      Object.values(raw as object).every((value) => typeof value === 'string')
    );
  if (name === 'model-sort')
    return Array.isArray(raw) && raw.every((value) => typeof value === 'string');
  return (
    Array.isArray(raw) &&
    raw.every((value) => {
      const row = object(value);
      return (
        row !== null &&
        string(row.code ?? row.name) !== null &&
        Array.isArray(row.templateCodes) &&
        row.templateCodes.every((code) => typeof code === 'string')
      );
    })
  );
}
export async function loadBenefitMetadata(signal?: AbortSignal): Promise<BenefitMetadata> {
  const cache = getGlobalCache();
  const read = async (name: string): Promise<unknown> => {
    checkSignal(signal);
    const url = site.features.cdnBaseUrl.replace(/model-mapping\/?$/, name),
      key = `benefit:${url}`;
    const cached = cache.get<unknown>(key);
    if (cached !== null && valid(name, cached)) return cached;
    cache.delete(key);
    const pending = fetch(url, { signal });
    const response = signal ? await abortable(pending, signal) : await pending;
    if (!response.ok)
      throw benefitError(
        'METADATA_UNAVAILABLE',
        `Unable to load ${name}: HTTP ${response.status}.`,
      );
    const body: Promise<unknown> = response.json();
    const raw: unknown = signal ? await abortable(body, signal) : await body;
    checkSignal(signal);
    if (!valid(name, raw)) throw benefitError('METADATA_UNAVAILABLE', `Invalid ${name} metadata.`);
    cache.set(key, raw, 600000);
    return raw;
  };
  const results = await Promise.allSettled([
    read('model-mapping'),
    read('model-sort'),
    read('model-category'),
  ]);
  checkSignal(signal);
  const mapping = results[0].status === 'fulfilled' ? results[0].value : {};
  const sort = results[1].status === 'fulfilled' ? results[1].value : [];
  const categories = results[2].status === 'fulfilled' ? results[2].value : [];
  return {
    diagnostics: results.flatMap((result) =>
      result.status === 'rejected'
        ? [{ ...diagnostic(result.reason), code: 'METADATA_UNAVAILABLE' }]
        : [],
    ),
    mapping: mapping as Record<string, string>,
    sort: sort as string[],
    categories: (categories as Record<string, unknown>[]).map((row) => ({
      models: row.templateCodes as string[],
      type: string(row.code ?? row.name)!,
    })),
  };
}
