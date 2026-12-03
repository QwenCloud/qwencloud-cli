import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps, ReactElement } from 'react';
import type { ApiClient } from '../../../src/api/api-client.js';
import type { CliFacade } from '../../../src/api/client.js';
import { applyExitOverride } from '../../../src/cli.js';
import { registerBillingOverviewCommand } from '../../../src/commands/billing/overview.js';
import { registerBillingTotalDueCommand } from '../../../src/commands/billing/total-due.js';
import { registerBillingPaygBreakdownCommand } from '../../../src/commands/billing/payg-breakdown.js';
import { billingSummaryAction } from '../../../src/commands/billing/summary.js';
import { billingBreakdownAction } from '../../../src/commands/billing/breakdown.js';
import type {
  BillingOverview,
  BillingOverviewOptions,
  BillingTotalDue,
} from '../../../src/types/billing-account.js';
import { getBillingOverview } from '../../../src/services/billing-account.js';
import { getPaygBreakdown } from '../../../src/services/billing-payg-service.js';
import type { BillingPaygBreakdown, BillingPaygOptions } from '../../../src/types/billing-payg.js';
import type { InteractiveTable } from '../../../src/ui/InteractiveTable.js';
import type { BillingPaygBreakdownViewModel } from '../../../src/view-models/billing/payg-breakdown.js';
import type { buildBillingOverviewViewModel } from '../../../src/view-models/billing/overview.js';
import { CliError } from '../../../src/utils/errors.js';
import { runCommand } from '../../helpers/run-command.js';

const { authenticated, renderInteractiveSink, renderWithInkSink } = vi.hoisted(() => ({
  authenticated: vi.fn(() => ({})),
  renderInteractiveSink:
    vi.fn<(element: ReactElement<ComponentProps<typeof InteractiveTable>>) => Promise<void>>(),
  renderWithInkSink:
    vi.fn<(element: ReactElement<{ vm: BillingPaygBreakdownViewModel }>) => void>(),
}));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: authenticated }));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, request: () => Promise<unknown>) => request(),
}));
vi.mock('../../../src/ui/render.js', () => ({
  renderWithInk: renderWithInkSink,
  renderInteractive: renderInteractiveSink,
  renderWithInkSync: vi.fn(),
}));

const overview: BillingOverview = {
  period: { from: '2026-11', to: '2026-11' },
  cycles: [
    {
      billingMonth: '2026-11',
      currency: 'USD',
      paygAmount: '1.10',
      subscriptionAmount: '2.20',
      totalAmount: '3.30',
      pretaxPayableAmount: '3.00',
      taxAmount: '0.30',
    },
  ],
};
const due: BillingTotalDue = { balances: [{ currency: 'USD', unpaidAmount: '0.00' }] };
const payg: BillingPaygBreakdown = {
  period: { from: '2026-11-01', to: '2026-11-05' },
  items: [],
  pagination: { page: 1, pageSize: 20, totalCount: 0, hasMore: false },
  collectionCompleteness: 'complete',
};
const queries = {
  getBillingOverview: vi.fn(),
  getBillingTotalDue: vi.fn(),
  getBillingPaygBreakdown: vi.fn(),
  getSettleBillSummary: vi.fn(),
  getConsumeBreakdown: vi.fn(),
  getConsumeBreakdownByPeriods: vi.fn(),
};
const getClient = vi.fn(async () => queries as unknown as CliFacade);

