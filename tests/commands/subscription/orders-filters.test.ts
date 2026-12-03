import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import type React from 'react';
import type { ApiClient } from '../../../src/api/api-client.js';
import type { CliFacade } from '../../../src/api/client.js';
import type { ListOrdersOptions } from '../../../src/types/subscription.js';
import { querySubscriptionOrders } from '../../../src/services/subscription-orders.js';
import { GatewayBusinessError } from '../../../src/api/request-adapter.js';
import type { InteractiveTable } from '../../../src/ui/InteractiveTable.js';
import { renderInteractive, renderWithInk } from '../../../src/ui/render.js';
import { applyExitOverride } from '../../../src/cli.js';
import { registerSubscriptionOrdersCommand } from '../../../src/commands/subscription/orders.js';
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
const listSubscriptionOrders = vi.fn();
const getClient = vi.fn(async () => ({ listSubscriptionOrders }) as unknown as CliFacade);
const stdinTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const stdoutTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
function build(program: import('commander').Command) {
  registerSubscriptionOrdersCommand(program.command('subscription'), getClient);
  applyExitOverride(program);
}
beforeEach(() => {
  vi.clearAllMocks();
  listSubscriptionOrders.mockResolvedValue({
    orders: [],
    pagination: { page: 1, pageSize: 20, total: 0, totalCount: 0, hasMore: false },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (stdinTty) Object.defineProperty(process.stdin, 'isTTY', stdinTty);
  else Reflect.deleteProperty(process.stdin, 'isTTY');
  if (stdoutTty) Object.defineProperty(process.stdout, 'isTTY', stdoutTty);
  else Reflect.deleteProperty(process.stdout, 'isTTY');
});

describe('Subscription order interactive sessions', () => {
  it('rejects refund plus paid before authentication and accepts refund alone', async () => {
    const invalid = await runCommand(build, [
      'subscription',
      'orders',
      '--type',
      'refund',
      '--payment-status',
      'paid',
      '--format',
      'json',
    ]);
    expect(invalid.exitCode).toBe(4);
    expect(authenticated).not.toHaveBeenCalled();
    expect(listSubscriptionOrders).not.toHaveBeenCalled();
    const valid = await runCommand(build, [
      'subscription',
      'orders',
      '--type',
      'refund',
      '--format',
      'json',
    ]);
    expect(valid.exitCode).toBeUndefined();
    expect(listSubscriptionOrders).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'refund' }),
    );
  });
  type Props = React.ComponentProps<typeof InteractiveTable>;
  function tty(stdin: boolean) {
    Object.defineProperty(process.stdin, 'isTTY', { value: stdin, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  }

  it('gives each page fresh detail and request budgets after a sixty-second table pause', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T08:00:00Z'));
    tty(true);
    const signals = new Set<AbortSignal>();
    const callFlatApi = vi.fn(
      async (request: {
        action: string;
        params?: Record<string, unknown>;
        signal?: AbortSignal;
      }) => {
        if (request.signal) signals.add(request.signal);
        if (request.action === 'QueryAccountBaseInfoApi')
          return { Data: { NbId: '2688801000001' } };
        if (request.action === 'QueryOrderList') {
          const page = Number(request.params?.CurrentPage);
          return {
            Data: Array.from({ length: 100 }, (_, index) => ({
              OrderId: `mock-page-${page}-order-${index}`,
              OrderType: 'BUY',
              OrderStatus: 'PAID',
              GmtCreate: Date.parse('2026-11-05T07:00:00Z'),
              CommodityCode: 'sfm_tokenplansolo_public_intl',
              PayAmount: '1.00',
              Currency: 'USD',
            })),
            TotalCount: 200,
            CurrentPage: page,
            PageSize: 100,
          };
        }
        return {
          Data: {
            OrderId: request.params?.OrderId,
            FeaturesMap: { TOKEN_PLAN_PRICE_CYCLE: 'MONTH' },
          },
        };
      },
    );
    const api = { callFlatApi } as unknown as ApiClient;
    listSubscriptionOrders.mockImplementation(async (options: ListOrdersOptions) => {
      const result = await querySubscriptionOrders(api, options);
      expect(result.orders).toHaveLength(100);
      expect(result.orders.every((order) => order.billingTerm === 'monthly')).toBe(true);
      expect(result.diagnostics ?? []).not.toContainEqual(
        expect.objectContaining({ errorCode: 'PROTOCOL_ERROR' }),
      );
      return result;
    });
    vi.mocked(renderInteractive).mockImplementationOnce(async (element) => {
      const props = (element as React.ReactElement<Props>).props;
      expect(props.exitOnLoadError).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_001);
      expect(props.signal?.aborted).toBe(false);
      const rows = await props.loadPage(2);
      expect(rows).toHaveLength(100);
      expect(vi.getTimerCount()).toBe(0);
    });
    const interrupts = process.listenerCount('SIGINT');
    const result = await runCommand(build, [
      'subscription',
      'orders',
      '--page-size',
      '100',
      '--format',
      'table',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(signals.size).toBe(2);
    expect([...signals].every((signal) => signal.aborted)).toBe(true);
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'QueryAccountBaseInfoApi'),
    ).toHaveLength(2);
    expect(
      callFlatApi.mock.calls.filter(([request]) => request.action === 'QueryOrderDetail'),
    ).toHaveLength(200);
    expect(process.listenerCount('SIGINT')).toBe(interrupts);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses static table output when stdin is piped', async () => {
    tty(false);
    listSubscriptionOrders.mockResolvedValue({
      orders: [
        {
          orderId: 'mock-order',
          product: 'Mock plan',
          orderType: 'BUY',
          orderStatus: 'PAID',
          orderTime: '',
          amount: '1.00',
          currency: 'USD',
        },
      ],
      pagination: { page: 1, pageSize: 20, total: 1 },
    });
    const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
    expect(result.exitCode).toBeUndefined();
    expect(renderInteractive).not.toHaveBeenCalled();
    expect(renderWithInk).toHaveBeenCalledTimes(1);
  });

  it.each([1, 2])(
    'reprints only the cached committed page %i after short-screen exit',
    async (page) => {
      tty(true);
      listSubscriptionOrders.mockImplementation(async (options: ListOrdersOptions) => ({
        orders: [
          {
            orderId: `mock-page-${options.page}`,
            orderType: 'purchase',
            orderTime: '',
            amount: '1.00',
            currency: 'USD',
          },
        ],
        pagination: { page: options.page, pageSize: 20, total: 21 },
      }));
      vi.mocked(renderInteractive).mockImplementationOnce(async (element) => {
        const props = (element as React.ReactElement<Props>).props;
        if (page === 2) await props.loadPage(2);
        expect(props.onStaticFallback).toBeTypeOf('function');
        props.onStaticFallback?.(page);
      });
      const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
      expect(result.exitCode).toBeUndefined();
      expect(listSubscriptionOrders.mock.calls.map(([options]) => options.page)).toEqual(
        page === 1 ? [1] : [1, 2],
      );
      expect(renderWithInk).toHaveBeenCalledOnce();
      expect(vi.mocked(renderWithInk).mock.calls[0][0].props).toMatchObject({
        vm: { pagination: { page }, items: [{ orderId: `mock-page-${page}` }] },
      });
    },
  );

  it('does not reprint a short-screen page after a real cancellation', async () => {
    tty(true);
    listSubscriptionOrders.mockResolvedValue({
      orders: [
        {
          orderId: 'mock-order',
          orderType: 'purchase',
          orderTime: '',
          amount: '1.00',
          currency: 'USD',
        },
      ],
      pagination: { page: 1, pageSize: 20, total: 21 },
    });
    vi.mocked(renderInteractive).mockImplementationOnce(async (element) => {
      const props = (element as React.ReactElement<Props>).props;
      props.onStaticFallback?.(1);
      props.onInterrupt?.();
    });
    const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
    expect(result.exitCode).toBe(130);
    expect(renderWithInk).not.toHaveBeenCalled();
  });

  it('returns a later-page failure and releases the session interrupt handler', async () => {
    tty(true);
    listSubscriptionOrders.mockResolvedValue({
      orders: [
        {
          orderId: 'mock-order',
          product: 'Mock plan',
          orderType: 'BUY',
          orderStatus: 'PAID',
          orderTime: '',
          amount: '1.00',
          currency: 'USD',
        },
      ],
      pagination: { page: 1, pageSize: 20, total: 21 },
    });
    vi.mocked(renderInteractive).mockImplementationOnce(async (element) => {
      const props = (element as React.ReactElement<Props>).props;
      props.onLoadError?.(new Error('Mock page unavailable'));
    });
    const interrupts = process.listenerCount('SIGINT');
    const result = await runCommand(build, ['subscription', 'orders', '--format', 'table']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Mock page unavailable');
    expect(process.listenerCount('SIGINT')).toBe(interrupts);
  });
});

