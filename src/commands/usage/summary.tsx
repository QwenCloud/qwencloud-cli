import React from 'react';
import type { Command } from 'commander';
import { Box, Text } from 'ink';
import type { ClientFactory, UsageSummaryOptions } from '../../api/client.js';
import type { ResolvedFormat } from '../../types/config.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { benefitNote } from './benefit-note.js';
import { renderTextUsageSummary } from '../../output/text/usage.js';
import { normalizeToFullDate, resolveDateRange } from '../../utils/date.js';
import { handleError, invalidDateRangeError } from '../../utils/errors.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import {
  buildUsageSummaryViewModel,
  type UsageSummaryViewModel,
  type FreeTierRowViewModel,
} from '../../view-models/usage/index.js';
import { Section, Table, theme } from '../../ui/index.js';
import { buildProgressBar } from '../../ui/theme.js';
import { withSpinner } from '../../ui/spinner.js';
import { renderWithInk } from '../../ui/render.js';
import { formatCmd } from '../../utils/runtime-mode.js';

/**
 * Register the `usage summary` action.
 */
export function usageSummaryAction(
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
      const queryFrom = normalizeToFullDate(dateRange.from, 'start');
      const queryTo = normalizeToFullDate(dateRange.to, 'end');
      if (Date.parse(queryFrom) > Date.parse(queryTo)) {
        throw invalidDateRangeError(dateRange.from, dateRange.to);
      }

      const client = await getClient();
      const summaryOpts: UsageSummaryOptions = {
        from: dateRange.from,
        to: dateRange.to,
      };
      const data = await withSpinner(
        'Fetching usage summary',
        () => client.getUsageSummary(summaryOpts),
        format,
      );

      if (format === 'json') {
        outputJSON({ ...data, note: benefitNote() });
        return;
      }

      const vm = buildUsageSummaryViewModel(data);
      console.log(benefitNote());

      if (format === 'text') {
        renderTextUsageSummary(vm);
        return;
      }

      // Table mode (TTY) — Ink rendering
      await renderInkUsageSummary(vm);
    } catch (error) {
      handleError(error, format);
    }
  };
}

// ── Ink Rendering ─────────────────────────────────────────────────────

async function renderInkUsageSummary(vm: UsageSummaryViewModel): Promise<void> {
  await renderWithInk(<UsageSummaryInk vm={vm} />);
}

function UsageSummaryInk({ vm }: { vm: UsageSummaryViewModel }) {
  return (
    <Box flexDirection="column">
      <Box paddingLeft={2}>
        <Text bold>{`Usage Summary  ${theme.symbols.dot}  ${vm.period}`}</Text>
      </Box>

      {vm.freeTier && (
        <Box marginTop={1}>
          <FreeTierSection data={vm.freeTier} />
        </Box>
      )}
      {vm.payAsYouGo && (
        <Box marginTop={1}>
          <PayAsYouGoSection data={vm.payAsYouGo} />
        </Box>
      )}
      {vm.codingPlan && (
        <Box marginTop={1}>
          <CodingPlanSection data={vm.codingPlan} />
        </Box>
      )}
      {vm.tokenPlan && (
        <Box marginTop={1}>
          <TokenPlanSection data={vm.tokenPlan} />
        </Box>
      )}
    </Box>
  );
}

const FREE_TIER_PREVIEW_LIMIT = 10;

function FreeTierSection({ data }: { data: NonNullable<UsageSummaryViewModel['freeTier']> }) {
  const columns = [
    { key: 'modelId', header: 'Model' },
    { key: 'remaining', header: 'Remaining' },
    { key: 'total', header: 'Total' },
    { key: 'bar', header: 'Quota Left' },
  ];

  const visibleRows = data.items.slice(0, FREE_TIER_PREVIEW_LIMIT);
  const hiddenCount = data.totalCount - visibleRows.length;
  const tableData = visibleRows.map((row) => buildFreeTierRowData(row));

  const footer =
    hiddenCount > 0
      ? `+ ${hiddenCount} more  ${theme.symbols.dot}  ${formatCmd('usage free-tier')} to browse all`
      : data.footer;

  return (
    <Section title="Free Tier Quota" subtitle={`${data.totalCount} models`} footer={footer}>
      <Table columns={columns} data={tableData} paddingLeft={0} />
    </Section>
  );
}

