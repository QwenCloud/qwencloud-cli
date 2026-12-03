import { buildDeprecationNote } from '../../utils/command-deprecation.js';

/** Billing commands superseded by the newer billing queries. */
export function billingSummaryNote(): string {
  return buildDeprecationNote({
    command: 'billing summary',
    replacement: 'billing overview',
    style: 'bare',
  });
}

export function billingBreakdownNote(): string {
  return buildDeprecationNote({
    style: 'bare',
    command: 'billing breakdown',
    replacement: 'billing payg-breakdown',
  });
}
