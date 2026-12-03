import { describe, expect, it } from 'vitest';
import { COMMAND_FLAGS, tabCompleter } from '../../src/repl/completer.js';

describe('Billing and subscription completion contracts', () => {
  it('offers refund orders and the five account-history filter selectors', () => {
    expect(tabCompleter('subscription orders --type ')[0]).toEqual([
      'purchase',
      'renew',
      'upgrade',
      'refund',
    ]);
    expect(tabCompleter('billing payg-breakdown --list-filter-values ')[0]).toEqual([
      'service',
      'model',
      'api-key',
      'production-step',
      'fee-type',
    ]);
    expect(tabCompleter('billing payg-breakdown --list-')[0]).toEqual(['--list-filter-values']);
  });
  it('offers new billing commands without financial write commands', () => {
    const [values] = tabCompleter('billing ');
    expect(values).toContain('overview');
    expect(values).toContain('total-due');
    expect(values).toContain('payg-breakdown');
    expect(values).not.toContain('repay');
  });
  it('lists the deprecated billing pair after their replacements', () => {
    expect(tabCompleter('billing ')[0]).toEqual([
      'overview',
      'total-due',
      'payg-breakdown',
      'limit',
      'payment-method',
      'breakdown',
      'summary',
      '--help',
    ]);
  });
  it('keeps monthly PAYG grouping distinct from the legacy breakdown grouping', () => {
    expect(COMMAND_FLAGS['billing payg-breakdown']).not.toContain('--group-by');
    expect(tabCompleter('billing breakdown --group-by ')[0]).toEqual(['model', 'api-key']);
  });
  it('omits the retired category filter', () => {
    expect(COMMAND_FLAGS['subscription orders']).not.toContain('--subscription-name');
  });
  it('resolves the four-level add-on path and its required edition values', () => {
    expect(tabCompleter('subscription tokenplan addons ')[0]).toEqual(['list', '--help']);
    expect(tabCompleter('subscription tokenplan addons list --edition ')[0]).toEqual([
      'individual',
      'team',
    ]);
  });
  it('isolates individual add-on status values from the team lifecycle states', () => {
    expect(
      tabCompleter('subscription tokenplan addons list --edition individual --status ')[0],
    ).toEqual(['active', 'all']);
    expect(tabCompleter('subscription tokenplan addons list --edition team --status ')[0]).toEqual([
      'active',
      'expired',
      'refunded',
      'all',
    ]);
  });
  it('offers the implemented seat filters without advertising the hidden old alias', () => {
    const [values] = tabCompleter('subscription tokenplan seats ');
    expect(values).toContain('--seat-type');
    expect(values).toContain('--assignment');
    expect(values).toContain('--member-id');
    expect(values).not.toContain('--spec-type');
  });
  it('uses the last edition selection when an option is repeated', () => {
    expect(
      tabCompleter(
        'subscription tokenplan addons list --edition team --edition individual --status ',
      )[0],
    ).toEqual(['active', 'all']);
  });
});
