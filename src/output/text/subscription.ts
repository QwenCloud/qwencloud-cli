import type {
  SubscriptionStatusViewModel,
  SubscriptionOrdersViewModel,
} from '../../view-models/subscription/index.js';
import { subscriptionOrderSpec } from '../../ui/SubscriptionOrders.js';
import { commercialOutputLines, commercialWidth } from '../../ui/commercialOutput.js';
import { formatResponsiveTextTable } from '../format.js';
import { commercialNoteLines } from '../../ui/commercialOutput.js';
import { BILLING_UTC_TIME_NOTE } from '../../utils/date.js';

export function renderTextSubscriptionStatus(vm: SubscriptionStatusViewModel): void {
  if (vm.banner) {
    console.log(`  ${vm.banner}`);
    if (vm.diagnostics.length > 0) {
      console.log('');
      console.log('  Details:');
      for (const d of vm.diagnostics) {
        console.log(`    - ${d.errorMessage}`);
      }
    }
    return;
  }

  const editions = vm.sections.filter((section) => section.id.startsWith('tokenplan-'));
  if (editions.length > 0) {
    console.log('  Token Plans');
    for (const section of editions) {
      console.log(`    ${section.title}`);
      for (const field of section.fields)
        console.log(`      ${field.label.padEnd(18)}${field.value}`);
      for (const table of section.detailTables ?? []) {
        console.log(`\n      ${table.title}`);
        console.log(
          table.rows.length
            ? formatResponsiveTextTable(table.headers, table.rows, process.stdout.columns || 120, 6)
            : `      ${table.emptyMessage}`,
        );
        if (table.note)
          console.log(
            table.note
              .split('\n')
              .map((line) => `      ${line}`)
              .join('\n'),
          );
      }
      if (
        section.id === 'tokenplan-team' &&
        vm.tokenPlanSection?.tiers.length &&
        !section.detailTables?.length
      ) {
        console.log('      Seat Usage');
        for (const tier of vm.tokenPlanSection.tiers) {
          console.log(`        ${tier.label}`);
          console.log(`          Remaining ${tier.bar}`);
        }
      }
    }
  } else {
    if (!vm.codingPlanSection)
      for (const field of vm.fields) console.log(`  ${field.label.padEnd(18)}${field.value}`);
    if (vm.tokenPlanSection) {
      console.log('');
      console.log('  Token Plan');
      console.log(
        `    Status: ${vm.tokenPlanSection.status}    Auto-Renew: ${vm.tokenPlanSection.autoRenew}    Expires: ${vm.tokenPlanSection.expires}`,
      );
      for (const tier of vm.tokenPlanSection.tiers) {
        console.log(`    ${tier.label}`);
        console.log(`      Remaining ${tier.bar}`);
      }
    }
  }

  if (editions.length === 0 && !vm.codingPlanSection && vm.quota) {
    console.log('');
    console.log(`  ${'Quota'.padEnd(18)}${vm.quota.display}`);
    console.log(`  ${''.padEnd(18)}${vm.quota.bar}`);
  }

  if (vm.creditPackSection) {
    console.log('');
    console.log('  Add-on Credit Packs');
    console.log(
      `    ${vm.creditPackSection.count} pack${vm.creditPackSection.count === 1 ? '' : 's'}; total remaining ${vm.creditPackSection.totalRemaining}`,
    );
    for (const pack of vm.creditPackSection.packs) {
      console.log(`    ${pack.id}  ${pack.remaining}  expires ${pack.expires}`);
    }
  }

  if (vm.codingPlanSection) {
    console.log('');
    console.log('  === Coding Plan ===');
    console.log(
      `  Status: ${vm.codingPlanSection.status}    Credits: ${vm.codingPlanSection.credits}`,
    );
  }

  if (vm.recentOrdersSection) {
    console.log('');
    console.log(
      `  ${vm.codingPlanSection ? 'Recent Orders' : 'Recent Token Plan Orders'} (latest ${vm.recentOrdersSection.orders.length})`,
    );
    console.log(
      formatResponsiveTextTable(
        ['Order ID', 'Type', 'Date', 'Amount', 'Status'],
        vm.recentOrdersSection.orders.map((order) => [
          order.id,
          order.typeLabel,
          order.date,
          order.amount,
          order.statusLabel,
        ]),
      ),
    );
  }

  if (vm.footnote) {
    console.log('');
    console.log(`  ${vm.footnote}`);
  }
  console.log(
    '\n' + commercialNoteLines([BILLING_UTC_TIME_NOTE], process.stdout.columns || 120).join('\n'),
  );
}

export function renderTextSubscriptionOrders(vm: SubscriptionOrdersViewModel): void {
  console.log(commercialOutputLines(subscriptionOrderSpec(vm), commercialWidth()).join('\n'));
}
