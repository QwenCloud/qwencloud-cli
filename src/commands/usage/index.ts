import { InvalidArgumentError, type Command } from 'commander';
import { usageSummaryAction } from './summary.js';
import { usageBreakdownAction } from './breakdown.js';
import { usageFreeTierAction } from './free-tier.js';
import { usagePaygAction } from './payg.js';
import { usageLogsAction } from './logs.js';
import { formatCmd } from '../../utils/runtime-mode.js';
import { USAGE_PAYG_PAGE_SIZES } from '../../utils/usage-query.js';
import { addExamples, setLongDescription } from '../../utils/commander-helpers.js';
import type { ClientFactory } from '../../api/client.js';
import { addUsageNotesHelp, configureUsageOptionsHelp, usageWorkspaceMainNotes } from './help.js';

export { usageSummaryAction } from './summary.js';
export { usageBreakdownAction } from './breakdown.js';
export { usageFreeTierAction } from './free-tier.js';
export { usagePaygAction } from './payg.js';
export { usageLogsAction } from './logs.js';

const collectRepeatable = (value: string, previous: string[] | undefined): string[] =>
  previous ? [...previous, value] : [value];

export function registerUsageCommands(program: Command, getClient: ClientFactory): void {
  const paygCharges = {
    label: 'PAYG charges',
    command: 'billing payg-breakdown --granularity month',
  };
  const relatedCommands = [
    { label: 'Billing overview', command: 'billing overview' },
    paygCharges,
    { label: 'Subscription status', command: 'subscription status' },
    { label: 'Free quota', command: 'benefit free-tier' },
  ];
  const usage = program.command('usage').description('View consumed usage.');
  addUsageNotesHelp(usage, [...usageWorkspaceMainNotes, ...relatedCommands]);

  addExamples(usage, [formatCmd('usage summary --period week --format table')]);

  const summaryDescription = 'Show PAYG and Token Plan consumed usage.';
  const summaryCmd = usage
    .command('summary')
    .description(`${summaryDescription} Supports --workspace for PAYG.`)
    .option('--from <date>', 'Start date (YYYY-MM-DD or RFC3339); requires --to')
    .option('--to <date>', 'End date (YYYY-MM-DD or RFC3339); requires --from')
    .option('--period <preset>', '1h, 3h, 6h, 24h, today, yesterday, week. Default: week')
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)');

  // Wire up the real summary action
  summaryCmd.action(usageSummaryAction(summaryCmd, getClient));

  setLongDescription(summaryCmd, summaryDescription);
  addUsageNotesHelp(summaryCmd, [
    'Personal Token Plan history uses the terminal time zone and reports its own period.',
    'Only personal Token Plan historical consumption is supported.',
    ...relatedCommands,
  ]);

  addExamples(summaryCmd, [
    formatCmd('usage summary --period week --format table'),
    formatCmd('usage summary --workspace "$WORKSPACE_ID" --period week --format json'),
  ]);

  const breakdownDescription =
    "Show one model's pay-as-you-go (PAYG) consumption by minute, hour or day.";
  const breakdownCmd = usage
    .command('breakdown')
    .description(`(PAYG only) ${breakdownDescription} Supports --workspace.`)
    // Use .option (not .requiredOption) so the missing --model case is handled
    // by the action's structured invalidArgError, giving Agents a parseable
    // {"error":...} JSON instead of Commander's bare `error: required option ...`.
    .option(
      '--model <id>',
      'Exact model ID (required). Accepts one model only.',
      (value: string, previous: string | undefined) => {
        if (previous !== undefined) throw new InvalidArgumentError('Specify --model at most once.');
        return value;
      },
    )
    .option('--granularity <g>', 'minute, hour or day; default follows the selected range')
    .option('--from <date>', 'Start date (YYYY-MM-DD or RFC3339); requires --to')
    .option('--to <date>', 'End date (YYYY-MM-DD or RFC3339); requires --from')
    .option('--period <preset>', '1h, 3h, 6h, 24h, today, yesterday, week. Default: week')
    .option('--days <n>', 'Previous N local days, ending now (1..14)')
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)');

  breakdownCmd.action(usageBreakdownAction(breakdownCmd, getClient));

  setLongDescription(breakdownCmd, breakdownDescription);
  addUsageNotesHelp(breakdownCmd, [
    'Input/output splits are shown only when available.',
    'Minute buckets are 60 seconds.',
    'Up to 1h, use minute. Over 1h through 24h, use minute or hour.',
    'Over 24h through 7 days, use hour or day. For longer ranges, use day.',
    'The default is minute below 6h, hour from 6h through 24h, and day for longer ranges.',
    paygCharges,
  ]);

  addExamples(breakdownCmd, [
    formatCmd(
      'usage breakdown --workspace "$WORKSPACE_ID" --model qwen3.8-max --days 7 --format text',
    ),
    formatCmd('usage breakdown --model qwen3.8-max --days 7 --granularity day --format text'),
    formatCmd('usage breakdown --model qwen3.8-max --period 6h --granularity hour --format json'),
  ]);

  const freeTierCmd = usage
    .command('free-tier')
    .description('[Deprecated] Use benefit free-tier to view current free quotas.')
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)');

  freeTierCmd.action(usageFreeTierAction(freeTierCmd, getClient));

  addExamples(freeTierCmd, [formatCmd('benefit free-tier --format json')]);
  addUsageNotesHelp(freeTierCmd, [
    {
      intro:
        'This command is deprecated and will be removed in a future stable release. It requires no login and only prints migration guidance.',
      label: 'Current quotas',
      command: 'benefit free-tier',
    },
  ]);

  const paygDescription = 'Show PAYG consumed usage grouped by model (no monetary amounts).';
  const paygCmd = usage
    .command('payg')
    .description(`${paygDescription} Supports --workspace.`)
    .option(
      '--model <id>',
      'Exact model ID; repeatable (OR). Omit to include all matching models. Filters both rows and totals.',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--from <date>', 'Start date (YYYY-MM-DD or RFC3339); requires --to')
    .option('--to <date>', 'End date (YYYY-MM-DD or RFC3339); requires --from')
    .option('--period <preset>', '1h, 3h, 6h, 24h, today, yesterday, week. Default: week')
    .option('--days <n>', 'Previous N local days, ending now (1..14)')
    .option('--page <n>', 'Model-result page number, starting at 1. Default: 1.')
    .option(
      '--page-size <n>',
      `Models per page. Default: 20.\nAllowed values: ${USAGE_PAYG_PAGE_SIZES.join(', ')}`,
    )
    .option('--sort-field <field>', 'callCount or callSuccessCount. Default: callCount')
    .option('--sort-order <order>', 'asc, desc or none. Default: desc')
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)');

  paygCmd.action(usagePaygAction(paygCmd, getClient));

  setLongDescription(paygCmd, paygDescription);
  addUsageNotesHelp(paygCmd, [
    'Totals cover all filtered models, not only the current page. Usage is reported separately by metric and unit.',
    { label: 'Current calendar day', command: 'usage payg --period today' },
    { label: 'Last 24 elapsed hours', command: 'usage payg --period 24h' },
    paygCharges,
  ]);

  addExamples(paygCmd, [
    formatCmd(
      'usage payg --workspace "$WORKSPACE_ID" --model qwen3.8-max --period week --format json',
    ),
    formatCmd('usage payg --model qwen3.8-max --period week --page 1 --page-size 50 --format json'),
    formatCmd('usage payg --model qwen3.8-max --model wan2.7-t2v --period week --format text'),
  ]);

  const logsDescription = 'Browse pay-as-you-go (PAYG) request-level usage and call logs.';
  const logsCmd = usage
    .command('logs')
    .description(`(PAYG only) ${logsDescription} Supports --workspace.`)
    .option('--from <date>', 'Start date (YYYY-MM-DD or RFC3339)')
    .option('--to <date>', 'End date (YYYY-MM-DD or RFC3339)')
    .option(
      '--period <preset>',
      '1h, 3h, 6h, 24h, today, yesterday, week, 7d, 14d; default: last 336 hours',
    )
    .option(
      '--model <id>',
      'Exact model ID; repeatable (OR). Combined with time and status filters using AND.',
      collectRepeatable,
    )
    .option(
      '--status <type>',
      'Request status: 0 (cancelled), 2xx (success), 4xx (client error), 5xx (server error). Repeatable (OR).',
      collectRepeatable,
    )
    .option(
      '--request-id <id>',
      'Look up one exact request ID. Combined with time, model and status filters using AND.',
    )
    .option('--page <n>', 'Result page number, starting at 1. Default: 1.')
    .option(
      '--page-size <n>',
      'Records per page (1..50). Default: 20. Invalid values are rejected.',
    )
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)');

  logsCmd.action(usageLogsAction(logsCmd, getClient));

  setLongDescription(logsCmd, logsDescription);
  addUsageNotesHelp(logsCmd, [
    'Logs include usage, latency, TTFT and error information when available. Unavailable values are not zero; failed requests may still have consumption. No monetary amounts are included.',
  ]);

  addExamples(logsCmd, [
    formatCmd(
      'usage logs --workspace "$WORKSPACE_ID" --model qwen3.8-max --period 7d --format table',
    ),
    formatCmd('usage logs --model qwen3.8-max --period 7d --page-size 50 --format table'),
    formatCmd(
      'usage logs --model qwen3.8-max --period 24h --status 4xx --status 5xx --format json',
    ),
  ]);

  for (const command of [summaryCmd, paygCmd, breakdownCmd, logsCmd])
    configureUsageOptionsHelp(command, command.name() as 'summary' | 'payg' | 'breakdown' | 'logs');

  usage.action(() => {
    usage.outputHelp();
    process.stdout.write('\n');
  });
}
