// Render PAYG consumption while keeping shared totals consistent across pages.
import type { Command } from 'commander';
import { createClient } from '../../api/client.js';
import type { ClientFactory } from '../../api/client.js';
import type { UsagePaygOptions, UsagePaygResponse } from '../../types/usage-consumption.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { consumptionScope, toUsagePaygJson } from '../../output/usage-consumption.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { invalidArgError, HandledError } from '../../utils/errors.js';
import { handleUsageError } from '../../utils/usage-errors.js';
import {
  normalizeUsageModels,
  parseUsagePagination,
  resolveUsageRange,
  USAGE_PAYG_PAGE_SIZES,
} from '../../utils/usage-query.js';
import {
  formatConsumption,
  formatConsumptionMetric,
  displayUsageMetric,
  paygDetailCategory,
  consumptionContext,
  formatUsageTime,
  usageDataNotice,
  usageTimeNote,
} from '../../view-models/usage-consumption.js';
import { consumptionText, isUsageIncomplete } from '../../utils/consumption.js';
import { runInitialUsageQuery } from './initial-query.js';
import {
  renderUsageTable,
  usageTextLines,
  type UsageTableOptions,
  type UsageTablePage,
} from '../../ui/UsageTable.js';
import { theme } from '../../ui/theme.js';

const COLUMNS = [
  { key: 'model', header: 'Model', wrap: false },
  { key: 'usage', header: 'Usage', wrap: false },
];
const ITEM_COLUMNS = [COLUMNS[0], { key: 'usage', header: 'Usage', labelOnOwnLine: true }];
const DETAIL_COLUMNS = [
  { key: 'tokens', header: 'Tokens' },
  { key: 'duration', header: 'Duration' },
  { key: 'media', header: 'Media count' },
  { key: 'characters', header: 'Characters' },
  { key: 'calls', header: 'API calls' },
  { key: 'other', header: 'Other usage' },
] as const;
const TOTAL_ITEM_COLUMNS = [
  { key: 'metric', header: 'Metric' },
  { key: 'unit', header: 'Unit' },
  { key: 'consumed', header: 'Consumed' },
];
function paygDetailTable(models: UsagePaygResponse['models']): UsageTablePage['wideTable'] {
  const active = new Set<ReturnType<typeof paygDetailCategory>>();
  const showRequests = models.some((row) => row.request_count !== undefined);
  const modelRows = models.map(({ model_id, usage, request_count }) => {
    const metrics = new Map<ReturnType<typeof paygDetailCategory>, string[]>();
    for (const item of usage) {
      const category = paygDetailCategory(item.metric);
      if (item.value !== null) active.add(category);
      const values = metrics.get(category) ?? [];
      values.push(formatConsumptionMetric(item));
      metrics.set(category, values);
    }
    return { model: model_id ?? 'N/A', metrics, requests: request_count?.toString() ?? '-' };
  });
  const columns = DETAIL_COLUMNS.filter(({ key }) => active.has(key));
  if (!showRequests && !columns.length) return;
  return {
    columns: [
      COLUMNS[0],
      ...(showRequests ? [{ key: 'requests', header: 'Requests', wrap: false }] : []),
      ...columns,
    ],
    rows: modelRows.map(({ model, metrics, requests }) => ({
      model,
      requests,
      ...Object.fromEntries(columns.map(({ key }) => [key, metrics.get(key)?.join('\n') ?? '-'])),
    })),
  };
}
function paygTotalsTable(total: UsagePaygResponse['total']): UsageTablePage['totalsTable'] {
  if (total.meta.data_status === 'unavailable') return;
  const items = total.usage.flatMap((item) => {
    if (item.value === null) return [];
    const { label, unit } = displayUsageMetric(item, 'grouped');
    const name = label.toLowerCase();
    const unitLabel = unit?.toLowerCase();
    const header =
      unitLabel && (name === unitLabel || name.endsWith(' ' + unitLabel))
        ? label
        : `${label} (${unit ?? 'unit N/A'})`;
    return [{ metric: label, unit: unit ?? 'N/A', consumed: consumptionText(item.value), header }];
  });
  if (!items.length) return;
  return {
    columns: items.map(({ header }, index) => ({ key: String(index), header })),
    rows: [Object.fromEntries(items.map(({ consumed }, index) => [String(index), consumed]))],
    items: { columns: TOTAL_ITEM_COLUMNS, rows: items },
  };
}
function paygContext(data: UsagePaygResponse): string[] {
  const { total } = data;
  const sortedBy =
    data.filters.sortField === 'callCount'
      ? 'Total requests'
      : data.filters.sortField === 'callSuccessCount'
        ? 'Successful requests'
        : null;
  const sortDirection = data.filters.sortOrder === 'asc' ? 'low to high' : 'high to low';
  return [
    consumptionContext(total, consumptionScope(total.scope).region),
    'Filters: models=' + (data.filters.models.join(', ') || 'all'),
    ...(sortedBy ? ['Sort: ' + sortedBy + ' (' + sortDirection + ')'] : []),
    ...(data.meta.as_of !== total.meta.as_of
      ? ['Page updated: ' + formatUsageTime(data.meta.as_of, data.period.timezone)]
      : []),
    ...usageDataNotice(data.meta),
  ];
}
function paygPage(data: UsagePaygResponse): UsageTablePage {
  const { total } = data;
  const unavailable = total.meta.data_status === 'unavailable';
  const partial =
    total.meta.data_status === 'partial' || total.meta.collection_status === 'partial';
  const totalsTable = paygTotalsTable(total);
  return {
    rows: data.models.map((row) => ({
      model: row.model_id ?? 'N/A',
      usage: [
        formatConsumption(row.usage),
        ...(row.request_count === undefined ? [] : ['Requests: ' + row.request_count]),
      ].join('\n'),
    })),
    wideTable: paygDetailTable(data.models),
    metadata: paygContext(data),
    totals: [
      '',
      theme.bold(partial ? 'Subtotal (partial)' : 'Total'),
      ...(total.request_count === undefined ? [] : ['Requests: ' + total.request_count]),
      ...(totalsTable ? [] : [unavailable || partial ? 'N/A' : '-']),
    ],
    totalsTable,
    notes: [
      ...data.meta.warnings.map((warning) => 'Warning: ' + warning),
      usageTimeNote(data.period),
    ],
    totalItems: data.totalCount,
    retryable: isUsageIncomplete(data.meta),
    ...(data.totalCountUnavailable ? { totalCountUnavailable: true } : {}),
    hasMore: data.hasMore,
  };
}
// A later page can recover the shared Total without fixing a failed model list.
function paygPageWarnings(data: UsagePaygResponse): string[] {
  return data.meta.warnings.filter((warning) => !data.total.meta.warnings.includes(warning));
}

