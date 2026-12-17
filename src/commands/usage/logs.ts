/** Query usage logs and keep exit status tied to active page loads. */
import type { Command } from 'commander';
import { toUsageLogsJson } from '../../output/usage-consumption.js';
import { createClient, type ClientFactory } from '../../api/client.js';
import type {
  ConsumptionLogStatusType,
  UsageConsumptionLogsResponse,
} from '../../types/usage-consumption.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { runInitialUsageQuery } from './initial-query.js';
import { buildConsumptionLogsViewModel } from '../../view-models/usage-consumption-logs.js';
import {
  renderUsageTable,
  usageTextLines,
  type UsageTableOptions,
  type UsageTablePage,
} from '../../ui/UsageTable.js';
import {
  formatUsageTime,
  usageDataNotice,
  usageTimeNote,
  usageUpdatedLine,
  usageWorkspaceLine,
} from '../../view-models/usage-consumption.js';
import { theme } from '../../ui/theme.js';
import { invalidArgError, HandledError } from '../../utils/errors.js';
import { handleUsageError } from '../../utils/usage-errors.js';
import { isUsageIncomplete } from '../../utils/consumption.js';
import {
  resolveUsageRange,
  normalizeUsageModels,
  parseUsagePagination,
} from '../../utils/usage-query.js';

const STATUS: Record<string, ConsumptionLogStatusType> = {
  '0': 'CANCEL',
  cancel: 'CANCEL',
  canceled: 'CANCEL',
  '2xx': 'SUCCESS',
  '200': 'SUCCESS',
  success: 'SUCCESS',
  '4xx': 'CLIENT_ERROR',
  'client-error': 'CLIENT_ERROR',
  client_error: 'CLIENT_ERROR',
  '5xx': 'SERVER_ERROR',
  'server-error': 'SERVER_ERROR',
  server_error: 'SERVER_ERROR',
};
export const CONSUMPTION_LOG_COLUMNS = [
  { key: 'requestId', header: 'Request ID', wrap: true },
  { key: 'time', header: 'Time' },
  { key: 'model', header: 'Model', wrap: false },
  { key: 'statusCode', header: 'Status' },
  { key: 'latency', header: 'Latency' },
  { key: 'ttft', header: 'TTFT' },
  { key: 'errorCode', header: 'Error' },
  { key: 'usage', header: 'Usage' },
];
export function collectRepeatable(value: string, previous: string[] | undefined): string[] {
  return previous ? [...previous, value] : [value];
}
function logContext(data: UsageConsumptionLogsResponse, calendarLabel?: string): string[] {
  return [
    calendarLabel ??
      formatUsageTime(data.period.from, data.period.timezone) +
        ' → ' +
        formatUsageTime(data.period.to, data.period.timezone),
    usageWorkspaceLine(data.scope, data.scope.region),
    'Filters: models=' +
      (data.filters.models.join(', ') || 'all') +
      '; status=' +
      (data.filters.statusCodeTypes.join(', ') || 'all') +
      (data.filters.requestId ? '; request ID=' + data.filters.requestId : ''),
    usageUpdatedLine(data.meta.as_of, data.period.timezone),
    ...usageDataNotice(data.meta),
  ];
}
function logsPage(data: UsageConsumptionLogsResponse, calendarLabel?: string): UsageTablePage {
  return {
    rows: buildConsumptionLogsViewModel(data).items.map((row) => ({
      requestId: row.requestId,
      time: formatUsageTime(row.time, data.period.timezone),
      model: row.model,
      statusCode:
        row.statusColor === 'green'
          ? theme.success(String(row.statusCode))
          : theme.error(String(row.statusCode)),
      latency: row.latencyDisplay,
      ttft: row.firstOutputDisplay,
      errorCode: row.errorCode ?? '-',
      usage: row.usage,
    })),
    metadata: logContext(data, calendarLabel),
    notes: [
      ...data.meta.warnings.map((warning) => 'Warning: ' + warning),
      usageTimeNote(data.period),
    ],
    totalItems: data.totalCount,
    retryable: isUsageIncomplete(data.meta),
    ...(data.totalCountUnavailable ? { totalCountUnavailable: true } : {}),
  };
}
function logsTable(data: UsageConsumptionLogsResponse, calendarLabel?: string): UsageTableOptions {
  return {
    title: 'Usage logs',
    columns: CONSUMPTION_LOG_COLUMNS,
    totalItems: data.totalCount,
    perPage: data.pageSize,
    initialPage: data.page,
    initial: logsPage(data, calendarLabel),
    collectionComplete: data.meta.collection_status === 'complete',
    loadPage: async () => logsPage(data),
  };
}
export function renderConsumptionLogsText(data: UsageConsumptionLogsResponse): void {
  const options = logsTable(data);
  console.log(usageTextLines(options, Math.max(1, (process.stdout.columns || 120) - 2)).join('\n'));
  for (const warning of data.meta.warnings) console.error('Warning: ' + warning);
}

