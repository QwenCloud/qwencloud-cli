import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import type { ApiClient } from '../../../src/api/api-client.js';
import type { CliFacade } from '../../../src/api/client.js';
import type { BillingFilterOptions, BillingPaygOptions } from '../../../src/types/billing-payg.js';
import { getPaygBreakdown } from '../../../src/services/billing-payg-service.js';
import { BillingService } from '../../../src/services/billing-service.js';
import { registerBillingPaygBreakdownCommand } from '../../../src/commands/billing/payg-breakdown.js';
import { buildBillingFilterValuesViewModel } from '../../../src/view-models/billing/filter-options.js';
import { runCommand } from '../../helpers/run-command.js';

const { auth, render } = vi.hoisted(() => ({ auth: vi.fn(), render: vi.fn() }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: auth }));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, query: () => Promise<unknown>) => query(),
}));
vi.mock('../../../src/ui/BillingFeeTypes.js', () => ({ renderBillingFeeTypes: render }));
const values: BillingFilterOptions = {
  items: [{ code: 'exact_backend+值', name: 'Backend label' }],
};
const getPaygFilterValues = vi.fn();
const getBillingPaygBreakdown = vi.fn();
const getClient = vi.fn(
  async () =>
    ({
      billingService: { getPaygFilterValues },
      getBillingPaygBreakdown,
    }) as unknown as CliFacade,
);
const build = (program: import('commander').Command) =>
  registerBillingPaygBreakdownCommand(program.command('billing'), getClient);
beforeEach(() => {
  vi.clearAllMocks();
  getBillingPaygBreakdown.mockReset();
  getPaygFilterValues.mockResolvedValue(values);
});

