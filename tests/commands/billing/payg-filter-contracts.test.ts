import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from 'commander';
import type { ApiClient, CallFlatApiOptions } from '../../../src/api/api-client.js';
import { createClient } from '../../../src/api/client.js';
import type { ServiceContainer } from '../../../src/services/index.js';
import { BillingService } from '../../../src/services/billing-service.js';
import type { BillingPaygBreakdown, BillingPaygDayItem } from '../../../src/types/billing-payg.js';
import { registerBillingPaygBreakdownCommand } from '../../../src/commands/billing/payg-breakdown.js';
import { applyExitOverride } from '../../../src/cli.js';
import { runCommand, type RunResult } from '../../helpers/run-command.js';

const { authenticated } = vi.hoisted(() => ({ authenticated: vi.fn() }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: authenticated }));
vi.mock('../../../src/config/manager.js', async () => {
  const { CONFIG_DEFAULTS } = await import('../../../src/config/schema.js');
  return { getEffectiveConfig: () => ({ ...CONFIG_DEFAULTS }) };
});
vi.mock('../../../src/services/index.js', () => ({ createServices: () => services }));

const nbid = '2688801000001';
const callFlatApi = vi.fn<(request: CallFlatApiOptions) => Promise<unknown>>();
const network = vi.fn(() => {
  throw new Error('Unexpected network access');
});
const api = { callFlatApi } as unknown as ApiClient;
let services: Pick<ServiceContainer, 'billingService'>;
const getClient = vi.fn(createClient);
function build(program: Command) {
  registerBillingPaygBreakdownCommand(program.command('billing'), getClient);
  applyExitOverride(program);
}
const run = (flags: string[] = []) =>
  runCommand(build, [
    'billing',
    'payg-breakdown',
    '--granularity',
    'day',
    '--from',
    '2026-11-01',
    '--to',
    '2026-11-05',
    ...flags,
    '--format',
    'json',
  ]);