function refreshedPaygTotal(
  previous: UsagePaygResponse['total'],
  incoming: UsagePaygResponse['total'],
): UsagePaygResponse['total'] {
  // Paging pins the workspace ID internally. Only the initial query reflects user choice.
  const scope = { ...incoming.scope, source: previous.scope.source };
  if (
    incoming.meta.data_status !== 'unavailable' ||
    previous.meta.data_status !== 'partial' ||
    previous.scope.id !== incoming.scope.id ||
    (previous.request_count === undefined && !previous.usage.some((item) => item.value !== null))
  )
    return { ...incoming, scope };

  // Keep one snapshot. Attach the refresh failure to the shared total so recovery clears it everywhere.
  const warnings = new Set([...previous.meta.warnings, ...incoming.meta.warnings]);
  warnings.add('Showing the previous partial total.');
  return {
    ...previous,
    scope,
    meta: { ...previous.meta, collection_status: 'partial', warnings: [...warnings] },
  };
}

function withPaygTotal(
  data: UsagePaygResponse,
  total: UsagePaygResponse['total'],
): UsagePaygResponse {
  if (data.total === total) return data;
  // Response metadata combines the page and Total. Replace only the old Total's
  // contribution; page diagnostics, missing counts and lost precision must survive.
  const pageWarnings = paygPageWarnings(data);
  const totalWasPartial =
    data.total.meta.data_status === 'partial' || data.total.meta.data_status === 'unavailable';
  const pagePartial =
    data.models.some((row) => row.usage.some((item) => item.value_status === 'precision_lost')) ||
    (data.meta.data_status === 'partial' && (!totalWasPartial || pageWarnings.length > 0));
  const pageCollectionIncomplete =
    data.totalCountUnavailable ||
    (data.meta.collection_status !== 'complete' &&
      (data.total.meta.collection_status === 'complete' || pageWarnings.length > 0));
  return {
    ...data,
    total,
    meta: {
      ...data.meta,
      data_status:
        pagePartial ||
        total.meta.data_status === 'partial' ||
        total.meta.data_status === 'unavailable'
          ? 'partial'
          : data.models.length || total.meta.data_status === 'complete'
            ? 'complete'
            : 'empty',
      collection_status:
        pageCollectionIncomplete || total.meta.collection_status !== 'complete'
          ? 'partial'
          : 'complete',
      warnings: [...new Set([...total.meta.warnings, ...pageWarnings])],
    },
  };
}
function paygTable(data: UsagePaygResponse): UsageTableOptions {
  return {
    title: 'Pay-as-you-go consumption',
    compact: true,
    columns: COLUMNS,
    detailColumns: ITEM_COLUMNS,
    totalItems: data.totalCount,
    perPage: data.pageSize,
    initialPage: data.page,
    initial: paygPage(data),
    collectionComplete: data.meta.collection_status === 'complete',
    loadPage: async () => paygPage(data),
  };
}
export function renderPaygText(data: UsagePaygResponse): void {
  const options = paygTable(data);
  console.log(usageTextLines(options, Math.max(1, (process.stdout.columns || 120) - 2)).join('\n'));
  for (const warning of data.meta.warnings) console.error('Warning: ' + warning);
}

