import type { CollectionResult } from '../../types/benefit.js';
import { benefitError, businessResponse, diagnostic, object } from './common.js';

export async function collectPages(
  fetchPage: (page: number) => Promise<unknown>,
  options: {
    pageSize: number;
    maxPages?: number;
    uniqueKey?: (row: Record<string, unknown>) => string | null;
    checkBusinessCode?: boolean;
  },
): Promise<CollectionResult> {
  const result: CollectionResult = {
    rows: [],
    totalCount: null,
    diagnostics: [],
    completeness: 'complete',
    error: null,
  };
  const fingerprints = new Set<string>(),
    identities = new Set<string>();
  const maxPages = options.maxPages ?? 200;
  try {
    for (let page = 1; page <= maxPages; page++) {
      const raw = businessResponse(await fetchPage(page), options.checkBusinessCode);
      if (!Array.isArray(raw.Data) || raw.Data.some((row) => !object(row)))
        throw benefitError('BENEFIT_INVALID_PAGE', 'Missing or invalid page Data.');
      const total = raw.TotalCount,
        current = raw.CurrentPage;
      if (!Number.isSafeInteger(total) || (total as number) < 0 || current !== page)
        throw benefitError('BENEFIT_INVALID_PAGE', 'Invalid total count or current page.');
      if (result.totalCount !== null && total !== result.totalCount)
        throw benefitError('BENEFIT_TOTAL_CHANGED', 'Total count changed during collection.');
      if (raw.PageSize !== undefined && raw.PageSize !== options.pageSize)
        throw benefitError('BENEFIT_INVALID_PAGE', 'Unexpected page size.');
      result.totalCount = total as number;
      const rows = raw.Data as Record<string, unknown>[];
      if (!rows.length && result.rows.length < result.totalCount)
        throw benefitError(
          'BENEFIT_EARLY_EMPTY_PAGE',
          'An empty page was returned before the total count was reached.',
        );
      if (rows.length > options.pageSize || result.rows.length + rows.length > result.totalCount)
        throw benefitError('BENEFIT_INVALID_PAGE', 'Page rows exceed the declared count.');
      if (rows.length) {
        const fingerprint = JSON.stringify(rows);
        if (fingerprints.has(fingerprint))
          throw benefitError('BENEFIT_REPEATED_PAGE', 'A repeated page was returned.');
        fingerprints.add(fingerprint);
        if (options.uniqueKey) {
          const pageKeys = new Set<string>();
          for (const row of rows) {
            const key = options.uniqueKey(row);
            if (!key || identities.has(key) || pageKeys.has(key))
              throw benefitError('BENEFIT_DUPLICATE_ID', 'Missing or repeated record identity.');
            pageKeys.add(key);
          }
          for (const key of pageKeys) identities.add(key);
        }
        result.rows.push(...rows);
      }
      if (result.rows.length === result.totalCount) return result;
    }
    throw benefitError('BENEFIT_PAGE_BUDGET_EXCEEDED', 'The page request budget was exhausted.');
  } catch (error) {
    result.completeness = 'incomplete';
    result.error = error;
    result.diagnostics.push(diagnostic(error));
    return result;
  }
}