function realPaygApi() {
  const firstId = 'mock-full-bill-id-first-12345678901234567890';
  const secondId = 'mock-full-bill-id-second-12345678901234567890';
  const callFlatApi = vi.fn(
    async ({ action, params }: { action: string; params?: Record<string, unknown> }) => {
      if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: '2688801000001' } };
      const rows = [
        {
          HashKey: firstId,
          BillingMonth: '2026-11',
          BillingDate: '2026-11-01',
          BaseModel: 'qwen-plus',
          ModelName: 'Mock custom model',
          LineItemCategory: 'LLM Token Consumption',
          BillQuantity: '100',
          StepQuantityUnit: 'Per 1 token',
          Currency: 'USD',
          RequireAmount: '0.10',
        },
        {
          HashKey: secondId,
          BillingMonth: '2026-11',
          BillingDate: '2026-11-01',
          BaseModel: 'qwen-plus',
          ModelName: 'Mock custom model',
          LineItemCategory: 'LLM Token Consumption',
          BillQuantity: '200',
          StepQuantityUnit: 'Per 1 token',
          Currency: 'USD',
          RequireAmount: '0.20',
        },
      ];
      const size = Number(params?.MaxResults);
      const current = Number(params?.CurrentPage);
      const offset = (current - 1) * size;
      const start = Math.floor((current - 1) / 5) * 5 * size;
      return {
        Data: rows.slice(offset, offset + size),
        TotalCount: 2,
        MaxResults: size,
        PrimaryKeys: rows
          .slice(start, start + 5 * size)
          .map((_, index) => `opaque-${start + index}`),
      };
    },
  );
  return { api: { callFlatApi } as unknown as ApiClient, callFlatApi, firstId, secondId };
}

function realOverviewApi(subscription: unknown = { Data: [] }, scope = 'prepaid') {
  const row = {
    BillingCycle: '202611',
    Currency: 'USD',
    TotalPricePostTaxFee: '10.00',
    TotalPriceSettleFee: '9.00',
    TotalPriceTaxFee: '1.00',
  };
  const callFlatApi = vi.fn(
    async ({ action, params }: { action: string; params?: Record<string, unknown> }) => {
      if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: '2688801000001' } };
      if (params?.ChargeType === scope) return subscription;
      return { Data: [row] };
    },
  );
  return { api: { callFlatApi } as unknown as ApiClient, callFlatApi };
}

function setTty(stdout: boolean, stdin = stdout): () => void {
  const stdoutTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const stdinTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdout, 'isTTY', { value: stdout, configurable: true });
  Object.defineProperty(process.stdin, 'isTTY', { value: stdin, configurable: true });
  return () => {
    if (stdoutTty) Object.defineProperty(process.stdout, 'isTTY', stdoutTty);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    if (stdinTty) Object.defineProperty(process.stdin, 'isTTY', stdinTty);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
  };
}