type DayBreakdown = Omit<BillingPaygBreakdown, 'items'> & { items: BillingPaygDayItem[] };
function json(result: RunResult): DayBreakdown {
  expect(result.exitCode).toBeUndefined();
  expect(result.stderr).toBe('');
  return JSON.parse(result.stdout) as DayBreakdown;
}
function requests(action: string) {
  return callFlatApi.mock.calls
    .map(([request]) => request)
    .filter((request) => request.action === action);
}
const dimensions = [
  {
    flag: '--service',
    dimension: 'COMMODITY_CODE',
    parameter: 'CommodityCodes',
    a: 'service+A,part:1',
    b: 'service+B',
  },
  {
    flag: '--model',
    dimension: 'BASE_MODEL',
    parameter: 'BaseModels',
    a: 'model+A,part:1',
    b: 'model+B',
  },
  {
    flag: '--api-key-id',
    dimension: 'API_KEY_ID',
    parameter: 'ApiKeyIds',
    a: 'key+A,part:1',
    b: 'key+B',
  },
  {
    flag: '--fee-type',
    dimension: 'LINE_ITEM_CATEGORY',
    parameter: 'LineItemCategories',
    a: 'fee+A,part:1',
    b: 'fee+B',
  },
  {
    flag: '--production-step',
    dimension: 'MAAS_TYPE',
    parameter: 'MaasTypes',
    a: 'step+A,part:1',
    b: 'step+B',
  },
] as const;
const baseParams = {
  CurrentPage: 1,
  Nbid: nbid,
  ChargeTypes: ['postpaid'],
  Console: true,
  MaxResults: 20,
  Granularity: 'DAILY',
  SortName: 'BillingDate',
  SortOrder: 'DESC',
  StartBillingDate: '2026-11-01',
  EndBillingDate: '2026-11-05',
};
function bill(id = 'mock-bill-A', overrides: Record<string, unknown> = {}) {
  return {
    HashKey: id,
    BillingMonth: '2026-11',
    BillingDate: '2026-11-01',
    CommodityCode: 'service+A,part:1',
    CommodityName: 'Mock service display name',
    BaseModel: 'model+A,part:1',
    ModelName: 'Mock model display name',
    ApiKeyId: 'key+A,part:1',
    ApiKeyDescription: 'Mock API key description',
    WorkSpaceId: 'mock-workspace',
    WorkSpaceName: 'Mock workspace display name',
    LineItemCategory: 'LLM Token Consumption',
    MaasType: 'step+A,part:1',
    MaasTypeName: 'Mock step display name',
    Currency: 'USD',
    RequireAmount: '0',
    BillQuantity: '0',
    StepQuantityUnit: 'Per 1 token',
    ListPrice: '0',
    SavingPlanDeductListPrice: '0',
    PromotionAmount: '0',
    CouponAmount: '0',
    ...overrides,
  };
}
function mockApi(rows: Record<string, unknown>[] = [bill()]) {
  callFlatApi.mockImplementation(async ({ action, params }) => {
    if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: nbid } };
    if (action === 'MaasConsumeSummaryDimensionValues') {
      const entry = dimensions.find((item) => item.dimension === params?.DimField);
      if (!entry) throw new Error('Unexpected directory dimension');
      return {
        Data: [
          { Code: entry.a, Name: 'Mock available A' },
          { Code: entry.b, Name: 'Mock available B' },
        ],
      };
    }
    if (action === 'MaasListConsumeSummary') {
      const size = Number(params?.MaxResults);
      const current = Number(params?.CurrentPage);
      const offset = (current - 1) * size;
      const start = Math.floor((current - 1) / 5) * 5 * size;
      return {
        Data: rows.slice(offset, offset + size),
        TotalCount: rows.length,
        MaxResults: size,
        PrimaryKeys: rows
          .slice(start, start + 5 * size)
          .map((_, index) => `opaque-${start + index}`),
      };
    }
    throw new Error(`Unexpected API: ${action}`);
  });
}
function expectDirectory(dimension: string) {
  const selected = requests('MaasConsumeSummaryDimensionValues').filter(
    (request) => request.params?.DimField === dimension,
  );
  expect(selected).toHaveLength(1);
  expect(selected[0]).toMatchObject({ product: 'BssOpenAPI-V3' });
  expect(selected[0].params).toEqual({
    DimField: dimension,
    ChargeTypes: ['postpaid'],
    Nbid: nbid,
  });
}
function expectPublicBill(payload: DayBreakdown) {
  expect(payload).toMatchObject({
    period: { from: '2026-11-01', to: '2026-11-05' },
    collectionCompleteness: 'page',
    pagination: { page: 1, pageSize: 20, totalCount: 1, hasMore: false },
  });
  expect(payload.items).toHaveLength(1);
  expect(payload.items[0]).toMatchObject({
    billItemId: 'mock-bill-A',
    billDate: '2026-11-01',
    serviceName: 'Mock service display name',
    workspaceName: 'Mock workspace display name',
    apiKeyId: 'key+A,part:1',
    apiKeyDescription: 'Mock API key description',
    feeType: 'LLM Token Consumption',
    productionStepCode: 'step+A,part:1',
    productionSteps: 'Mock step display name',
    usageQuantity: '0',
    pretaxPayableAmount: '0.00',
    taxAmount: null,
    payableAmount: null,
  });
  expect(payload.items[0]).toMatchObject({
    currency: 'USD',
    pretaxPayableAmount: '0.00',
    taxAmount: null,
    payableAmount: null,
    listPrice: '0.00',
    subscriptionDeduction: '0.00',
    discountAmount: '0.00',
    couponAmount: '0.00',
  });
  expect(payload).not.toHaveProperty('totals');
  expect(payload).not.toHaveProperty('totalsScope');
  expect(payload).not.toHaveProperty('filters');
  expect(payload).not.toHaveProperty('workspaceId');
  expect(payload.items[0]).not.toHaveProperty('workspaceId');
  expect(payload).not.toHaveProperty('diagnostics');
}

