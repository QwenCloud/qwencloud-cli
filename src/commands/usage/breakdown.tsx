import type { Command } from 'commander';
import { createClient, type ClientFactory } from '../../api/client.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { consumptionScope, toUsageBreakdownJson } from '../../output/usage-consumption.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { invalidArgError, HandledError } from '../../utils/errors.js';
import { handleUsageError } from '../../utils/usage-errors.js';
import {
  normalizeUsageModels,
  resolveUsageRange,
  resolveUsageGranularity,
} from '../../utils/usage-query.js';
import {
  formatConsumption,
  consumptionContext,
  formatUsageTime,
  usageDataNotice,
  usageTimeNote,
} from '../../view-models/usage-consumption.js';
import type { UsageConsumptionBreakdownResponse } from '../../types/usage-consumption.js';
import { runInitialUsageQuery } from './initial-query.js';
import { renderUsageTable, usageTextLines, type UsageTableOptions } from '../../ui/UsageTable.js';
import { theme } from '../../ui/theme.js';

const COLUMNS = [
  { key: 'period', header: 'Period' },
  { key: 'usage', header: 'Usage', wrap: false },
];
const ITEM_COLUMNS = [COLUMNS[0], { key: 'usage', header: 'Usage', labelOnOwnLine: true }];

function breakdownContext(data: UsageConsumptionBreakdownResponse): string[] {
  return [
    'Model: ' + data.model_id,
    consumptionContext(data.total, consumptionScope(data.scope).region),
    'Granularity: ' + data.granularity,
    ...usageDataNotice(data.meta),
  ];
}

function formatBreakdownPeriod(from: string, to: string, timezone: string): string {
  const start = formatUsageTime(from, timezone);
  const end = formatUsageTime(to, timezone);
  const timestamp = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/;
  const startParts = start.match(timestamp);
  const endParts = end.match(timestamp);
  if (!startParts || !endParts) return `${start} → ${end}`;

  const endLabel = startParts[1] === endParts[1] ? endParts[2] : end;
  return `${start.replace(/:00$/, '')} → ${endLabel.replace(/:00$/, '')}`;
}

function breakdownTable(data: UsageConsumptionBreakdownResponse): UsageTableOptions {
  const rows = data.rows.map((row) => ({
    period: formatBreakdownPeriod(row.period.from, row.period.to, data.period.timezone),
    usage: formatConsumption(row.usage, 'grouped'),
  }));
  const page = (number: number) => ({
    rows: rows.slice((number - 1) * 10, number * 10),
    metadata: breakdownContext(data),
    totals: ['', theme.bold('Total'), formatConsumption(data.total.usage, 'grouped')],
    notes: [
      ...data.meta.warnings.map((warning) => 'Warning: ' + warning),
      usageTimeNote(data.period),
    ],
  });
  return {
    textPage: { ...page(1), rows },
    title: 'PAYG consumption time series',
    compact: true,
    columns: COLUMNS,
    detailColumns: ITEM_COLUMNS,
    totalItems: rows.length,
    perPage: 10,
    initial: page(1),
    collectionComplete: data.meta.collection_status === 'complete',
    loadPage: async (number) => page(number),
  };
}
export function renderConsumptionBreakdownText(data: UsageConsumptionBreakdownResponse): void {
  const options = breakdownTable(data);
  console.log(usageTextLines(options, Math.max(1, (process.stdout.columns || 120) - 2)).join('\n'));
  for (const warning of data.meta.warnings) console.error('Warning: ' + warning);
}

export function usageBreakdownAction(
  cmd: Command,
  getClient: ClientFactory = createClient,
): (...args: unknown[]) => Promise<void> {
  return async function (this: Command, ...args: unknown[]) {
    const options = args[0] as Record<string, string | undefined>;
    const format = resolveFormatFromCommand(this ?? cmd, getEffectiveConfig());
    try {
      const model = normalizeUsageModels(options.model)[0];
      if (!model) throw invalidArgError('Missing required option: --model <id>');
      const range = resolveUsageRange(options, 'breakdown');
      const { granularity } = resolveUsageGranularity(range, options.granularity);
      await ensureAuthenticated();
      const client = await getClient();
      const data = await runInitialUsageQuery(
        'Fetching PAYG consumption time series',
        format,
        (signal) =>
          client.getUsageConsumptionBreakdown({
            range,
            model,
            granularity,
            signal,
            ...(options.workspace ? { workspaceId: options.workspace } : {}),
          }),
      );
      const partial =
        data.meta.data_status === 'partial' || data.meta.collection_status !== 'complete';
      if (format === 'json') outputJSON(toUsageBreakdownJson(data));
      else {
        let interrupted = false;
        await renderUsageTable(
          {
            ...breakdownTable(data),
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
      if (partial) throw new HandledError(1);
    } catch (error) {
      handleUsageError(error, format);
    }
  };
}