export function usageLogsAction(
  cmd: Command,
  getClient: ClientFactory = createClient,
): (...args: unknown[]) => Promise<void> {
  return async function (this: Command, ...args: unknown[]) {
    const options = args[0] as Record<string, string | string[] | undefined>;
    const format = resolveFormatFromCommand(this ?? cmd, getEffectiveConfig());
    try {
      const from = options.from as string | undefined;
      const to = options.to as string | undefined;
      const period = options.period as string | undefined;
      const range = resolveUsageRange({ from, to, period }, 'logs');
      const calendarLabel =
        from?.length === 10 && to?.length === 10
          ? from === to
            ? from
            : `${from} → ${to}`
          : period === 'today' || period === 'yesterday'
            ? formatUsageTime(range.from, range.timezone).slice(0, 10)
            : undefined;
      const models = normalizeUsageModels(options.model);
      const statusRaw =
        options.status === undefined
          ? []
          : Array.isArray(options.status)
            ? options.status
            : [options.status];
      if (statusRaw.some((status) => !Object.hasOwn(STATUS, status.toLowerCase())))
        throw invalidArgError('Invalid status. Use 0, 2xx, 4xx or 5xx.');
      const statusCodeTypes = [...new Set(statusRaw.map((status) => STATUS[status.toLowerCase()]))];
      const requestId = (options.requestId as string | undefined)?.trim();
      if (options.requestId !== undefined && !requestId)
        throw invalidArgError('Request ID must not be empty.');
      const { page, pageSize } = parseUsagePagination({
        page: options.page as string | undefined,
        pageSize: options.pageSize as string | undefined,
      });
      await ensureAuthenticated();
      const client = await getClient();
      const query = {
        range,
        ...(typeof options.workspace === 'string' ? { workspaceId: options.workspace } : {}),
        models,
        statusCodeTypes,
        ...(requestId ? { requestId } : {}),
        page,
        pageSize,
      };
      const data = await runInitialUsageQuery('Fetching usage logs', format, (signal) =>
        client.getUsageConsumptionLogs({ ...query, signal }),
      );
      // Retrying a page can clear its own failure, never another page's incomplete data.
      const incompletePages = new Set<number>();
      if (isUsageIncomplete(data.meta)) incompletePages.add(data.page);
      if (format === 'json') outputJSON(toUsageLogsJson(data));
      else {
        let interrupted = false;
        await renderUsageTable(
          {
            ...logsTable(data, calendarLabel),
            onInterrupt: () => {
              interrupted = true;
            },
            loadPage: async (next, signal) => {
              try {
                const value = await client.getUsageConsumptionLogs({
                  ...query,
                  workspaceId: data.scope.id,
                  page: next,
                  signal,
                });
                // A response may settle during terminal cleanup after quit or resize.
                signal?.throwIfAborted();
                if (value.meta.collection_status !== 'complete' && !value.totalCountUnavailable)
                  throw new Error('Usage logs page is incomplete.');
                if (isUsageIncomplete(value.meta)) incompletePages.add(next);
                else incompletePages.delete(next);
                return logsPage({ ...value, scope: data.scope }, calendarLabel);
              } catch (error) {
                if (!signal?.aborted) incompletePages.add(next);
                throw error;
              }
            },
          },
          format === 'text' ? 'text' : 'table',
        );
        if (interrupted) throw new HandledError(130);
        if (format === 'text' || !process.stdin.isTTY || !process.stdout.isTTY)
          for (const warning of data.meta.warnings) console.error('Warning: ' + warning);
      }
      if (incompletePages.size) throw new HandledError(1);
    } catch (error) {
      handleUsageError(error, format);
    }
  };
}
