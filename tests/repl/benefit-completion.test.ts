import { describe, expect, it } from 'vitest';
import { getGhostSuffix, tabCompleter } from '../../src/repl/completer.js';

describe('benefit REPL completion', () => {
  it.each<[string, string[]]>([
    ['benefit ', ['free-tier', 'coupon']],
    ['benefit free-tier ', ['free-quota-only']],
    ['benefit free-tier free-quota-only ', ['status', 'set']],
    ['benefit free-tier free-quota-only set ', ['on', 'off']],
  ])('completes the command layer for %s', (line, expected) => {
    const [candidates] = tabCompleter(line);
    for (const value of expected) {
      expect(candidates.some((candidate) => candidate.trimEnd().endsWith(value))).toBe(true);
    }
  });

  it.each(['benefit --format json', 'benefit --format=json', '--format=json benefit'])(
    'completes coupon statuses after a parent format flag: %s',
    (prefix) => {
      const [candidates] = tabCompleter(`${prefix} coupon --status `);
      expect(candidates.map((candidate) => candidate.trimEnd()).sort()).toEqual([
        'active',
        'expired',
        'fully-redeemed',
        'voided',
      ]);
    },
  );

  it.each(['--format json', '--format=json'])('completes the set state after %s', (format) => {
    const command = `benefit free-tier free-quota-only set ${format}`;
    expect(tabCompleter(`${command} `)[0]).toEqual(['on', 'off', '--help']);
    expect(tabCompleter(`${command} of`)[0]).toEqual(['off']);
    expect(getGhostSuffix(`${command} of`)).toBe('f');
    expect(tabCompleter(`${command} off --`)[0]).toContain('--confirm');
  });
  it('suggests the remaining fourth-layer argument through ghost completion', () => {
    expect(getGhostSuffix('benefit free-tier free-quota-only set of').trim()).toBe('f');
    expect(getGhostSuffix('benefit free-tier free-quota-onl').trim()).toBe('y');
  });

  it('offers the relevant query and set flags at their own levels', () => {
    const [quotaFlags] = tabCompleter('benefit free-tier --');
    expect(quotaFlags.some((candidate) => candidate.includes('--model'))).toBe(true);
    expect(quotaFlags.some((candidate) => candidate.includes('--status'))).toBe(true);
    const [quotaStatuses] = tabCompleter('benefit free-tier --status ');
    expect(quotaStatuses).toContain('eligible');
    expect(quotaStatuses).not.toContain('active');
    const [setFlags] = tabCompleter('benefit free-tier free-quota-only set on --');
    expect(setFlags.some((candidate) => candidate.includes('--models'))).toBe(true);
    expect(setFlags.some((candidate) => candidate.includes('--confirm'))).toBe(true);
    const [couponFlags] = tabCompleter('benefit coupon --');
    expect(couponFlags.some((candidate) => candidate.includes('--page'))).toBe(true);
    expect(couponFlags.some((candidate) => candidate.includes('--page-size'))).toBe(true);
    expect(couponFlags.some((candidate) => candidate.includes('--all'))).toBe(true);
  });

  it('never offers the domestic Agent resource entry', () => {
    const [candidates] = tabCompleter('benefit ');
    expect(candidates.some((candidate) => candidate.includes('agent'))).toBe(false);
    expect(tabCompleter('benefit agent')[0]).toEqual([]);
  });
});
