import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { renderTextBillingOverview } from '../../output/text/billing.js';
import type { ClientFactory } from '../../api/client.js';
import { safeQueryError } from '../../services/billing-query.js';
import {
  currentBillingMonth,
  validateBillingOverviewOptions,
} from '../../services/billing-account.js';
import type { BillingOverviewOptions } from '../../types/billing-account.js';
import { withSpinner } from '../../ui/spinner.js';
import { renderBillingOverviewInk } from '../../ui/BillingOverview.js';
import { registerCommandInterrupt } from '../../utils/command-interrupt.js';
import { CliError, handleError } from '../../utils/errors.js';
import { addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';
import {
  buildBillingOverviewViewModel,
  formatBillingOverviewJson,
} from '../../view-models/billing/overview.js';

export function registerBillingOverviewCommand(parent: Command, getClient: ClientFactory): void {
  const cmd = parent
    .command('overview')
    .description('Show monthly PAYG, subscription and total billed amounts')
    .option('--from <YYYY-MM>', 'First billing month, inclusive (default: current month)')
    .option('--to <YYYY-MM>', 'Last billing month, inclusive (default: current month)')
    .option('--charge-type <type>', 'Filter by charge type (default: all)', 'all')
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(cmd, 'Show monthly PAYG, subscription and total billed amounts.');
  addHelpSection(cmd, 'Notes', [
    'Charge type filters queries and amounts in every output format; JSON includes chargeType.',
    'Dates use UTC. Data is available from April 2025 through the current month.',
    'The start month must not be later than the end month.',
    'Amounts are grouped by month and currency. Zero is 0.00; unavailable is null.',
    'Current-month amounts may change during settlement and differ from the consumption amounts shown by billing payg-breakdown.',
  ]);
  cmd.action(billingOverviewAction(cmd, getClient));
}

export function billingOverviewAction(cmd: Command, getClient: ClientFactory) {
  return async function (this: Command): Promise<void> {
    const current = this ?? cmd;
    const format = resolveFormatFromCommand(current, getEffectiveConfig());
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    const unregister = registerCommandInterrupt(cancel);
    try {
      const raw = current.opts<{ from?: string; to?: string; chargeType: string }>();
      const month = currentBillingMonth();
      const options = validateBillingOverviewOptions({
        from: raw.from ?? month,
        to: raw.to ?? month,
        chargeType: raw.chargeType,
        signal: controller.signal,
      } as BillingOverviewOptions);
      await ensureAuthenticated();
      const client = await getClient();
      const data = await withSpinner(
        'Fetching billing overview',
        () => client.getBillingOverview(options),
        format,
      );
      controller.signal.throwIfAborted();
      if (format === 'json') outputJSON(formatBillingOverviewJson(data, options.chargeType));
      else {
        const vm = buildBillingOverviewViewModel(data, options.chargeType);
        if (format === 'text') renderTextBillingOverview(vm);
        else await renderBillingOverviewInk(vm, { signal: controller.signal, onInterrupt: cancel });
      }
    } catch (error) {
      handleError(
        controller.signal.aborted
          ? new CliError({
              code: 'INTERRUPTED',
              message: 'Billing query cancelled.',
              exitCode: 130,
            })
          : safeQueryError(error),
        format,
      );
    } finally {
      process.off('SIGINT', cancel);
      unregister();
      controller.abort();
    }
  };
}