function build(program: import('commander').Command) {
  const parent = program.command('billing');
  registerBillingOverviewCommand(parent, getClient);
  registerBillingTotalDueCommand(parent, getClient);
  registerBillingPaygBreakdownCommand(parent, getClient);
  const summary = parent
    .command('summary')
    .option('--from <month>')
    .option('--to <month>')
    .option('--charge-type <type>');
  summary.action(billingSummaryAction(summary, getClient));
  const breakdown = parent
    .command('breakdown')
    .option('--from <date>')
    .option('--to <date>')
    .option('--group-by <field>')
    .option('--charge-type <type>')
    .option('--top <number>')
    .option('--granularity <unit>');
  breakdown.action(billingBreakdownAction(breakdown, getClient));
  applyExitOverride(program);
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-05T08:00:00Z'));
  vi.clearAllMocks();
  queries.getBillingOverview.mockResolvedValue(overview);
  queries.getBillingTotalDue.mockResolvedValue(due);
  queries.getBillingPaygBreakdown.mockImplementation(async (options: BillingPaygOptions) =>
    options.granularity === 'day'
      ? {
          period: payg.period,
          items: [],
          pagination: payg.pagination,
          collectionCompleteness: 'page',
        }
      : payg,
  );
  renderInteractiveSink.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('International billing command contracts', () => {
  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['text', 'table', 'json'].flatMap((format) =>
        [
          { failed: true, Data: [] },
          { Code: 'ServiceUnavailable', Data: [] },
          { failed: true, Code: 'OPENAPI_NO_DATA', Data: [] },
        ].map((response) => ({ chargeType, format, response })),
      ),
    ),
  )(
    'keeps $chargeType amounts unknown and shows a failure hint in $format after an empty failure response %#',
    async ({ chargeType, format, response }) => {
      const { api, callFlatApi } = realOverviewApi(
        response,
        chargeType === 'payg' ? 'postpaid' : 'prepaid',
      );
      queries.getBillingOverview.mockImplementation((options: BillingOverviewOptions) =>
        getBillingOverview(api, options),
      );
      const result = await runCommand(build, ['billing', 'overview', '--format', format]);
      expect(result.exitCode).toBeUndefined();
      if (format === 'json') {
        const published = JSON.parse(result.stdout);
        expect(published.cycles).toEqual([
          {
            billingMonth: '2026-11',
            currency: 'USD',
            paygAmount: chargeType === 'payg' ? null : '10.00',
            subscriptionAmount: chargeType === 'subscription' ? null : '10.00',
            totalAmount: '10.00',
            pretaxPayableAmount: '9.00',
            taxAmount: '1.00',
          },
        ]);
        expect(published.diagnostics).toEqual(
          expect.arrayContaining([expect.objectContaining({ errorCode: 'PROTOCOL_ERROR' })]),
        );
        expect(published).not.toHaveProperty('displayDiagnostics');
      } else if (format === 'text') {
        const line = result.stdout.split('\n').find((text) => text.trim().startsWith('2026-11'));
        expect(line?.split('│').map((cell) => cell.trim())).toEqual([
          '2026-11',
          chargeType === 'payg' ? '—' : '10.00',
          chargeType === 'subscription' ? '—' : '10.00',
          '10.00',
          '9.00',
          '1.00',
          'USD',
        ]);
        expect(result.stdout).toMatch(/failed|could not/i);
        expect(result.stdout).not.toContain('\u001b');
      } else {
        const rendered = renderWithInkSink.mock.calls[0]![0] as unknown as ReactElement<{
          vm: ReturnType<typeof buildBillingOverviewViewModel>;
        }>;
        expect(rendered.props.vm.rows[0]?.[rendered.props.vm.headers.indexOf('PAYG')]).toBe(
          chargeType === 'payg' ? '—' : '10.00',
        );
        expect(rendered.props.vm.rows[0]?.[rendered.props.vm.headers.indexOf('Subscription')]).toBe(
          chargeType === 'subscription' ? '—' : '10.00',
        );
        expect(rendered.props.vm.notes).toEqual(
          expect.arrayContaining([expect.stringMatching(/failed|could not/i)]),
        );
      }
      expect(callFlatApi).toHaveBeenCalledTimes(4);
    },
  );

  it.each(
    (['payg', 'subscription'] as const).flatMap((chargeType) =>
      ['text', 'table', 'json'].map((format) => ({ chargeType, format })),
    ),
  )(
    'exits nonzero in $format when only $chargeType is selected and its response is an empty failure',
    async ({ chargeType, format }) => {
      const { api, callFlatApi } = realOverviewApi(
        { failed: true, Data: [] },
        chargeType === 'payg' ? 'postpaid' : 'prepaid',
      );
      queries.getBillingOverview.mockImplementation((options: BillingOverviewOptions) =>
        getBillingOverview(api, options),
      );
      const result = await runCommand(build, [
        'billing',
        'overview',
        '--charge-type',
        chargeType,
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(1);
      expect(renderWithInkSink).not.toHaveBeenCalled();
      expect(callFlatApi).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['text', 'table'] as const)(
    'shows an existing-month confirmed empty subscription as zero in %s output',
    async (format) => {
      const { api, callFlatApi } = realOverviewApi();
      queries.getBillingOverview.mockImplementation((options: BillingOverviewOptions) =>
        getBillingOverview(api, options),
      );
      const result = await runCommand(build, ['billing', 'overview', '--format', format]);
      expect(result.exitCode).toBeUndefined();
      expect(callFlatApi).toHaveBeenCalledTimes(4);
      if (format === 'text') {
        const row = result.stdout
          .split('\n')
          .find((line) => line.trim().startsWith('2026-11') && line.includes('USD'));
        expect(row?.split('│').map((cell) => cell.trim())).toEqual([
          '2026-11',
          '10.00',
          '0.00',
          '10.00',
          '9.00',
          '1.00',
          'USD',
        ]);
        expect(result.stdout).not.toContain('Some billed amounts could not be verified.');
      } else {
        const rendered = renderWithInkSink.mock.calls[0]![0] as unknown as ReactElement<{
          vm: ReturnType<typeof buildBillingOverviewViewModel>;
        }>;
        expect(rendered.props.vm.rows[0]?.[rendered.props.vm.headers.indexOf('Subscription')]).toBe(
          '0.00',
        );
        expect(rendered.props.vm.notes.join(' ')).not.toContain(
          'Some billed amounts could not be verified.',
        );
      }
      expect(result.stderr).toBe('');
    },
  );

  it('keeps confirmed-empty JSON amounts, taxes and diagnostics compatible without internal metadata', async () => {
    const { api } = realOverviewApi();
    queries.getBillingOverview.mockImplementation((options: BillingOverviewOptions) =>
      getBillingOverview(api, options),
    );
    const result = await runCommand(build, ['billing', 'overview', '--format', 'json']);
    expect(JSON.parse(result.stdout)).toEqual({
      period: { from: '2026-11', to: '2026-11' },
      chargeType: 'all',
      cycles: [
        {
          billingMonth: '2026-11',
          currency: 'USD',
          paygAmount: '10.00',
          subscriptionAmount: null,
          totalAmount: '10.00',
          pretaxPayableAmount: '9.00',
          taxAmount: '1.00',
        },
      ],
      diagnostics: [
        {
          api: 'ListSettleBillTotalSummary',
          errorCode: 'INCOMPLETE_AMOUNT',
          errorMessage: 'The subscriptionAmount summary row for 2026-11 USD is missing.',
        },
      ],
    });
    expect(result.stderr).toBe('');
  });

  it.each([
    { chargeType: 'payg', amountField: 'paygAmount', backendChargeType: 'postpaid' },
    { chargeType: 'subscription', amountField: 'subscriptionAmount', backendChargeType: 'prepaid' },
  ])(
    'publishes only the selected $chargeType amount and taxes from one scope query',
    async ({ chargeType, amountField, backendChargeType }) => {
      const { api, callFlatApi } = realOverviewApi({
        Data: [
          {
            BillingCycle: '202611',
            Currency: 'USD',
            TotalPricePostTaxFee: '10.00',
            TotalPriceSettleFee: '9.00',
            TotalPriceTaxFee: '1.00',
          },
        ],
      });
      queries.getBillingOverview.mockImplementation((options: BillingOverviewOptions) =>
        getBillingOverview(api, options),
      );
      const result = await runCommand(build, [
        'billing',
        'overview',
        '--charge-type',
        chargeType,
        '--format',
        'json',
      ]);
      expect(JSON.parse(result.stdout)).toEqual({
        period: { from: '2026-11', to: '2026-11' },
        chargeType,
        cycles: [
          {
            billingMonth: '2026-11',
            currency: 'USD',
            [amountField]: '10.00',
            pretaxPayableAmount: '9.00',
            taxAmount: '1.00',
          },
        ],
      });
      expect(callFlatApi).toHaveBeenCalledTimes(2);
      expect(callFlatApi.mock.calls[1]![0].params?.ChargeType).toBe(backendChargeType);
      expect(result.stderr).toBe('');
    },
  );

  it('registers help without authentication or client creation', async () => {
    await runCommand(build, ['billing', 'overview', '--help']);
    await runCommand(build, ['billing', 'total-due', '--help']);
    await runCommand(build, ['billing', 'payg-breakdown', '--help']);
    expect(authenticated).not.toHaveBeenCalled();
    expect(getClient).not.toHaveBeenCalled();
  });
  it('defaults overview to the current UTC month and all-charge presentation', async () => {
    const result = await runCommand(build, ['billing', 'overview', '--format', 'json']);
    expect(queries.getBillingOverview).toHaveBeenCalledTimes(1);
    expect(queries.getBillingOverview.mock.calls[0]![0]).toMatchObject({
      from: '2026-11',
      to: '2026-11',
      chargeType: 'all',
    });
    expect(JSON.parse(result.stdout)).toEqual({ ...overview, chargeType: 'all' });
    expect(result.stderr).toBe('');
  });
  it('publishes one unchanged balance object with no synthetic snapshot timestamp', async () => {
    const result = await runCommand(build, ['billing', 'total-due', '--format', 'json']);
    expect(JSON.parse(result.stdout)).toEqual(due);
    expect(JSON.parse(result.stdout)).not.toHaveProperty('asOf');
  });
  it('defaults daily detail to the current UTC month before querying', async () => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'day',

      '--format',
      'json',
    ]);
    expect(queries.getBillingPaygBreakdown.mock.calls[0]![0]).toMatchObject({
      granularity: 'day',
      from: '2026-11-01',
      to: '2026-11-05',
      page: 1,
      pageSize: 20,
    });
    expect(JSON.parse(result.stdout)).toEqual({
      period: payg.period,
      items: [],
      pagination: payg.pagination,
      collectionCompleteness: 'page',
    });
    expect(JSON.parse(result.stdout)).not.toHaveProperty('totals');
  });
  it('uses one command state for on-demand TTY pages without global daily totals', async () => {
    const restoreTty = setTty(true);
    const originalSize = [
      Object.getOwnPropertyDescriptor(process.stdout, 'columns'),
      Object.getOwnPropertyDescriptor(process.stdout, 'rows'),
    ];
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 200 });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 36 });
    const { api, callFlatApi, firstId, secondId } = realPaygApi();
    let snapshot: BillingPaygBreakdown | undefined;
    let secondPage: Record<string, string>[] | undefined;
    let firstPage: Record<string, string>[] | undefined;
    let contextBefore: string[] | undefined;
    let footerTotalsBefore: string[] | undefined;
    const context = (
      props: ComponentProps<typeof InteractiveTable>,
      rows: Record<string, string>[],
    ) =>
      props.renderPageLines!(rows, 3000)!.filter((line) =>
        /^(Period:|Filters:|Filtered totals|Total — PRICE BREAKDOWN|List Price|Subscription Deduction|Discount Amount|Coupon Amount|Pretax|Tax|Payable)/.test(
          line,
        ),
      );
    queries.getBillingPaygBreakdown.mockImplementation(async (options: BillingPaygOptions) => {
      snapshot = await getPaygBreakdown(api, options);
      return snapshot;
    });
    renderInteractiveSink.mockImplementation(async (element) => {
      expect(snapshot).not.toHaveProperty('totals');
      expect(snapshot).not.toHaveProperty('totalsScope');
      contextBefore = context(element.props, element.props.initialRows!);
      footerTotalsBefore = element.props.footerTotals!(1, 3000);
      expect(contextBefore.join(' ')).not.toContain('PRICE BREAKDOWN');
      secondPage = await element.props.loadPage(2);
      expect(snapshot).not.toHaveProperty('totals');
      expect(context(element.props, secondPage)).toEqual(contextBefore);
      expect(element.props.footerTotals!(2, 3000)).toEqual(footerTotalsBefore);
      firstPage = await element.props.loadPage(1);
      expect(snapshot).not.toHaveProperty('totals');
      expect(context(element.props, firstPage)).toEqual(contextBefore);
      expect(element.props.footerTotals!(1, 3000)).toEqual(footerTotalsBefore);
    });
    try {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'day',

        '--from',
        '2026-11-01',
        '--to',
        '2026-11-05',
        '--page-size',
        '1',
        '--format',
        'table',
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(renderInteractiveSink).toHaveBeenCalledTimes(1);
      const props = renderInteractiveSink.mock.calls[0]![0].props;
      expect(props.totalItems).toBe(2);
      expect(props.perPage).toBe(1);
      expect(props.initialRows).toEqual([
        expect.objectContaining({ '0': '2026-11-01', '5': '100 Per 1 token', '6': '0.10 USD' }),
      ]);
      expect(snapshot!.items).toEqual([expect.objectContaining({ billItemId: firstId })]);
      expect(snapshot?.collectionCompleteness).toBe('page');
      expect(footerTotalsBefore?.join(' ')).not.toContain('PRICE BREAKDOWN');
      expect(footerTotalsBefore?.join(' ')).not.toContain('0.30');
      expect(footerTotalsBefore?.join(' ')).not.toContain('Total');

      expect(secondPage).toEqual([
        expect.objectContaining({ '0': '2026-11-01', '5': '200 Per 1 token', '6': '0.20 USD' }),
      ]);
      expect(firstPage).toEqual([
        expect.objectContaining({ '0': '2026-11-01', '5': '100 Per 1 token', '6': '0.10 USD' }),
      ]);
      const renderedRows = JSON.stringify([props.initialRows, secondPage, firstPage]);
      expect(renderedRows).not.toContain(firstId);
      expect(renderedRows).not.toContain(secondId);
      expect(snapshot).not.toHaveProperty('totals');
      expect(context(props, firstPage!)).toEqual(contextBefore);
      expect(queries.getBillingPaygBreakdown).toHaveBeenCalledTimes(1);
      expect(callFlatApi).toHaveBeenCalledTimes(3);
    } finally {
      for (const [index, name] of ['columns', 'rows'].entries()) {
        const descriptor = originalSize[index];
        if (descriptor) Object.defineProperty(process.stdout, name, descriptor);
        else Reflect.deleteProperty(process.stdout, name);
      }
      restoreTty();
    }
  });

  it.each([
    { stdout: false, stdin: false },
    { stdout: true, stdin: false },
    { stdout: false, stdin: true },
  ])(
    'keeps PAYG tables static when either stream lacks a TTY: $stdout/$stdin',
    async ({ stdout, stdin }) => {
      const restoreTty = setTty(stdout, stdin);
      const { api, callFlatApi, firstId, secondId } = realPaygApi();
      const stdinOn = vi.spyOn(process.stdin, 'on').mockImplementation(() => {
        throw new Error('Static billing output must not read stdin');
      });
      const stdinResume = vi.spyOn(process.stdin, 'resume').mockImplementation(() => {
        throw new Error('Static billing output must not resume stdin');
      });
      queries.getBillingPaygBreakdown.mockImplementation((options: BillingPaygOptions) =>
        getPaygBreakdown(api, options),
      );
      try {
        const result = await runCommand(build, [
          'billing',
          'payg-breakdown',
          '--granularity',
          'day',

          '--from',
          '2026-11-01',
          '--to',
          '2026-11-05',
          '--page-size',
          '1',
          '--format',
          'table',
        ]);
        expect(result.exitCode).toBeUndefined();
        expect(renderWithInkSink).toHaveBeenCalledTimes(1);
        const rendered = renderWithInkSink.mock.calls[0]![0].props.vm;
        expect(rendered.data.items).toEqual([expect.objectContaining({ billItemId: firstId })]);
        expect(JSON.stringify(rendered.rows)).not.toContain(secondId);
        expect(rendered.data).not.toHaveProperty('totals');
        expect(rendered.data).not.toHaveProperty('totalsScope');
        expect(rendered.data.collectionCompleteness).toBe('page');
        expect(rendered).not.toHaveProperty('totals');
        expect(JSON.stringify(rendered.rows)).toContain('0.10 USD');
        expect(renderInteractiveSink).not.toHaveBeenCalled();
        expect(stdinOn).not.toHaveBeenCalled();
        expect(stdinResume).not.toHaveBeenCalled();
        expect(queries.getBillingPaygBreakdown).toHaveBeenCalledTimes(1);
        expect(callFlatApi).toHaveBeenCalledTimes(2);
      } finally {
        stdinOn.mockRestore();
        stdinResume.mockRestore();
        restoreTty();
      }
    },
  );
  it.each([
    ['overview', '--charge-type', 'invalid'],
    ['overview', '--from', '2026-13'],
    ['overview', '--charge-type'],
    ['payg-breakdown', '--granularity', 'month', '--workspace-id', 'mock-workspace'],
    ['payg-breakdown', '--granularity'],
  ])('rejects invalid or incomplete new flags before authentication %j', async (...args) => {
    const result = await runCommand(build, ['billing', ...args, '--format', 'json']);
    expect(result.exitCode).toBe(4);
    expect(authenticated).not.toHaveBeenCalled();
    expect(getClient).not.toHaveBeenCalled();
    expect(queries.getBillingOverview).not.toHaveBeenCalled();
    expect(queries.getBillingPaygBreakdown).not.toHaveBeenCalled();
  });
  it('adds the successful summary deprecation note within the original JSON object', async () => {
    const legacy = {
      period: { from: '2026-11', to: '2026-11' },
      chargeType: 'all',
      currency: 'USD',
      cycles: [
        { billingCycle: '2026-11', pretaxAmount: '1.00', tax: '0.20', aftertaxAmount: '1.20' },
      ],
      totals: { pretaxAmount: '1.00', tax: '0.20', aftertaxAmount: '1.20' },
    };
    queries.getSettleBillSummary.mockResolvedValue(legacy);
    const result = await runCommand(build, ['billing', 'summary', '--format', 'json']);
    const json = JSON.parse(result.stdout);
    const { note, ...original } = json;
    expect(original).toEqual(legacy);
    expect(json.note).toContain('billing overview');
    expect(json).not.toHaveProperty('data');
    expect(result.stderr).toBe('');
  });
  it('retains a single legacy breakdown object and adds its migration note', async () => {
    queries.getConsumeBreakdownByPeriods.mockResolvedValue({
      groupBy: 'model',
      dateRange: { from: '2026-11-01', to: '2026-11-05' },
      granularity: 'day',
      chargeType: 'all',
      slices: [],
      currency: 'USD',
    });
    const legacy = {
      groupBy: 'model',
      period: { from: '2026-11-01', to: '2026-11-05' },
      chargeType: 'all',
      rows: [
        { groupKey: 'qwen-plus', groupLabel: 'Qwen Plus', amount: '1.20' },
        { groupKey: '__tax__', groupLabel: 'Tax', amount: '0.20' },
      ],
      totalRows: 1,
      totalAmount: '1.40',
      currency: 'USD',
    };
    queries.getConsumeBreakdown.mockResolvedValue(legacy);
    const result = await runCommand(build, [
      'billing',
      'breakdown',
      '--from',
      '2026-11-01',
      '--to',
      '2026-11-05',
      '--format',
      'json',
    ]);
    const json = JSON.parse(result.stdout);
    const { note, ...original } = json;
    expect(original).toEqual(legacy);
    expect(json.note).toContain('billing payg-breakdown');
    expect(json).not.toHaveProperty('data');
    expect(result.stderr).toBe('');
  });

  it('keeps failed legacy commands on the old error channel without a success note', async () => {
    queries.getSettleBillSummary.mockRejectedValue(
      new CliError({ code: 'NETWORK_ERROR', message: 'Mock transport failure', exitCode: 3 }),
    );
    const result = await runCommand(build, ['billing', 'summary', '--format', 'json']);
    expect(result.exitCode).toBe(3);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'NETWORK_ERROR', message: 'Mock transport failure', exit_code: 3 },
    });
    expect(result.stderr).not.toContain('note');
  });

  it('emits exactly one human deprecation reminder per execution', async () => {
    queries.getSettleBillSummary.mockResolvedValue({
      period: { from: '2026-11', to: '2026-11' },
      chargeType: 'all',
      currency: 'USD',
      cycles: [],
      totals: { pretaxAmount: '0', tax: '0', aftertaxAmount: '0' },
    });
    const first = await runCommand(build, ['billing', 'summary', '--format', 'text']);
    const second = await runCommand(build, ['billing', 'summary', '--format', 'text']);
    expect(first.stderr.match(/deprecated/gi)).toHaveLength(1);
    expect(second.stderr.match(/deprecated/gi)).toHaveLength(1);
  });
});
