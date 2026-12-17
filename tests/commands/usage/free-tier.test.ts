import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Command } from 'commander';
import { runCommand } from '../../helpers/run-command.js';
const { authSpy, clientSpy } = vi.hoisted(() => ({ authSpy: vi.fn(), clientSpy: vi.fn() }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: authSpy }));
vi.mock('../../../src/api/client.js', () => ({ createClient: clientSpy }));
const { usageFreeTierAction } = await import('../../../src/commands/usage/free-tier.js');
function build(program: Command) {
  const cmd = program.command('usage').command('free-tier');
  cmd.action(usageFreeTierAction(cmd, clientSpy));
}
beforeEach(() => {
  authSpy.mockReset().mockRejectedValue(new Error('Not authenticated'));
  clientSpy.mockReset().mockRejectedValue(new Error('No business request allowed'));
});
const note =
  'usage free-tier is deprecated and will be removed in a future stable release, please apply `qwencloud benefit free-tier` instead.';
describe('Free Tier migration notice', () => {
  it.each(['json', 'text', 'table'])(
    'works without authentication in %s and makes no client request',
    async (format) => {
      const r = await runCommand(build, ['usage', 'free-tier', '--format', format]);
      expect(r.exitCode ?? 0).toBe(0);
      expect(r.stderr).toBe('');
      if (format === 'json') expect(JSON.parse(r.stdout)).toEqual({ note });
      else expect(r.stdout.trim()).toBe('Note: ' + note);
      expect(authSpy).not.toHaveBeenCalled();
      expect(clientSpy).not.toHaveBeenCalled();
    },
  );
  it.each(['--period', '--from', '--to'])(
    'rejects the removed %s option without authentication',
    async (flag) => {
      const r = await runCommand(build, [
        'usage',
        'free-tier',
        flag,
        '2026-11-23',
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(1);
      expect(r.stdout).toBe('');
      expect(authSpy).not.toHaveBeenCalled();
      expect(clientSpy).not.toHaveBeenCalled();
    },
  );
});
