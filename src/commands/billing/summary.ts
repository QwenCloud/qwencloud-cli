import { Option, type Command } from 'commander';
import type { ClientFactory } from '../../api/client.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { withSpinner } from '../../ui/spinner.js';
import {
  buildBillingSummaryViewModel,
  defaultViewContext,
} from '../../view-models/billing/index.js';
import { renderBillingSummaryInk } from '../../ui/BillingSummary.js';
import { renderTextBillingSummary } from '../../output/text/billing.js';
import { handleError, CliError } from '../../utils/errors.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { setLongDescription } from '../../utils/commander-helpers.js';
import { defaultCurrentMonthCycle, parseChargeType } from './shared.js';
import { billingSummaryNote } from './deprecation.js';

const CYCLE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function registerBillingSummaryCommand(parent: Command, getClient: ClientFactory): void {
  const summary = parent
    .command('summary')
    .description('Settled bill totals (deprecated; use billing overview)')
    .option('--from <cycle>', 'Start month, inclusive (YYYY-MM)')
    .option('--to <cycle>', 'End month, inclusive (YYYY-MM)')
    .addOption(
      new Option('--charge-type <type>', 'Filter by charge type (default: all)')
        .choices(['all', 'subscription', 'payg'])
        .default('all'),
    )
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(
    summary,
    'Settled bill totals for an inclusive YYYY-MM cycle window. This command is deprecated and may be removed in a future release. Use billing overview for PAYG, subscription and total billed amounts.',
  );

  summary.action(billingSummaryAction(summary, getClient));
}

export function billingSummaryAction(cmd: Command, getClient: ClientFactory) {
  return async function (this: Command, options: Record<string, unknown>) {
    const config = getEffectiveConfig();
    const format = resolveFormatFromCommand(this ?? cmd, config);

    let chargeType: ReturnType<typeof parseChargeType>;
    try {
      chargeType = parseChargeType(options.chargeType);
    } catch (err) {
      handleError(err, format);
      return;
    }
    const defaults = defaultCurrentMonthCycle();
    let from: string;
    let to: string;
    try {
      from = parseBillingCycle(options.from, 'from') ?? defaults.from;
      to = parseBillingCycle(options.to, 'to') ?? defaults.to;
      if (from > to)
        throw new CliError({
          code: 'INVALID_ARGUMENT',
          message: '--from must not be later than --to.',
          exitCode: 4,
        });

      await ensureAuthenticated();
      const client = await getClient();
      const data = await withSpinner(
        'Fetching bill summary',
        () => client.getSettleBillSummary({ from, to, chargeType }),
        format,
      );

      if (format === 'json') {
        const jsonPayload = {
          note: billingSummaryNote(),
          period: data.period,
          chargeType: data.chargeType,
          currency: data.currency,
          cycles: data.cycles.map((c) => ({
            billingCycle: c.billingCycle,
            pretaxAmount: c.pretaxAmount,
            tax: c.tax,
            aftertaxAmount: c.aftertaxAmount,
          })),
          totals: {
            pretaxAmount: data.totals.pretaxAmount,
            tax: data.totals.tax,
            aftertaxAmount: data.totals.aftertaxAmount,
          },
        };
        outputJSON(jsonPayload);
        return;
      }

      process.stderr.write(`${billingSummaryNote()}\n`);
      const vm = buildBillingSummaryViewModel(data, defaultViewContext());
      if (format === 'text') {
        renderTextBillingSummary(vm);
      } else {
        await renderBillingSummaryInk(vm);
      }
    } catch (error) {
      handleError(error, format);
    }
  };
}

function parseBillingCycle(value: unknown, name: string): string | null {
  if (value === undefined) return null;
  if (typeof value === 'string' && value.length === 7 && CYCLE_PATTERN.test(value)) return value;
  throw new CliError({
    code: 'INVALID_ARGUMENT',
    message: `Invalid --${name} format: '${value}'. Expected YYYY-MM (e.g. 2026-06)`,
    exitCode: EXIT_CODES.INVALID_ARGUMENT,
  });
}