beforeEach(() => {
  vi.clearAllMocks();
  callFlatApi.mockReset();
  authenticated.mockReset();
  authenticated.mockResolvedValue({});
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-05T08:00:00.000Z'));
  vi.stubGlobal('fetch', network);
  services = {
    billingService: new BillingService(
      api,
      {} as ConstructorParameters<typeof BillingService>[1],
      {} as ConstructorParameters<typeof BillingService>[2],
    ),
  };
  mockApi();
});
afterEach(() => {
  for (const [request] of callFlatApi.mock.calls)
    expect([
      'QueryAccountBaseInfoApi',
      'MaasConsumeSummaryDimensionValues',
      'MaasListConsumeSummary',
    ]).toContain(request.action);
  expect(network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Registered PAYG filters through the real billing service', () => {
  it.each(dimensions)(
    'sends one $flag code to $parameter and validates discovery filters',
    async ({ flag, dimension, parameter, a }) => {
      const payload = json(await run([flag, a]));
      expectPublicBill(payload);
      if (dimension !== 'API_KEY_ID') expectDirectory(dimension);
      expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
        'QueryAccountBaseInfoApi',
        ...(dimension === 'API_KEY_ID' ? [] : ['MaasConsumeSummaryDimensionValues']),
        'MaasListConsumeSummary',
      ]);
      expect(requests('MaasListConsumeSummary')[0].params).toEqual({
        ...baseParams,
        [parameter]: [a],
        ...(flag === '--service' ? { CommodityCodeFilter: 'IN' } : {}),
      });
      expect(requests('MaasListConsumeSummary')[0].params).not.toHaveProperty('ModelNames');
      expect(authenticated).toHaveBeenCalledOnce();
      expect(getClient).toHaveBeenCalledOnce();
    },
  );

  it('sends --workspace-id as WorkSpaceIds without looking up any directory', async () => {
    const payload = json(await run(['--workspace-id', 'mock-workspace']));
    expectPublicBill(payload);
    expect(requests('MaasListConsumeSummary')[0].params).toEqual({
      ...baseParams,
      WorkSpaceIds: ['mock-workspace'],
    });
    expect(callFlatApi.mock.calls.map(([request]) => request.action)).toEqual([
      'QueryAccountBaseInfoApi',
      'MaasListConsumeSummary',
    ]);
  });

  it('deduplicates A B A for all five dimensions and keeps cross-dimension AND', async () => {
    mockApi([
      bill(),
      bill('mock-bill-B', {
        CommodityCode: 'service+B',
        BaseModel: 'model+B',
        ApiKeyId: 'key+B',
        MaasType: 'step+B',
        RequireAmount: null,
      }),
    ]);
    const flags = dimensions.flatMap(({ flag, a, b }) => [flag, a, flag, b, flag, a]);
    const payload = json(await run([...flags, '--workspace-id', 'mock-workspace']));
    expect(requests('MaasListConsumeSummary')).toHaveLength(1);
    expect(requests('MaasListConsumeSummary')[0].params).toEqual({
      ...baseParams,
      CommodityCodes: ['service+A,part:1', 'service+B'],
      CommodityCodeFilter: 'IN',
      BaseModels: ['model+A,part:1', 'model+B'],
      ApiKeyIds: ['key+A,part:1', 'key+B'],
      LineItemCategories: ['fee+A,part:1', 'fee+B'],
      MaasTypes: ['step+A,part:1', 'step+B'],
      WorkSpaceIds: ['mock-workspace'],
    });
    expect(requests('MaasConsumeSummaryDimensionValues')).toHaveLength(4);
    for (const { dimension } of dimensions.filter(({ dimension }) => dimension !== 'API_KEY_ID'))
      expectDirectory(dimension);
    const calls = callFlatApi.mock.calls.map(([request]) => request);
    expect(calls[0].action).toBe('QueryAccountBaseInfoApi');
    expect(calls[5].action).toBe('MaasListConsumeSummary');
    expect(new Set(calls.map((request) => request.signal)).size).toBe(1);
    expect(payload.pagination).toEqual({ page: 1, pageSize: 20, totalCount: 2, hasMore: false });
    expect(payload.items).toHaveLength(2);
    expect(payload.items[0]).toMatchObject({
      billItemId: 'mock-bill-A',
      apiKeyId: 'key+A,part:1',
      productionStepCode: 'step+A,part:1',
      pretaxPayableAmount: '0.00',
      taxAmount: null,
      payableAmount: null,
    });
    expect(payload.items[1]).toMatchObject({
      billItemId: 'mock-bill-B',
      apiKeyId: 'key+B',
      productionStepCode: 'step+B',
      pretaxPayableAmount: null,
      taxAmount: null,
      payableAmount: null,
    });
    expect(payload.diagnostics).toEqual([
      expect.objectContaining({
        errorCode: 'INCOMPLETE_AMOUNT',
        errorMessage: 'Bill item amount is unavailable.',
      }),
    ]);
    expect(payload).not.toHaveProperty('filters');
    expect(payload).not.toHaveProperty('workspaceId');
  });

  it('rejects a returned row escaping one dimension instead of accepting a cross-dimension OR', async () => {
    mockApi([bill('mock-escaped-bill', { MaasType: 'unlisted-step' })]);
    const flags = dimensions.flatMap(({ flag, a }) => [flag, a]);
    const result = await run(flags);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: 'PROTOCOL_ERROR', exit_code: 1 },
    });
    for (const { dimension } of dimensions.filter(({ dimension }) => dimension !== 'API_KEY_ID'))
      expectDirectory(dimension);
    expect(requests('MaasListConsumeSummary')).toHaveLength(1);
    expect(requests('MaasListConsumeSummary')[0].params).toEqual({
      ...baseParams,
      CommodityCodes: ['service+A,part:1'],
      CommodityCodeFilter: 'IN',
      BaseModels: ['model+A,part:1'],
      ApiKeyIds: ['key+A,part:1'],
      LineItemCategories: ['fee+A,part:1'],
      MaasTypes: ['step+A,part:1'],
    });
  });

  it('rejects an invalid model after identity and selected directories, without sending a bill request', async () => {
    const result = await run([
      '--service',
      'service+A,part:1',
      '--model',
      'not-listed',
      '--workspace-id',
      'mock-workspace',
    ]);
    expect(result.exitCode).toBe(4);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: {
        code: 'INVALID_ARGUMENT',
        exit_code: 4,
        hint: expect.stringContaining('model+A,part:1'),
      },
    });
    expect(result.stderr).toContain('Mock available A');
    expect(authenticated).toHaveBeenCalledOnce();
    expectDirectory('COMMODITY_CODE');
    expectDirectory('BASE_MODEL');
    expect(requests('MaasConsumeSummaryDimensionValues')).toHaveLength(2);
    expect(requests('MaasListConsumeSummary')).toEqual([]);
    expect(requests('QueryAccountBaseInfoApi')).toHaveLength(1);
    expect(callFlatApi).toHaveBeenCalledTimes(3);
  });

  it('publishes the international BaseModel identity instead of a custom ModelName', async () => {
    const payload = json(await run(['--model', 'model+A,part:1']));
    expectPublicBill(payload);
    expectDirectory('BASE_MODEL');
    expect(requests('MaasListConsumeSummary')[0].params).toEqual({
      ...baseParams,
      BaseModels: ['model+A,part:1'],
    });
    expect(payload.items[0].model).toBe('model+A,part:1');
  });

  it.each([...dimensions.map(({ flag }) => flag), '--workspace-id'])(
    'rejects empty %s before authentication or any API dispatch',
    async (flag) => {
      const result = await run([flag, '']);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr)).toMatchObject({
        error: { code: 'INVALID_ARGUMENT', exit_code: 4 },
      });
      expect(authenticated).not.toHaveBeenCalled();
      expect(getClient).not.toHaveBeenCalled();
      expect(callFlatApi).not.toHaveBeenCalled();
    },
  );
});