function buildFreeTierRowData(row: FreeTierRowViewModel): Record<string, string> {
  if (row.isFreeOnly) {
    return {
      modelId: row.modelId,
      remaining: '—',
      total: '—',
      bar: theme.dim('Enable to unlock free-tier'),
    };
  }

  const bar = buildProgressBar(row.progressBar.percentage, 16, theme.data, false);
  const label = theme.label(row.progressBar.label);

  return {
    modelId: row.modelId,
    remaining: row.remaining,
    total: row.total,
    bar: `${bar}  ${label}`,
  };
}

function CodingPlanSection({ data }: { data: NonNullable<UsageSummaryViewModel['codingPlan']> }) {
  const columns = [
    { key: 'label', header: 'Window' },
    { key: 'remaining', header: 'Remaining' },
    { key: 'total', header: 'Total' },
    { key: 'bar', header: 'Quota Left' },
    { key: 'nextReset', header: 'Resets' },
  ];

  const tableData = data.windows.map((w) => {
    const bar = buildProgressBar(w.progressBar.percentage, 16, theme.data, false);
    const label = theme.label(w.progressBar.label);
    return {
      label: w.label,
      remaining: w.remaining,
      total: w.total,
      bar: `${bar}  ${label}`,
      nextReset: w.nextReset,
    };
  });

  return (
    <Section title="Coding Plan" subtitle={`${data.planName}  ${theme.symbols.dot}  ${data.price}`}>
      {data.includedModels.length > 0 && (
        <Box paddingLeft={2}>
          <Text dimColor>{`Models: ${data.includedModels}`}</Text>
        </Box>
      )}
      <Box flexDirection="column" marginTop={data.includedModels.length > 0 ? 1 : 0}>
        <Table columns={columns} data={tableData} paddingLeft={0} />
      </Box>
    </Section>
  );
}

function TokenPlanSection({ data }: { data: NonNullable<UsageSummaryViewModel['tokenPlan']> }) {
  const columns = [
    { key: 'metric', header: '' },
    { key: 'value', header: '' },
  ];

  const bar = buildProgressBar(data.progressBar.percentage, 16, theme.data, false);
  const label = theme.label(data.progressBar.label);

  const rows = [
    { metric: 'Usage', value: data.usageDisplay },
    { metric: 'Quota Left', value: `${bar}  ${label}` },
    { metric: 'Status', value: data.status },
    { metric: 'Resets', value: data.resetDate },
  ];

  if (data.addonRemaining) {
    rows.push({ metric: 'Add-on', value: data.addonRemaining });
  }

  return (
    <Section title="Token Plan" subtitle={`${data.planName}  ${theme.symbols.dot}  ${data.status}`}>
      <Table columns={columns} data={rows} paddingLeft={0} />
    </Section>
  );
}

const PAYG_PREVIEW_LIMIT = 10;

function PayAsYouGoSection({ data }: { data: NonNullable<UsageSummaryViewModel['payAsYouGo']> }) {
  if (data.isEmpty) {
    return (
      <Section title="Pay-as-you-go" subtitle={data.period}>
        <Box paddingLeft={2}>
          <Text dimColor>No pay-as-you-go usage in this period.</Text>
        </Box>
      </Section>
    );
  }

  const columns = [
    { key: 'modelId', header: 'Model' },
    { key: 'usage', header: 'Usage' },
    { key: 'cost', header: 'Cost' },
  ];

  const visibleRows = data.items.slice(0, PAYG_PREVIEW_LIMIT).map((row) => ({ ...row }));
  const hiddenCount = data.totalCount - visibleRows.length;

  const footer =
    hiddenCount > 0
      ? `+ ${hiddenCount} more  ${theme.symbols.dot}  ${formatCmd('usage payg')} to browse all`
      : undefined;

  const tableFooter = {
    modelId: theme.bold('Total'),
    usage: theme.bold('—'),
    cost: theme.bold(data.total.cost),
  };

  return (
    <Section
      title="Pay-as-you-go"
      subtitle={`${data.totalCount} models  ${theme.symbols.dot}  ${data.period}`}
      footer={footer}
    >
      <Table columns={columns} data={visibleRows} footer={tableFooter} paddingLeft={0} />
    </Section>
  );
}
