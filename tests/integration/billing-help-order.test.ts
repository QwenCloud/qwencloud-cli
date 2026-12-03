/**
 * Integration tests for how deprecated billing commands are surfaced in help.
 *
 * The subcommand list is the first thing a user reads, so the supported
 * commands are registered before the deprecated pair and each deprecated entry
 * names its replacement inline. The replacement's own `--help` carries the
 * migration detail, keeping the reminder itself short.
 *
 * These run through the real createProgram so registration order and the help
 * renderer are both exercised; help is rendered in preAction, so no
 * auth/network/config is hit.
 */
import { describe, it, expect } from 'vitest';
import { runCommand } from './helpers.js';

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

/** Subcommand names in the order the help renderer lists them. */
function subcommandNames(help: string): string[] {
  const section = help.split('Subcommands:')[1]!.split('Flags:')[0]!;
  return [...section.matchAll(/^ {4}([a-z][a-z-]*)\s/gm)].map((match) => match[1]);
}

describe('billing help lists deprecated commands after their replacements', () => {
  it('orders the subcommands so the deprecated pair comes last', async () => {
    const r = await runCommand(['billing', '--help']);
    expect(r.exitCode).toBe(0);
    expect(subcommandNames(stripAnsi(r.stdout))).toEqual([
      'overview',
      'total-due',
      'payg-breakdown',
      'limit',
      'payment-method',
      'breakdown',
      'summary',
    ]);
  });

  it('names the replacement next to each deprecated subcommand', async () => {
    const r = await runCommand(['billing', '--help']);
    const help = stripAnsi(r.stdout);
    const lineOf = (name: string) =>
      help.split('\n').find((candidate) => candidate.startsWith(`    ${name} `));
    expect(lineOf('breakdown')).toContain('(deprecated; use billing payg-breakdown)');
    expect(lineOf('summary')).toContain('(deprecated; use billing overview)');
  });

  it('leaves the supported subcommand descriptions unmarked', async () => {
    const r = await runCommand(['billing', '--help']);
    const help = stripAnsi(r.stdout);
    for (const name of ['overview', 'total-due', 'payg-breakdown', 'limit', 'payment-method']) {
      const line = help.split('\n').find((candidate) => candidate.startsWith(`    ${name} `));
      expect(line, `${name} must be listed`).toBeDefined();
      expect(line).not.toContain('deprecated');
    }
  });
});

describe('deprecated billing command help states the removal risk', () => {
  it.each([
    ['summary', 'billing overview'],
    ['breakdown', 'billing payg-breakdown'],
  ])('billing %s --help points at %s', async (name, replacement) => {
    const r = await runCommand(['billing', name, '--help']);
    expect(r.exitCode).toBe(0);
    const help = stripAnsi(r.stdout).replace(/\s+/g, ' ');
    expect(help).toContain('This command is deprecated and may be removed in a future release.');
    expect(help).toContain(`Use ${replacement} for`);
  });
});
