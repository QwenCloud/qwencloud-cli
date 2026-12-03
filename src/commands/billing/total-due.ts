import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { renderTextBillingTotalDue } from '../../output/text/billing.js';
import type { ClientFactory } from '../../api/client.js';
import { safeQueryError } from '../../services/billing-query.js';
import { withSpinner } from '../../ui/spinner.js';
import { renderBillingTotalDueInk } from '../../ui/BillingTotalDue.js';
import { registerCommandInterrupt } from '../../utils/command-interrupt.js';
import { CliError, handleError } from '../../utils/errors.js';
import { addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';
import { buildBillingTotalDueViewModel } from '../../view-models/billing/total-due.js';

export function registerBillingTotalDueCommand(parent: Command, getClient: ClientFactory): void {
  const cmd = parent
    .command('total-due')
    .description('Show outstanding billed amounts for the current account')
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(cmd, 'Show outstanding amounts for the current account.');
  addHelpSection(cmd, 'Notes', [
    'Amounts are grouped by currency.',
    'Cumulative Amount Due to Date',
  ]);
  cmd.action(billingTotalDueAction(cmd, getClient));
}

export function billingTotalDueAction(cmd: Command, getClient: ClientFactory) {
  return async function (this: Command): Promise<void> {
    const format = resolveFormatFromCommand(this ?? cmd, getEffectiveConfig());
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel);
    const unregister = registerCommandInterrupt(cancel);
    try {
      await ensureAuthenticated();
      const client = await getClient();
      const data = await withSpinner(
        'Fetching unpaid balances',
        () => client.getBillingTotalDue(controller.signal),
        format,
      );
      controller.signal.throwIfAborted();
      if (format === 'json') outputJSON(data);
      else {
        const vm = buildBillingTotalDueViewModel(data);
        if (format === 'text') renderTextBillingTotalDue(vm);
        else await renderBillingTotalDueInk(vm);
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
