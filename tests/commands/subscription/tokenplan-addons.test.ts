import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliFacade } from '../../../src/api/client.js';
import { applyExitOverride } from '../../../src/cli.js';
import { registerSubscriptionTokenPlanCommands } from '../../../src/commands/subscription/tokenplan/index.js';
import type { TokenPlanAddonsResult } from '../../../src/types/tokenplan-addons.js';
import { runCommand } from '../../helpers/run-command.js';

const { authenticated } = vi.hoisted(() => ({ authenticated: vi.fn(() => ({})) }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: authenticated }));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, request: () => Promise<unknown>) => request(),
}));
vi.mock('../../../src/ui/render.js', () => ({
  renderWithInk: vi.fn(),
  renderInteractive: vi.fn(),
  renderWithInkSync: vi.fn(),
}));
const list = vi.fn();
const getClient = vi.fn(async () => ({ tokenPlanAddonsService: { list } }) as unknown as CliFacade);
function build(program: import('commander').Command) {
  registerSubscriptionTokenPlanCommands(program.command('subscription'), getClient);
  applyExitOverride(program);
}
const empty: TokenPlanAddonsResult = {
  parent: null,
  items: null,
  pagination: { page: 1, pageSize: 10, totalCount: 0, hasMore: false },
  completeness: 'complete',
  diagnostics: [],
  exitCode: 0,
};
beforeEach(() => {
  vi.clearAllMocks();
  list.mockResolvedValue(empty);
});
describe('Edition-specific add-on command output', () => {
  it.each([
    { flags: [], status: 'active' },
    { flags: ['--status', 'all'], status: 'all' },
  ])('team status default/history forwards $status', async ({ flags, status }) => {
    await runCommand(build, [
      'subscription',
      'tokenplan',
      'addons',
      'list',
      '--edition',
      'team',
      ...flags,
      '--format',
      'json',
    ]);
    expect(list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status }));
  });
  it('defaults display pagination and forwards the required edition through the real command', async () => {
    const result = await runCommand(build, [
      'subscription',
      'tokenplan',
      'addons',
      'list',
      '--edition',
      'individual',
      '--format',
      'json',
    ]);
    expect(list).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        edition: 'individual',
        status: 'all',
        page: 1,
        pageSize: 10,
      }),
    );
    expect(JSON.parse(result.stdout)).toEqual({
      parent: null,
      items: null,
      pagination: empty.pagination,
      completeness: 'complete',
      diagnostics: [],
    });
  });
  it('publishes a partial result only once while retaining its nonzero exit code', async () => {
    const partial: TokenPlanAddonsResult = {
      ...empty,
      pagination: { page: 1, pageSize: 10, totalCount: null, hasMore: null },
      completeness: 'partial',
      diagnostics: [
        {
          scope: 'items',
          api: 'PageQuerySubscriptionPackDetail',
          errorCode: 'PROTOCOL_ERROR',
          errorMessage: 'Mock invalid response',
        },
      ],
      exitCode: 1,
    };
    list.mockResolvedValue(partial);
    const result = await runCommand(build, [
      'subscription',
      'tokenplan',
      'addons',
      'list',
      '--edition',
      'team',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(1);
    const json = JSON.parse(result.stdout);
    expect(json).toEqual({
      parent: null,
      items: null,
      pagination: partial.pagination,
      completeness: 'partial',
      diagnostics: partial.diagnostics,
    });
    expect(json).not.toHaveProperty('error');
    expect(result.stderr).toBe('');
  });
  it.each([
    [],
    ['--edition'],
    ['--edition', 'invalid'],
    ['--edition', 'individual', '--status', 'refunded'],
    ['--edition', 'team', '--page-size', '101'],
  ])('rejects invalid or incomplete edition flags before authentication %j', async (...args) => {
    const result = await runCommand(build, [
      'subscription',
      'tokenplan',
      'addons',
      'list',
      ...args,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(authenticated).not.toHaveBeenCalled();
    expect(getClient).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });
});