describe('Account-history filter discovery', () => {
  it.each(
    [
      { flag: '--service', dimension: 'COMMODITY_CODE' },
      { flag: '--model', dimension: 'BASE_MODEL' },
      { flag: '--fee-type', dimension: 'LINE_ITEM_CATEGORY' },
      { flag: '--production-step', dimension: 'MAAS_TYPE' },
    ].flatMap((item) => ['json', 'text', 'table'].map((format) => ({ ...item, format }))),
  )(
    '$format reports available codes and names for invalid $flag before requesting bills',
    async ({ flag, dimension, format }) => {
      const callFlatApi = vi.fn(
        async ({ action, params }: { action: string; params?: Record<string, unknown> }) => {
          if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: '2688801000001' } };
          expect(params?.DimField).toBe(dimension);
          return { Data: [{ Code: 'available-code', Name: 'Available name' }] };
        },
      );
      const api = { callFlatApi } as unknown as ApiClient;
      getBillingPaygBreakdown.mockImplementation((query: BillingPaygOptions) =>
        getPaygBreakdown(api, query),
      );
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'day',
        flag,
        'not-listed',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json')
        expect(JSON.parse(result.stderr).error).toMatchObject({
          code: 'INVALID_ARGUMENT',
          exit_code: 4,
          hint: expect.stringContaining('available-code'),
        });
      expect(result.stderr).toContain('available-code');
      expect(result.stderr).toContain('Available name');
      expect(auth).toHaveBeenCalledOnce();
      expect(callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'MaasConsumeSummaryDimensionValues',
      ]);
    },
  );

  it('help explains automatic validation and direct choices while retaining discovery flags', async () => {
    const output: string[] = [];
    const program = new Command().configureOutput({ writeOut: (text) => output.push(text) });
    build(program);
    const command = program.commands[0].commands[0];
    command.outputHelp();
    const help = output.join('').replace(/\s+/g, ' ');
    expect(help).toMatch(/automat(?:ic|ically).*validat|自动.*校验/i);
    expect(help).toMatch(/available.*(?:codes|values)|可用.*(?:编码|值)/i);
    expect(command.options.some((option) => option.long === '--list-filter-values')).toBe(true);
    await runCommand(build, ['billing', 'payg-breakdown', '--help']);
    expect(auth).not.toHaveBeenCalled();
    expect(getBillingPaygBreakdown).not.toHaveBeenCalled();
    expect(getPaygFilterValues).not.toHaveBeenCalled();
  });

  it.each([
    ['service', 'COMMODITY_CODE'],
    ['model', 'BASE_MODEL'],
    ['api-key', 'API_KEY_ID'],
    ['production-step', 'MAAS_TYPE'],
    ['fee-type', 'LINE_ITEM_CATEGORY'],
  ] as const)('queries %s with its exact backend dimension', async (selector, dimension) => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--list-filter-values',
      selector,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.stdout)).toEqual(values);
    expect(getPaygFilterValues).toHaveBeenCalledWith(dimension, expect.any(AbortSignal));
    expect(getBillingPaygBreakdown).not.toHaveBeenCalled();
  });
  it.each(['json', 'text', 'table'])(
    'discovers fee types with the shared selector in %s',
    async (format) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--list-filter-values',
        'fee-type',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(getPaygFilterValues).toHaveBeenCalledWith(
        'LINE_ITEM_CATEGORY',
        expect.any(AbortSignal),
      );
      if (format === 'json') expect(JSON.parse(result.stdout)).toEqual(values);
      if (format === 'text') expect(result.stdout).toContain('exact_backend+值');
      if (format === 'table') expect(render).toHaveBeenCalledTimes(1);
    },
  );
  it.each(
    [
      ['--list-filter-values', 'invalid'],
      ['--list-filter-values', 'model', '--page', '1'],
      ['--list-filter-values', 'model', '--granularity', 'month'],
      ['--list-filter-values', 'model', '--model', 'qwen-plus'],
    ].map((args) => ({ args })),
  )('rejects invalid or combined discovery flags before authentication %j', async ({ args }) => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      ...args,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(auth).not.toHaveBeenCalled();
    expect(getClient).not.toHaveBeenCalled();
    expect(result.stdout).toBe('');
  });
  it('ignores a discovery response arriving after cancellation', async () => {
    getPaygFilterValues.mockImplementation(async () => {
      process.emit('SIGINT');
      return values;
    });
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--list-filter-values',
      'model',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(130);
    expect(result.stdout).toBe('');
  });
  it('uses daily-only guidance for service and monthly guidance for models', () => {
    expect(buildBillingFilterValuesViewModel(values, 'service').notes).toContain(
      'This filter applies to daily charge items only.',
    );
    expect(buildBillingFilterValuesViewModel(values, 'model').notes).not.toContain(
      'This filter applies to daily charge items only.',
    );
  });
  it.each([
    'COMMODITY_CODE',
    'BASE_MODEL',
    'API_KEY_ID',
    'MAAS_TYPE',
    'LINE_ITEM_CATEGORY',
  ] as const)(
    'invokes the real service for %s and projects the public codes',
    async (dimension) => {
      const callFlatApi = vi.fn(async ({ action }: { action: string }) =>
        action === 'QueryAccountBaseInfoApi'
          ? { Data: { NbId: '2688801000001' } }
          : {
              Code: 'Success',
              Data: [
                { Code: 'exact_backend+值', Name: 'Backend label' },
                ...(['BASE_MODEL', 'API_KEY_ID'].includes(dimension)
                  ? [{ Code: 'DIMENSION_FILTER_NULL_VALUE', Name: '-' }]
                  : []),
                ...(dimension === 'LINE_ITEM_CATEGORY'
                  ? [{ Code: 'Usage_UsageView', Name: 'Pay-as-you-go' }]
                  : []),
              ],
            },
      );
      const service = new BillingService(
        { callFlatApi } as unknown as ApiClient,
        {} as ConstructorParameters<typeof BillingService>[1],
        {} as ConstructorParameters<typeof BillingService>[2],
      );
      expect(await service.getPaygFilterValues(dimension)).toEqual({
        items: [
          ...values.items,
          ...(dimension === 'LINE_ITEM_CATEGORY' ? [{ code: 'Usage', name: 'Pay-as-you-go' }] : []),
        ],
      });
      expect(callFlatApi.mock.calls[1]?.[0]).toMatchObject({
        action: 'MaasConsumeSummaryDimensionValues',
        params: { DimField: dimension, ChargeTypes: ['postpaid'], Nbid: '2688801000001' },
      });
    },
  );
});