describe('Subscription order pagination compatibility', () => {
  it.each([
    ['--page', '0', 1, 20],
    ['--page', '20000', 10000, 20],
    ['--page', 'abc', 1, 20],
    ['--page', '2abc', 2, 20],
    ['--page', '-2', 1, 20],
    ['--page', '2.9', 2, 20],
    ['--page-size', '0', 1, 1],
    ['--page-size', 'abc', 1, 20],
    ['--page-size', '2abc', 1, 2],
    ['--page-size', '-2', 1, 1],
    ['--page-size', '2.9', 1, 2],
  ])('rejects invalid %s %s before authentication', async (flag, value) => {
    const result = await runCommand(build, [
      'subscription',
      'orders',
      flag,
      String(value),
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
    expect(authenticated).not.toHaveBeenCalled();
    expect(listSubscriptionOrders).not.toHaveBeenCalled();
  });

  it.each(['101', '101abc'])('rejects an oversized page-size %s', async (value) => {
    const result = await runCommand(build, [
      'subscription',
      'orders',
      '--page-size',
      value,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(result.stderr).toContain('--page-size must be an integer between 1 and 100.');
    expect(authenticated).not.toHaveBeenCalled();
    expect(getClient).not.toHaveBeenCalled();
    expect(listSubscriptionOrders).not.toHaveBeenCalled();
  });
});

describe('Subscription order classification flags', () => {
  it.each(
    ['json', 'text', 'table'].flatMap((format) =>
      [false, true].map((detail) => ({ format, detail })),
    ),
  )(
    '$format rejects malformed order IDs before authentication and requests (detail=$detail)',
    async ({ format, detail }) => {
      for (const orderId of [
        'demo-order-001',
        '+1',
        '-1',
        '1.5',
        '1e3',
        '0x10',
        '１',
        '١',
        '12 3',
        '12345678901234567890',
        '',
        ' \t ',
      ]) {
        const result = await runCommand(build, [
          'subscription',
          'orders',
          '--order-id',
          orderId,
          ...(detail ? ['--detail'] : []),
          '--format',
          format,
        ]);
        expect(result.exitCode, orderId).toBe(4);
        expect(result.stdout, orderId).toBe('');
        if (format === 'json') {
          expect(JSON.parse(result.stderr), orderId).toMatchObject({
            error: { code: 'INVALID_ARGUMENT', exit_code: 4 },
          });
        } else {
          expect(result.stderr, orderId).toMatch(/Error:.*--order-id.*(?:must|invalid)/i);
        }
        expect(result.stderr, orderId).toContain('--order-id');
        expect(authenticated, orderId).not.toHaveBeenCalled();
        expect(getClient, orderId).not.toHaveBeenCalled();
        expect(listSubscriptionOrders, orderId).not.toHaveBeenCalled();
        expect(renderInteractive, orderId).not.toHaveBeenCalled();
        expect(renderWithInk, orderId).not.toHaveBeenCalled();
      }
    },
  );

  it.each(
    ['json', 'text', 'table'].flatMap((format) =>
      [false, true].map((detail) => ({ format, detail })),
    ),
  )(
    '$format preserves decimal order IDs as strings (detail=$detail)',
    async ({ format, detail }) => {
      listSubscriptionOrders.mockImplementation(async (options: ListOrdersOptions) => ({
        orders: [
          {
            orderId: options.orderId ?? '123',
            product: 'Mock plan',
            orderType: 'BUY',
            orderStatus: 'PAID',
            orderTime: '2026-10-01',
            amount: '1.00',
            currency: 'USD',
          },
        ],
        pagination: { page: 1, pageSize: 20, total: 1, totalCount: 1, hasMore: false },
      }));
      for (const { input, expected } of [
        { input: '0', expected: '0' },
        { input: '1234567890123456789', expected: '1234567890123456789' },
        { input: '9007199254740993', expected: '9007199254740993' },
        { input: '0000000000000000001', expected: '0000000000000000001' },
        { input: ' \t00123\n ', expected: '00123' },
      ]) {
        listSubscriptionOrders.mockClear();
        const result = await runCommand(build, [
          'subscription',
          'orders',
          '--order-id',
          input,
          ...(detail ? ['--detail'] : []),
          '--format',
          format,
        ]);
        expect(result.exitCode, input).toBeUndefined();
        expect(listSubscriptionOrders, input).toHaveBeenCalledOnce();
        expect(listSubscriptionOrders.mock.calls[0]![0].orderId, input).toBe(expected);
        if (detail) expect(listSubscriptionOrders.mock.calls[0]![0].detail, input).toBe(true);
        else expect(listSubscriptionOrders.mock.calls[0]![0], input).not.toHaveProperty('detail');
        if (format === 'json') expect(JSON.parse(result.stdout).orders[0].orderId).toBe(expected);
      }
    },
  );

  it.each(['json', 'text', 'table'])(
    '%s reports a backend InvalidOrderId without exposing its raw diagnostic',
    async (format) => {
      const callFlatApi = vi.fn(async ({ action }: { action: string }) => {
        if (action === 'QueryAccountBaseInfoApi') return { Data: { NbId: '2688801000001' } };
        throw new GatewayBusinessError(
          'InvalidOrderId',
          'The parameter OrderId in the request is invalid. Mock backend diagnostic.',
        );
      });
      const api = { callFlatApi } as unknown as ApiClient;
      listSubscriptionOrders.mockImplementation((options: ListOrdersOptions) =>
        querySubscriptionOrders(api, options),
      );
      const result = await runCommand(build, [
        'subscription',
        'orders',
        '--order-id',
        '123',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json') {
        expect(JSON.parse(result.stderr)).toMatchObject({
          error: { code: 'INVALID_ARGUMENT', exit_code: 4 },
        });
      } else {
        expect(result.stderr).toMatch(/Error:.*--order-id.*(?:must|invalid)/i);
      }
      expect(result.stderr).toContain('--order-id');
      expect(result.stderr).not.toContain('Mock backend diagnostic');
      expect(result.stderr).not.toContain('GatewayBusinessError');
      expect(callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'QueryAccountBaseInfoApi',
        'QueryOrderList',
      ]);
    },
  );

  it('returns a handled order-ID error in REPL and allows the next valid query', async () => {
    const runtime = await import('../../../src/utils/runtime-mode.js');
    const replSpy = vi.spyOn(runtime, 'isReplMode').mockReturnValue(true);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('REPL must not exit');
    });
    const program = new Command().option('--format <fmt>').exitOverride();
    build(program);
    try {
      await expect(
        program.parseAsync(
          ['subscription', 'orders', '--order-id', 'demo-order-001', '--format', 'json'],
          { from: 'user' },
        ),
      ).rejects.toMatchObject({ name: 'HandledError', exitCode: 4 });
      expect(exitSpy).not.toHaveBeenCalled();
      expect(authenticated).not.toHaveBeenCalled();
      expect(getClient).not.toHaveBeenCalled();
      expect(listSubscriptionOrders).not.toHaveBeenCalled();
      const next = await runCommand(build, [
        'subscription',
        'orders',
        '--order-id',
        '123',
        '--format',
        'json',
      ]);
      expect(next.exitCode).toBeUndefined();
      expect(listSubscriptionOrders).toHaveBeenCalledOnce();
      expect(listSubscriptionOrders.mock.calls[0]![0].orderId).toBe('123');
    } finally {
      replSpy.mockRestore();
      stderrSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  it('rejects the retired subscription-name option without querying', async () => {
    const result = await runCommand(build, [
      'subscription',
      'orders',
      '--subscription-name',
      'team',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("unknown option '--subscription-name'");
    expect(listSubscriptionOrders).not.toHaveBeenCalled();
  });
  it('queries the four supported order classifications by default', async () => {
    await runCommand(build, ['subscription', 'orders', '--format', 'json']);
    expect(listSubscriptionOrders.mock.calls[0]![0].commodityCodeList).toBe(
      'sfm_tokenplansolo_public_intl,sfm_tokenplansoloaddon_public_intl,sfm_tokenplanteams_dp_intl,sfm_tokenplanteamsaddon_dp_intl',
    );
  });
  it.each([['--detail'], ['--payment-status', 'refunded']])(
    'rejects incompatible or malformed flags before authentication %j',
    async (...args) => {
      const result = await runCommand(build, [
        'subscription',
        'orders',
        ...args,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(4);
      expect(authenticated).not.toHaveBeenCalled();
      expect(getClient).not.toHaveBeenCalled();
      expect(listSubscriptionOrders).not.toHaveBeenCalled();
    },
  );
  it('keeps exact order ID, payment status, type and one-sided creation date options together', async () => {
    await runCommand(build, [
      'subscription',
      'orders',
      '--order-id',
      '123',
      '--payment-status',
      'paid',
      '--type',
      'purchase',
      '--from',
      '2026-10-01',
      '--detail',
      '--format',
      'json',
    ]);
    expect(listSubscriptionOrders.mock.calls[0]![0]).toMatchObject({
      orderId: '123',
      paymentStatus: 'paid',
      type: 'purchase',
      from: '2026-10-01',
      detail: true,
    });
    expect(listSubscriptionOrders.mock.calls[0]![0]).not.toHaveProperty('to');
  });
  it('does not request a client or authenticate for help', async () => {
    const program = new Command();
    build(program);
    const orders = program.commands[0].commands[0];
    const orderIdHelp = orders.options.find((option) => option.long === '--order-id')?.description;
    expect(orderIdHelp).toMatch(/(?:1\s*[-–]\s*19|1 to 19)/);
    expect(orderIdHelp).toMatch(/digits|数字/);
    await runCommand(build, ['subscription', 'orders', '--help']);
    expect(authenticated).not.toHaveBeenCalled();
    expect(getClient).not.toHaveBeenCalled();
  });
});
