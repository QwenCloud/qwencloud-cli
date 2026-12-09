import React from 'react';
import type { Command } from 'commander';
import type { ClientFactory, UsageSummaryOptions } from '../../api/client.js';
import type { ResolvedFormat } from '../../types/config.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { resolveDateRange } from '../../utils/date.js';
import { handleError } from '../../utils/errors.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import {
  buildUsageSummaryViewModel,
  type FreeTierRowViewModel,
} from '../../view-models/usage/index.js';
import { InteractiveTable } from '../../ui/InteractiveTable.js';
import { Table } from '../../ui/Table.js';
import { renderInteractive, renderWithInk } from '../../ui/render.js';
import { tableDisplayWidth } from '../../ui/tableLayout.js';
import { withSpinner } from '../../ui/spinner.js';
import { buildProgressBar, theme } from '../../ui/theme.js';
import { formatCmd } from '../../utils/runtime-mode.js';

/**
 * Register the `usage free-tier` action.
 */
export function usageFreeTierAction(
  cmd: Command,
  getClient: ClientFactory,
): (...args: any[]) => void | Promise<void> {
  return async function (this: Command, options: Record<string, string>) {
    const config = getEffectiveConfig();
    const format: ResolvedFormat = resolveFormatFromCommand(this ?? cmd, config);

    try {
      await ensureAuthenticated();

      const dateRange = resolveDateRange({
        from: options.from,
        to: options.to,
        period: options.period,
      });

      const client = await getClient();
      const summaryOpts: UsageSummaryOptions = {
        from: dateRange.from,
        to: dateRange.to,
      };
      const data = await withSpinner(
        'Fetching free tier quota',
        () => client.getUsageSummary(summaryOpts),
        format,
      );

      const deprecationMessage = `${formatCmd('usage free-tier')} is deprecated and will be removed in a future release. Use ${formatCmd('benefit free-tier')} instead.`;
      if (format === 'json') {
        outputJSON({ free_tier: data.free_tier, note: deprecationMessage });
        return;
      }

      const { freeTier } = buildUsageSummaryViewModel(data);
      const note = `Note: ${deprecationMessage}`;

      if (!freeTier?.items.length) {
        console.log('No free tier models found.');
      } else if (format === 'text' || !process.stdin.isTTY || !process.stdout.isTTY) {
        renderFreeTierRows(freeTier.items);
      } else {
        await renderFreeTierInteractive(freeTier.items, freeTier.totalCount, note);
        return;
      }

      console.log(`\n${note}`);
    } catch (error) {
      handleError(error, format);
    }
  };
}

function renderFreeTierRows(rows: FreeTierRowViewModel[]): void {
  for (const row of rows) {
    console.log(
      row.isFreeOnly
        ? `${row.modelId}  Enable to unlock free-tier`
        : `${row.modelId}  ${row.remaining} / ${row.total}  (${row.progressBar.label})`,
    );
  }
}

// ── Ink Rendering ─────────────────────────────────────────────────────

const PER_PAGE = 15;
const TITLE = 'Free Tier Quota';

function buildRow(row: FreeTierRowViewModel): Record<string, string> {
  if (row.isFreeOnly) {
    return {
      model: row.modelId,
      remaining: '—',
      total: '—',
      bar: theme.dim('Enable to unlock free-tier'),
    };
  }
  const bar = buildProgressBar(row.progressBar.percentage, 16, theme.data, false);
  const label = theme.label(row.progressBar.label);
  return {
    model: row.modelId,
    remaining: row.remaining,
    total: row.total,
    bar: `${bar}  ${label}`,
  };
}

async function renderFreeTierInteractive(
  rows: FreeTierRowViewModel[],
  totalCount: number,
  note: string,
): Promise<void> {
  const columns = [
    { key: 'model', header: 'Model' },
    { key: 'remaining', header: 'Remaining' },
    { key: 'total', header: 'Total' },
    { key: 'bar', header: 'Quota Left' },
  ];

  const pageRows = (page: number): FreeTierRowViewModel[] => {
    const start = (page - 1) * PER_PAGE;
    return rows.slice(start, start + PER_PAGE);
  };
  const loadPage = async (page: number) => pageRows(page).map(buildRow);
  let staticPage: number | undefined;

  await renderInteractive(
    <InteractiveTable
      columns={columns}
      totalItems={totalCount}
      perPage={PER_PAGE}
      loadPage={loadPage}
      initialRows={pageRows(1).map(buildRow)}
      title={TITLE}
      subtitle={`${totalCount} models  ·  sorted by urgency`}
      note={note}
      noteBelowTable
      onStaticFallback={(page) => {
        staticPage = page;
      }}
    />,
    { guardAltScreenResize: true },
  );
  if (staticPage !== undefined) {
    const totalPages = Math.ceil(totalCount / PER_PAGE);
    const currentRows = pageRows(staticPage);
    const tableRows = currentRows.map(buildRow);
    const width = process.stdout.columns ?? 80;
    console.log(TITLE);
    if (tableDisplayWidth({ columns, rows: tableRows }) + 2 <= width) {
      await renderWithInk(<Table columns={columns} data={tableRows} />, { trailingNewline: false });
    } else renderFreeTierRows(currentRows);
    console.log(`Page ${staticPage}/${totalPages} (${totalCount} items)`);
    if (totalPages > 1) console.log('Use --format text to show all models.');
    console.log(`\n${note}`);
  }
}