export function usagePaygAction(
  cmd: Command,
  getClient: ClientFactory = createClient,
): (...args: unknown[]) => Promise<void> {
  return async function (this: Command, ...args: unknown[]) {
    const options = args[0] as Record<string, string | string[] | undefined>;
    const format = resolveFormatFromCommand(this ?? cmd, getEffectiveConfig());
    try {
      const range = resolveUsageRange(
        {
          from: options.from as string | undefined,
          to: options.to as string | undefined,
          period: options.period as string | undefined,
          days: options.days as string | undefined,
        },
        'payg',
      );
      const pagination = parseUsagePagination(
        {
          page: options.page as string | undefined,
          pageSize: options.pageSize as string | undefined,
        },
        USAGE_PAYG_PAGE_SIZES,
      );
      const models = normalizeUsageModels(options.model);
      const sortField = options.sortField ?? 'callCount';
      const sortOrder = options.sortOrder ?? 'desc';
      if (
        !['callCount', 'callSuccessCount'].includes(String(sortField)) ||
        !['asc', 'desc', 'none'].includes(String(sortOrder))
      )
        throw invalidArgError(
          'Use --sort-field callCount|callSuccessCount and --sort-order asc|desc|none.',
        );
      const query: UsagePaygOptions = {
        range,
        ...(typeof options.workspace === 'string' ? { workspaceId: options.workspace } : {}),
        models,
        ...pagination,
        sortField: sortField as UsagePaygOptions['sortField'],
        sortOrder: sortOrder as UsagePaygOptions['sortOrder'],
      };
      await ensureAuthenticated();
      const client = await getClient();
      const data = await runInitialUsageQuery('Fetching PAYG consumption', format, (signal) =>
        client.getUsagePayg({ ...query, signal }),
      );
      if (format === 'json') {
        outputJSON(toUsagePaygJson(data));
        if (isUsageIncomplete(data.meta)) throw new HandledError(1);
        return;
      }
      let total = data.total;
      const pages = new Map([[data.page, data]]);
      const failedPages = new Map<number, string>();
      let interrupted = false;
      await renderUsageTable(
        {
          ...paygTable(data),
          onInterrupt: () => {
            interrupted = true;
          },
          refreshPage: (saved, page) => {
            const result = pages.get(page);
            if (!result) return saved;
            const refreshed = paygPage(withPaygTotal(result, total));
            // The retry may recover the Total but fail to refresh this page's rows.
            if (failedPages.has(page)) refreshed.retryable = true;
            return refreshed;
          },
          loadPage: async (page, signal) => {
            let result: UsagePaygResponse;
            try {
              result = await client.getUsagePayg({
                ...query,
                workspaceId: data.total.scope.id ?? query.workspaceId,
                page,
                signal,
              });
            } catch (error) {
              // Transport errors may contain request details. Keep only a safe summary on exit.
              if (!signal?.aborted)
                failedPages.set(page, 'Could not load this page. Please try again later.');
              throw error;
            }
            signal?.throwIfAborted();
            total = refreshedPaygTotal(total, result.total);
            // The service rejects a double failure. An unavailable Total alone leaves a valid list.
            if (
              result.meta.collection_status !== 'complete' &&
              !result.totalCountUnavailable &&
              result.total.meta.collection_status !== 'unavailable'
            ) {
              // Total is usable, so only the list needs a retry.
              const reason = paygPageWarnings(result).join(' ') || 'PAYG page is incomplete.';
              const message = `${reason} Please try again later.`;
              failedPages.set(page, message);
              throw new Error(message);
            }
            // Keep page warnings paired with the total that produced them.
            pages.set(page, result);
            failedPages.delete(page);
            return paygPage(withPaygTotal(result, total));
          },
        },
        format === 'text' ? 'text' : 'table',
      );
      if (interrupted) throw new HandledError(130);
      const finalPages = [...pages.values()].map((result) => withPaygTotal(result, total));
      const warnings = finalPages.flatMap((result) =>
        result.page !== data.page ||
        format === 'text' ||
        !process.stdin.isTTY ||
        !process.stdout.isTTY
          ? result.meta.warnings
          : [],
      );
      for (const warning of new Set(warnings)) console.error('Warning: ' + warning);
      for (const [page, reason] of failedPages) console.error(`Error (page ${page}): ${reason}`);
      if (failedPages.size || finalPages.some((result) => isUsageIncomplete(result.meta)))
        throw new HandledError(1);
    } catch (error) {
      handleUsageError(error, format);
    }
  };
}
