import type { Command } from 'commander';
import { registerBillingLimitCommand } from './limit.js';
import { registerBillingBreakdownCommand } from './breakdown.js';
import { registerBillingSummaryCommand } from './summary.js';
import { registerBillingOverviewCommand } from './overview.js';
import { registerBillingTotalDueCommand } from './total-due.js';
import { registerBillingPaygBreakdownCommand } from './payg-breakdown.js';
import { registerBillingPaymentMethodCommands } from './payment-method/index.js';
import { addExamples, setAllowedValuesHelp } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';
import type { ClientFactory } from '../../api/client.js';

export function registerBillingCommands(program: Command, getClient: ClientFactory): void {
  const billing = program
    .command('billing')
    .description('Inspect billing limits, consumption breakdown, trends, and bill summaries');

  // Registration order drives `billing --help`: list the supported commands
  // first so the deprecated pair is not what users reach for.
  registerBillingOverviewCommand(billing, getClient);
  registerBillingTotalDueCommand(billing, getClient);
  registerBillingPaygBreakdownCommand(billing, getClient);
  registerBillingLimitCommand(billing, getClient);
  registerBillingPaymentMethodCommands(billing, getClient);
  registerBillingBreakdownCommand(billing, getClient);
  registerBillingSummaryCommand(billing, getClient);

  setAllowedValuesHelp(billing, {
    'billing overview': { '--charge-type': ['all', 'payg', 'subscription'] },
    'billing total-due': {},
    'billing limit': {},
    'billing summary': { '--charge-type': ['all', 'subscription', 'payg'] },
    'billing breakdown': {
      '--granularity': ['day', 'month'],
      '--group-by': ['model', 'api-key'],
      '--charge-type': ['all', 'subscription', 'payg'],
      '--period': [
        'today',
        'yesterday',
        'week',
        'this-week',
        'month',
        'this-month',
        'last-month',
        'quarter',
        'year',
      ],
    },
    'billing payg-breakdown': {
      '--granularity': ['month', 'day'],
      '--list-filter-values': ['service', 'model', 'api-key', 'production-step', 'fee-type'],
    },
  });

  for (const [name, examples] of Object.entries({
    overview: ['billing overview', 'billing overview --from 2026-10 --to 2026-10 --format json'],
    'total-due': ['billing total-due', 'billing total-due --format json'],
  })) {
    const command = billing.commands.find((candidate) => candidate.name() === name);
    if (command) addExamples(command, examples.map(formatCmd));
  }

  const summary = billing.commands.find((c) => c.name() === 'summary');
  if (summary) {
    addExamples(summary, [
      formatCmd('billing summary'),
      formatCmd('billing summary --from 2026-05 --to 2026-05'),
    ]);
  }

  const breakdown = billing.commands.find((c) => c.name() === 'breakdown');
  if (breakdown) {
    addExamples(breakdown, [
      formatCmd('billing breakdown'),
      formatCmd('billing breakdown --group-by model'),
      formatCmd('billing breakdown --group-by api-key --top 20'),
    ]);
  }

  billing.action(() => {
    billing.outputHelp();
    process.stdout.write('\n');
  });
}
