import { describe, expect, it, vi } from 'vitest';
import { registerUsageCommands } from '../../src/commands/usage/index.js';
import { CliError } from '../../src/utils/errors.js';
import type { ApiClient } from '../../src/api/client.js';
import type { UsageSummaryResponse } from '../../src/types/usage.js';
import { makeMockApiClient } from '../helpers/api-client.js';
import { runCommand } from '../helpers/run-command.js';

vi.mock('../../src/auth/credentials.js', () => ({
  ensureAuthenticated: () => ({}),
}));

const NOTE =
  'For current model free quotas and free quota only settings, use qwencloud benefit free-tier.';
const summary: UsageSummaryResponse = {
  period: { from: '2026-11-01', to: '2026-11-09' },
  free_tier: [
    {
      model_id: 'qwen-plus',
      quota: {
        remaining: 0,
        total: 100,
        unit: 'tokens',
        used_pct: 100,
        status: 'exhaust',
        resetDate: null,
      },
    },
    { model_id: 'qwen-max', quota: null },
  ],
  coding_plan: {
    subscribed: true,
    plan: 'Pro',
    price: { amount: 20, currency: 'EUR', cycle: 'month' },
    included_models: ['qwen-plus'],
    windows: {
      per_5h: {
        remaining: 0.1,
        total: 100,
        used_pct: 99.9,
        next_reset_at: '2026-11-10T00:00:00.000Z',
      },
      weekly: {
        remaining: 80,
        total: 100,
        used_pct: 20,
        next_reset_at: '2026-11-16T00:00:00.000Z',
      },
      monthly: {
        remaining: 200,
        total: 1000,
        used_pct: 80,
        next_reset_at: '2026-12-01T00:00:00.000Z',
      },
    },
  },
  token_plan: {
    subscribed: true,
    planName: 'Team',
    status: 'valid',
    totalCredits: 100000,
    remainingCredits: 0.1,
    usedPct: 99.9999,
    resetDate: '2026-12-01T00:00:00.000Z',
    addonRemaining: 12.5,
  },
  pay_as_you_go: {
    models: [
      {
        model_id: 'qwen-plus',
        usage: { tokens_in: 100, seconds: 44.466667 },
        cost: 0.125,
        currency: 'EUR',
      },
    ],
    total: { cost: 0.125, currency: 'EUR' },
  },
};

function fixture(value: UsageSummaryResponse = summary) {
  const getUsageSummary = vi.fn<ApiClient['getUsageSummary']>().mockResolvedValue(value);
  const getUsageConsumptionSummary = vi
    .fn<ApiClient['getUsageConsumptionSummary']>()
    .mockImplementation(async (options) => ({
      ...(await makeMockApiClient().getUsageConsumptionSummary(options)),
      note: NOTE,
    }));
  const client = makeMockApiClient({ getUsageSummary, getUsageConsumptionSummary });
  const getClient = vi.fn(async () => client);
  return {
    getClient,
    getUsageSummary,
    getUsageConsumptionSummary,
    run: (args: string[]) =>
      runCommand((program) => registerUsageCommands(program, getClient), args),
  };
}

describe('benefit entry compatibility with existing usage', () => {
  it('keeps Benefit discovery on the new consumption summary without old financial sources', async () => {
    const test = fixture();
    const result = await test.run(['usage', 'summary', '--period', '6h', '--format', 'json']);
    expect(result.exitCode ?? 0).toBe(0);
    const data = JSON.parse(result.stdout);
    expect(data.note).toBe(NOTE);
    expect(data).toHaveProperty('pay_as_you_go.usage');
    expect(data).toHaveProperty('token_plan_usage.rows');
    expect(data).not.toHaveProperty('free_tier');
    expect(data).not.toHaveProperty('coding_plan');
    expect(data).not.toHaveProperty('token_plan');
    expect(test.getUsageSummary).not.toHaveBeenCalled();
    expect(test.getUsageConsumptionSummary).toHaveBeenCalledTimes(1);
    const options = test.getUsageConsumptionSummary.mock.calls[0][0];
    expect(options.range.endTime - options.range.startTime).toBe(6 * 3600000);
  });

  it('rejects old Free Tier date flags without resolving a client', async () => {
    const test = fixture();
    const result = await test.run([
      'usage',
      'free-tier',
      '--from',
      '2026-11-01',
      '--to',
      '2026-11-09',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("unknown option '--from'");
    expect(test.getClient).not.toHaveBeenCalled();
    expect(test.getUsageSummary).not.toHaveBeenCalled();
  });

  it.each(['free-tier', 'summary'])(
    'keeps the expected %s result discoverable without old quota objects',
    async (leaf) => {
      const test = fixture({ ...summary, free_tier: [] });
      const result = await test.run(['usage', leaf, '--format', 'json']);
      expect(result.exitCode ?? 0).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject(
        leaf === 'free-tier'
          ? {
              note: 'usage free-tier is deprecated and will be removed in a future stable release, please apply `qwencloud benefit free-tier` instead.',
            }
          : { meta: { data_status: 'empty' }, note: NOTE },
      );
    },
  );

  it.each(['free-tier', 'summary'])('prints one human reminder for %s', async (leaf) => {
    const test = fixture();
    const result = await test.run(['usage', leaf, '--format', 'text']);
    expect(result.exitCode ?? 0).toBe(0);
    const note =
      leaf === 'free-tier'
        ? 'usage free-tier is deprecated and will be removed in a future stable release, please apply `qwencloud benefit free-tier` instead.'
        : NOTE;
    expect(result.stdout.split(note)).toHaveLength(2);
  });

  it.each(['free-tier', 'summary'])(
    'distinguishes %s migration guidance from a query failure',
    async (leaf) => {
      const test = fixture();
      (leaf === 'summary'
        ? test.getUsageConsumptionSummary
        : test.getUsageSummary
      ).mockRejectedValue(
        new CliError({ code: 'NETWORK_ERROR', message: 'Request unavailable', exitCode: 3 }),
      );
      const result = await test.run(['usage', leaf, '--format', 'json']);
      if (leaf === 'free-tier') {
        expect(result.exitCode ?? 0).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({
          note: 'usage free-tier is deprecated and will be removed in a future stable release, please apply `qwencloud benefit free-tier` instead.',
        });
        expect(test.getClient).not.toHaveBeenCalled();
      } else {
        expect(result.exitCode).toBe(3);
        expect(result.stdout).toBe('');
        expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'NETWORK_ERROR' } });
        expect(result.stderr).not.toContain(NOTE);
      }
    },
  );
});
