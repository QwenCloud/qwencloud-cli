import type { Command } from 'commander';
import { TOKEN_PLAN_WORKSPACE_NOTE, toUsageSummaryJson } from '../../output/usage-consumption.js';
import { createClient, type ClientFactory } from '../../api/client.js';
import type {
  ConsumptionSummarySource,
  UsageConsumptionSummaryResponse,
} from '../../types/usage-consumption.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { HandledError } from '../../utils/errors.js';
import { handleUsageError } from '../../utils/usage-errors.js';
import { resolveIndividualUsageRange, resolveUsageRange } from '../../utils/usage-query.js';
import {
  displayUsageMetric,
  formatConsumption,
  formatUsageTime,
  usageDataNotice,
  usageTimeNote,
  usageUpdatedLine,
  usageWorkspaceLine,
} from '../../view-models/usage-consumption.js';
import { consumptionText } from '../../utils/consumption.js';
import { runInitialUsageQuery } from './initial-query.js';
import { renderUsageTable, usageTextLines, type UsageTableOptions } from '../../ui/UsageTable.js';

const METRIC_COLUMNS = [
  { key: 'metric', header: 'Metric' },
  { key: 'unit', header: 'Unit' },
  { key: 'consumed', header: 'Consumed' },
];
const COLUMNS = [{ key: 'period', header: 'Period' }, ...METRIC_COLUMNS];

export function summarySourceContext(
  source: ConsumptionSummarySource,
  missingWorkspaceId?: string,
): string {
  return [
    formatUsageTime(source.period.from, source.period.timezone) +
      ' → ' +
      formatUsageTime(source.period.to, source.period.timezone),
    source.scope.kind === 'workspace'
      ? usageWorkspaceLine(
          missingWorkspaceId
            ? { id: missingWorkspaceId, name: 'Not found in accessible workspace list' }
            : source.scope,
          source.scope.region,
        )
      : 'Scope: individual / ' +
        source.scope.region +
        (source.scope.id ? ' (' + source.scope.id + ')' : ''),
    ...(source.scope.kind === 'workspace' || source.as_of !== null
      ? [usageUpdatedLine(source.as_of, source.period.timezone)]
      : []),
    ...(missingWorkspaceId ? [] : usageDataNotice(source)),
  ].join('\n');
}

function summaryTable(
  data: UsageConsumptionSummaryResponse,
  staticOutput = false,
): UsageTableOptions {
  const personal = data.token_plan_usage;
  const rows = personal.rows.map((row) => {
    const metrics = row.usage.map((item) => displayUsageMetric(item));
    return {
      period:
        formatUsageTime(row.period.from, personal.period.timezone) +
        ' → ' +
        formatUsageTime(row.period.to, personal.period.timezone),
      metric: metrics.map(({ label }) => label).join('\n') || '-',
      unit: metrics.map(({ unit }) => unit ?? '-').join('\n') || '-',
      consumed: row.usage.map((item) => consumptionText(item.value)).join('\n') || '-',
      usage: formatConsumption(row.usage),
    };
  });
  const perPage = staticOutput ? Math.max(1, rows.length) : 10;
  const page = (number: number) => ({
    rows: rows.slice((number - 1) * perPage, number * perPage),
    metadata: [
      { heading: 'Personal Token Plan consumption' },
      summarySourceContext(personal),
      ...(personal.data_status === 'not_subscribed'
        ? []
        : ['Granularity: ' + personal.granularity]),
      TOKEN_PLAN_WORKSPACE_NOTE,
    ],
    totals: [
      '',
      { heading: 'PAYG consumption' },
      summarySourceContext(data.pay_as_you_go, data.pay_as_you_go.missingWorkspaceId),
      ...(data.pay_as_you_go.request_count === undefined
        ? []
        : ['Requests: ' + data.pay_as_you_go.request_count]),
      ...(data.pay_as_you_go.data_status === 'unavailable' || data.pay_as_you_go.usage.length
        ? []
        : ['-']),
    ],
    totalsTable:
      data.pay_as_you_go.data_status === 'unavailable' || !data.pay_as_you_go.usage.length
        ? undefined
        : {
            columns: METRIC_COLUMNS,
            rows: data.pay_as_you_go.usage.map((item) => {
              const { label, unit } = displayUsageMetric(item, 'grouped');
              return { metric: label, unit: unit ?? '-', consumed: consumptionText(item.value) };
            }),
          },
    notes: [
      data.note,
      ...data.meta.warnings.map((warning) => 'Warning: ' + warning),
      usageTimeNote(personal.period),
    ],
  });
  const initial = page(1);
  return {
    textPage: { ...initial, rows },
    title: 'Usage consumption summary',
    titleRule: '=',
    staticOutput,
    columns: COLUMNS,
    detailColumns: [
      { key: 'period', header: 'Period' },
      { key: 'usage', header: 'Consumed' },
    ],
    totalItems: rows.length,
    perPage,
    initial,
    collectionComplete: data.meta.collection_status === 'complete',
    loadPage: async (number) => page(number),
  };
}

export function renderConsumptionSummaryText(data: UsageConsumptionSummaryResponse): void {
  const options = summaryTable(data);
  console.log(usageTextLines(options, Math.max(1, (process.stdout.columns || 120) - 2)).join('\n'));
  for (const warning of data.meta.warnings) console.error('Warning: ' + warning);
}

/** Validate both effective ranges before authentication, then render independent consumption sources. */
export function usageSummaryAction(
  cmd: Command,
  getClient: ClientFactory = createClient,
): (...args: unknown[]) => Promise<void> {
  return async function (this: Command, ...args: unknown[]) {
    const options = args[0] as Record<string, string | undefined>;
    const format = resolveFormatFromCommand(this ?? cmd, getEffectiveConfig());
    try {
      const range = resolveUsageRange(options, 'summary');
      const staticOutput = options.from !== undefined && options.to !== undefined;
      const calendarRange =
        options.period === 'today' ||
        options.period === 'yesterday' ||
        Boolean(
          options.from &&
          options.to &&
          /^\d{4}-\d{2}-\d{2}$/.test(options.from) &&
          /^\d{4}-\d{2}-\d{2}$/.test(options.to),
        );
      resolveIndividualUsageRange(range, calendarRange);
      await ensureAuthenticated();
      const client = await getClient();
      const data = await runInitialUsageQuery('Fetching consumption summary', format, (signal) =>
        client.getUsageConsumptionSummary({
          range,
          calendarRange,
          signal,
          ...(options.workspace ? { workspaceId: options.workspace } : {}),
        }),
      );
      if (format === 'json') outputJSON(toUsageSummaryJson(data));
      else {
        let interrupted = false;
        await renderUsageTable(
          {
            ...summaryTable(data, staticOutput),
            onInterrupt: () => {
              interrupted = true;
            },
          },
          format === 'text' ? 'text' : 'table',
        );
        if (interrupted) throw new HandledError(130);
        if (format === 'text' || !process.stdin.isTTY || !process.stdout.isTTY)
          for (const warning of data.meta.warnings) console.error('Warning: ' + warning);
      }
      if (data.meta.data_status === 'partial' || data.meta.collection_status !== 'complete')
        throw new HandledError(1);
    } catch (error) {
      handleUsageError(error, format);
    }
  };
}
