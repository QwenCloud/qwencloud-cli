import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Command } from 'commander';
import type { ReactElement } from 'react';
import type { ApiClient } from '../../../src/api/client.js';
import type { UsageTableOptions } from '../../../src/ui/UsageTable.js';
import {
  GatewayBusinessError,
  GatewayEnvelopeError,
  GatewayShapeError,
} from '../../../src/api/request-adapter.js';
import { HttpResponseError, RequestTimeoutError } from '../../../src/api/base-client.js';
import { CliError } from '../../../src/utils/errors.js';
import type { UsageConsumptionLogsResponse } from '../../../src/types/usage-consumption.js';
import chalk from 'chalk';
import { render as renderInk, cleanup as cleanupInk } from 'ink-testing-library';
import { stripAnsi } from '../../../src/ui/textWrap.js';
import { theme } from '../../../src/ui/theme.js';
import { runCommand } from '../../helpers/run-command.js';
import { withTerminalTty } from '../../helpers/terminal-tty.js';
import { makeMockApiClient } from '../../helpers/api-client.js';
const holder: { client: ApiClient } = { client: makeMockApiClient() };
const { authSpy, interactiveSpy, staticSpy, spinnerSpy } = vi.hoisted(() => ({
  authSpy: vi.fn(),
  interactiveSpy: vi.fn(),
  staticSpy: vi.fn(),
  spinnerSpy: vi.fn(async (_label: string, fn: () => Promise<unknown>) => fn()),
}));
vi.mock('../../../src/api/client.js', () => ({ createClient: async () => holder.client }));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: authSpy }));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: spinnerSpy,
  clearSpinnerLine: () => {},
}));
vi.mock('../../../src/ui/render.js', async (original) => ({
  ...(await original<typeof import('../../../src/ui/render.js')>()),
  renderInteractive: interactiveSpy,
  renderWithInk: staticSpy,
}));
const { usageLogsAction, collectRepeatable } = await import('../../../src/commands/usage/logs.js');
function build(program: Command) {
  const cmd = program
    .command('usage')
    .command('logs')
    .option('--from <date>')
    .option('--to <date>')
    .option('--period <preset>')
    .option('--model <id>', '', collectRepeatable)
    .option('--status <type>', '', collectRepeatable)
    .option('--request-id <id>')
    .option('--page <n>')
    .option('--page-size <n>');
  cmd.action(usageLogsAction(cmd));
}
beforeEach(() => {
  holder.client = makeMockApiClient();
  authSpy.mockReset().mockResolvedValue(undefined);
  interactiveSpy.mockReset();
  staticSpy.mockReset().mockResolvedValue(undefined);
  spinnerSpy.mockClear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-23T12:30:00+08:00'));
});
afterEach(() => vi.useRealTimers());
async function sample(): Promise<UsageConsumptionLogsResponse> {
  const data = await makeMockApiClient().getUsageConsumptionLogs({
    range: {
      from: '2026-11-23T11:30:00+08:00',
      to: '2026-11-23T12:30:00+08:00',
      timezone: 'Asia/Shanghai',
      startTime: 0,
      endTime: 1,
    },
  });
  data.items = [
    {
      requestId: 'req-full-example',
      model: 'qwen-plus',
      createdAt: data.period.from,
      statusCode: 200,
      durationMs: 1500,
      firstOutputDurationMs: 0,
      errorCode: 'RETAINED_ERROR',
      usage: [
        { metric: 'input_tokens', unit: 'tokens', value: 0 },
        { metric: 'output_tokens', unit: 'tokens', value: '0.00' },
        { metric: 'video_duration', unit: 'seconds', value: '1.2300' },
      ],
    },
  ];
  data.totalCount = 1;
  data.meta.data_status = 'complete';
  return data;
}
describe('Usage consumption logs command', () => {
  it('defaults to 336 elapsed hours and page size 20', async () => {
    const query = vi.spyOn(holder.client, 'getUsageConsumptionLogs');
    await runCommand(build, ['usage', 'logs', '--format', 'json']);
    const options = query.mock.calls[0][0];
    expect(options.page).toBe(1);
    expect(options.pageSize).toBe(20);
    expect(options.range.endTime - options.range.startTime).toBe(336 * 3600000);
  });
  it('passes exact request-id together with deduplicated model and status filters', async () => {
    const query = vi.spyOn(holder.client, 'getUsageConsumptionLogs');
    await runCommand(build, [
      'usage',
      'logs',
      '--model',
      'qwen-plus',
      '--model',
      'qwen-plus',
      '--model',
      'qwen-max',
      '--status',
      '4xx',
      '--status',
      '5xx',
      '--status',
      '4xx',
      '--request-id',
      'req-full-example',
      '--period',
      '6h',
      '--format',
      'json',
    ]);
    expect(query.mock.calls[0][0]).toMatchObject({
      models: ['qwen-plus', 'qwen-max'],
      statusCodeTypes: ['CLIENT_ERROR', 'SERVER_ERROR'],
      requestId: 'req-full-example',
    });
  });
  it.each([1, 12, 50])('accepts page size %s', async (size) => {
    const query = vi.spyOn(holder.client, 'getUsageConsumptionLogs');
    const r = await runCommand(build, [
      'usage',
      'logs',
      '--page-size',
      String(size),
      '--format',
      'json',
    ]);
    expect(r.exitCode ?? 0).toBe(0);
    expect(query.mock.calls[0][0].pageSize).toBe(size);
  });
  it.each(['0', '-1', '51', '100', '20.5', '20junk'])(
    'rejects page size %s before auth',
    async (size) => {
      const r = await runCommand(build, ['usage', 'logs', '--page-size', size, '--format', 'json']);
      expect(r.exitCode).toBe(4);
      expect(authSpy).not.toHaveBeenCalled();
    },
  );
  it.each(['0', '-1', '1.5', '2junk'])('rejects page %s before auth', async (page) => {
    const r = await runCommand(build, ['usage', 'logs', '--page', page, '--format', 'json']);
    expect(r.exitCode).toBe(4);
    expect(authSpy).not.toHaveBeenCalled();
  });
  it.each([
    { args: ['--status', 'other'] },
    { args: ['--status', 'constructor'] },
    { args: ['--status', '__proto__'] },
    { args: ['--status', 'toString'] },
    { args: ['--request-id', ''] },
    { args: ['--from', '2026-11-23'] },
    { args: ['--from', 'invalid-date', '--to', '2026-11-23'] },
    { args: ['--period', 'month'] },
  ])('rejects invalid filter/time selection $args', async ({ args }) => {
    const r = await runCommand(build, ['usage', 'logs', ...args, '--format', 'json']);
    expect(r.exitCode).toBe(4);
    expect(authSpy).not.toHaveBeenCalled();
  });
  it('keeps every raw quantity and real TTFT/error field in one JSON document', async () => {
    const data = await sample();
    holder.client = makeMockApiClient({ getUsageConsumptionLogs: async () => data });
    const r = await runCommand(build, ['usage', 'logs', '--format', 'json']);
    expect(JSON.parse(r.stdout)).toEqual(data);
    expect(r.stderr).toBe('');
  });
  it('uses seconds with two decimals and hides only the literal zero in text', async () => {
    holder.client = makeMockApiClient({ getUsageConsumptionLogs: sample });
    const r = await runCommand(build, ['usage', 'logs', '--format', 'text']);
    expect(r.stdout).toContain('Latency');
    expect(r.stdout).toContain('1.50s');
    expect(r.stdout).toContain('TTFT');
    expect(r.stdout).toContain('0.00s');
    expect(r.stdout).toContain('RETAINED_ERROR');
    expect(r.stdout).not.toContain('Input tokens: 0');
    expect(r.stdout.replace(/[│\s]/g, '')).toContain('Outputtokens:0.00tokens');
    expect(r.stdout.replace(/[│\s]/g, '')).toContain('Videoduration:1.2300seconds');
    expect(r.stdout).not.toContain(String.fromCharCode(27));
  });

  it('keeps TTY text free of spinner output while preserving the original decimal spelling', async () => {
    holder.client = makeMockApiClient({ getUsageConsumptionLogs: sample });
    const result = await withTerminalTty(true, true, () =>
      runCommand(build, ['usage', 'logs', '--format', 'text']),
    );
    expect(result.exitCode ?? 0).toBe(0);
    expect(spinnerSpy).not.toHaveBeenCalled();
    expect(interactiveSpy).not.toHaveBeenCalled();
    expect(result.stdout).not.toContain(String.fromCharCode(27));
    expect(result.stdout.replace(/[│\s]/g, '')).toContain('Outputtokens:0.00tokens');
    expect(result.stdout.replace(/[│\s]/g, '')).toContain('Videoduration:1.2300seconds');
  });

  it('preserves complete IDs, single-line models and colors through the actual static frame', async () => {
    vi.useRealTimers();
    const priorLevel = chalk.level;
    const terminalProperties = ['columns', 'rows'].map(
      (key) => [key, Object.getOwnPropertyDescriptor(process.stdout, key)] as const,
    );
    const data = await sample();
    data.items = [0, 200, 201].map((statusCode) => ({
      ...data.items[0]!,
      requestId: `req-status-${statusCode}-01234567-89ab-cdef-0123-456789abcdef`,
      model: 'qwen-plus-2026-11-23-extended',
      statusCode,
    }));
    data.totalCount = data.items.length;
    holder.client = makeMockApiClient({ getUsageConsumptionLogs: async () => data });
    let finalFrame = '';
    staticSpy.mockImplementation(async (element: ReactElement) => {
      const instance = renderInk(element);
      Object.defineProperty(instance.stdout, 'columns', { value: process.stdout.columns });
      // The testing stream needs the native methods used by Ink's real input effect.
      Object.defineProperties(instance.stdin, {
        ref: { value: () => instance.stdin },
        unref: { value: () => instance.stdin },
      });
      try {
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        instance.unmount();
      }
      // In CI, Ink writes a standalone newline after the final rendered frame.
      finalFrame = [...instance.frames].reverse().find((frame) => frame.trim()) ?? '';
    });
    try {
      chalk.level = 3;
      Object.defineProperty(process.stdout, 'columns', { value: 140, configurable: true });
      Object.defineProperty(process.stdout, 'rows', { value: 70, configurable: true });
      const result = await withTerminalTty(true, true, () =>
        runCommand(build, ['usage', 'logs', '--format', 'table']),
      );
      expect(result.exitCode ?? 0).toBe(0);
      expect(staticSpy).toHaveBeenCalledTimes(1);
      expect(interactiveSpy).not.toHaveBeenCalled();
      const lines = finalFrame.split('\n');
      const header = lines.find(
        (line) => stripAnsi(line).includes('Request ID') && stripAnsi(line).includes('Status'),
      );
      const separator = lines.find((line) => stripAnsi(line).includes('┼'));
      const marker = 'FRAME_STYLE_MARKER';
      expect(header, finalFrame).toBeDefined();
      expect(header).toContain(chalk.bgHex(theme.tableHeader.bg)(marker).split(marker)[0]);
      expect(header).toContain(chalk.hex(theme.tableHeader.fg)(marker).split(marker)[0]);
      expect(header).toContain(String.fromCharCode(27) + '[1m');
      expect(separator).toBeDefined();
      expect(separator).toContain(theme.border(marker).split(marker)[0]);
      const cells = lines
        .map((line) =>
          stripAnsi(line)
            .split('│')
            .map((cell) => cell.trim()),
        )
        .filter((row) => row.length === 8 && row[0] !== 'Request ID');
      const recordStarts = cells.flatMap((row, index) => (row[2] ? [index] : []));
      expect(recordStarts, finalFrame).toHaveLength(data.items.length);
      for (const [index, item] of data.items.entries()) {
        const record = cells.slice(recordStarts[index], recordStarts[index + 1]);
        expect(record[0]?.[2]).toBe(item.model);
        expect(record[0]?.[0]).not.toBe(item.requestId);
        expect(record.map(([id]) => id).join('')).toBe(item.requestId);
        expect(record.map((row) => row[7]).join(' ')).toBe(
          'Output tokens: 0.00 tokens Video duration: 1.2300 seconds',
        );
      }
      for (const code of [0, 200]) {
        const row = lines.find((line) => stripAnsi(line).includes(`req-status-${code}`));
        expect(row).toBeDefined();
        expect(row).toContain(theme.success(String(code)));
      }
      const errorRow = lines.find((line) => stripAnsi(line).includes('req-status-201'));
      expect(errorRow).toBeDefined();
      expect(errorRow).toContain(theme.error('201'));
    } finally {
      cleanupInk();
      chalk.level = priorLevel;
      for (const [key, original] of terminalProperties) {
        if (original) Object.defineProperty(process.stdout, key, original);
        else Reflect.deleteProperty(process.stdout, key);
      }
    }
  });
  it('keeps valid records visible when the backend total count is absent', async () => {
    const data = await sample();
    data.totalCount = 0;
    data.totalCountUnavailable = true;
    data.meta.collection_status = 'partial';
    data.meta.warnings = ['Total count unavailable. Use --page to check for more results.'];
    holder.client = makeMockApiClient({ getUsageConsumptionLogs: async () => data });
    const r = await runCommand(build, ['usage', 'logs', '--format', 'text']);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain('req-full-example');
    expect(r.stdout).not.toContain('No matching records');
    expect(r.stdout).toContain('Total: unknown');
    expect(r.stdout).not.toContain('Showing 1 of 0');
    const json = await runCommand(build, ['usage', 'logs', '--format', 'json']);
    expect(json.exitCode).toBe(1);
    const result = JSON.parse(json.stdout);
    expect(result.totalCount).toBe(0);
    expect(result).not.toHaveProperty('totalCountUnavailable');
    expect(result.meta.collection_status).toBe('partial');
  });
  it('retains a single page with precision loss and offers a retry in the table', async () => {
    const data = await sample();
    data.meta.data_status = 'partial';
    data.items[0].usage = [
      { metric: 'input_tokens', unit: 'tokens', value: null, value_status: 'precision_lost' },
    ];
    holder.client = makeMockApiClient({ getUsageConsumptionLogs: async () => data });
    const r = await runCommand(build, ['usage', 'logs', '--format', 'json']);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.stdout).items).toHaveLength(1);
    const text = await runCommand(build, ['usage', 'logs', '--format', 'text']);
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain('Usage data may be incomplete.');
    const table = await withTerminalTty(true, true, () =>
      runCommand(build, ['usage', 'logs', '--format', 'table']),
    );
    expect(table.exitCode).toBe(1);
    expect(interactiveSpy).toHaveBeenCalledOnce();
    expect(interactiveSpy.mock.calls[0][0].props.initial.retryable).toBe(true);
  });
  it('marks a later page read failure as nonzero while the table retains the initial page', async () => {
    const data = await sample();
    data.totalCount = 30;
    let calls = 0;
    holder.client = makeMockApiClient({
      getUsageConsumptionLogs: async () => {
        if (calls++) throw new Error('later page failed');
        return data;
      },
    });
    interactiveSpy.mockImplementation(
      async (el: ReactElement<{ loadPage: (page: number) => Promise<unknown> }>) => {
        await expect(el.props.loadPage(2)).rejects.toThrow('later page failed');
      },
    );
    await withTerminalTty(true, true, async () => {
      const r = await runCommand(build, ['usage', 'logs', '--format', 'table']);
      expect(r.exitCode).toBe(1);
      expect(interactiveSpy).toHaveBeenCalledTimes(1);
    });
  });
  it.each([
    { status: 'complete', exit: 0 },
    { status: 'partial', exit: 1 },
  ] as const)('exits $exit after retrying page 2 with $status data', async ({ status, exit }) => {
    const first = { ...(await sample()), totalCount: 21, hasMore: true };
    const second = { ...(await sample()), totalCount: 21, page: 2 };
    second.meta.data_status = status;
    if (status === 'partial') {
      second.items[0].usage = [
        { metric: 'input_tokens', unit: 'tokens', value: null, value_status: 'precision_lost' },
      ];
    }
    const query = vi
      .fn<ApiClient['getUsageConsumptionLogs']>()
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error('page unavailable'))
      .mockResolvedValueOnce(second);
    holder.client = makeMockApiClient({ getUsageConsumptionLogs: query });
    interactiveSpy.mockImplementation(async ({ props }: ReactElement<UsageTableOptions>) => {
      await expect(props.loadPage(2)).rejects.toThrow('page unavailable');
      await props.loadPage(2);
    });
    const result = await withTerminalTty(true, true, () =>
      runCommand(build, ['usage', 'logs', '--format', 'table']),
    );
    expect(query.mock.calls.map(([options]) => options.page)).toEqual([1, 2, 2]);
    expect(result.exitCode ?? 0).toBe(exit);
  });
  it.each([false, true])(
    'clears only the retried logs page (also recover the first page: %s)',
    async (recoverFirst) => {
      const first = { ...(await sample()), pageSize: 1, totalCount: 2, hasMore: true };
      const second = { ...(await sample()), pageSize: 1, page: 2, totalCount: 2 };
      const imprecise = structuredClone(first);
      imprecise.meta.data_status = 'partial';
      imprecise.items[0].usage = [
        { metric: 'input_tokens', unit: 'tokens', value: null, value_status: 'precision_lost' },
      ];
      const query = vi
        .fn<ApiClient['getUsageConsumptionLogs']>()
        .mockResolvedValueOnce(imprecise)
        .mockResolvedValueOnce({
          ...second,
          totalCount: 0,
          totalCountUnavailable: true,
          meta: { ...second.meta, collection_status: 'partial' },
        })
        .mockResolvedValueOnce(second)
        .mockResolvedValueOnce(first);
      holder.client = makeMockApiClient({ getUsageConsumptionLogs: query });
      const pages: UsageTableOptions['initial'][] = [];
      interactiveSpy.mockImplementation(async ({ props }: ReactElement<UsageTableOptions>) => {
        pages.push(props.initial, await props.loadPage(2), await props.loadPage(2));
        if (recoverFirst) pages.push(await props.loadPage(1));
      });

      const result = await withTerminalTty(true, true, () =>
        runCommand(build, ['usage', 'logs', '--page-size', '1', '--format', 'table']),
      );
      expect(query.mock.calls.map(([options]) => options.page)).toEqual(
        recoverFirst ? [1, 2, 2, 1] : [1, 2, 2],
      );
      expect(pages.map((page) => page.retryable === true)).toEqual(
        recoverFirst ? [true, true, false, false] : [true, true, false],
      );
      expect(result.exitCode ?? 0, result.stderr).toBe(recoverFirst ? 0 : 1);
    },
  );
  it.each([
    {
      failure: new HttpResponseError(
        503,
        'HTTP 503: Failed\n  URL: mock-path\n  Response: mock-body',
      ),
      code: 'UNKNOWN_ERROR',
      exit: 1,
    },
    {
      failure: new HttpResponseError(403, 'HTTP 403: Forbidden\n  URL: mock-path'),
      code: 'UNKNOWN_ERROR',
      exit: 1,
    },
    {
      failure: new Error('Network request failed: mock-host', { cause: new Error('mock-cause') }),
      code: 'NETWORK_ERROR',
      exit: 3,
    },
    {
      failure: new Error('Network request failed: fetch failed\n  URL: mock-path'),
      code: 'NETWORK_ERROR',
      exit: 3,
    },
    { failure: new RequestTimeoutError(30000, 'mock-path'), code: 'NETWORK_ERROR', exit: 3 },
    {
      failure: new CliError({
        code: 'NETWORK_ERROR',
        message: 'mock-host',
        detail: 'mock-detail',
        exitCode: 3,
      }),
      code: 'NETWORK_ERROR',
      exit: 3,
    },
  ])('keeps $code and exit $exit without transport details', async ({ failure, code, exit }) => {
    holder.client = makeMockApiClient({
      getUsageConsumptionLogs: vi.fn().mockRejectedValue(failure),
    });
    const result = await runCommand(build, ['usage', 'logs', '--format', 'json']);
    expect(result.exitCode).toBe(exit);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code, exit_code: exit, message: expect.stringMatching(/try again/i) },
    });
    expect(result.stderr).not.toMatch(/mock-|URL:|Response:/);
  });

  it('classifies a direct HTTP 401 as an authentication error without response details', async () => {
    const failure = new HttpResponseError(401, 'HTTP 401: Unauthorized\n  Response: mock-body');
    holder.client = makeMockApiClient({
      getUsageConsumptionLogs: vi.fn().mockRejectedValue(failure),
    });
    const result = await runCommand(build, ['usage', 'logs', '--format', 'json']);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error).toMatchObject({ code: 'AUTH_REQUIRED', exit_code: 2 });
    expect(result.stderr).not.toMatch(/mock-|URL:|Response:/);
  });

  it.each(['failure', 'partial result'])(
    'ignores a late %s after the table cancels a pending logs page',
    async (outcome) => {
      const first = { ...(await sample()), totalCount: 30, hasMore: true };
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const query = vi
        .fn<ApiClient['getUsageConsumptionLogs']>()
        .mockResolvedValueOnce(first)
        .mockImplementationOnce(async () => {
          await pending;
          if (outcome === 'failure') throw new Error('late page failure');
          return {
            ...first,
            page: 2,
            hasMore: false,
            meta: { ...first.meta, data_status: 'partial', warnings: ['Incomplete logs.'] },
          };
        });
      holder.client = makeMockApiClient({ getUsageConsumptionLogs: query });
      const controller = new AbortController();
      interactiveSpy.mockImplementation(async ({ props }: ReactElement<UsageTableOptions>) => {
        const page = props.loadPage(2, controller.signal);
        controller.abort();
        finish();
        await page.catch(() => undefined);
      });

      const result = await withTerminalTty(true, true, () =>
        runCommand(build, ['usage', 'logs', '--format', 'table']),
      );
      expect(query.mock.calls[1][0].signal).toBe(controller.signal);
      expect(result.exitCode).toBeUndefined();
      expect(result.stderr).toBe('');
    },
  );

  it.each([
    {
      failure: new GatewayBusinessError('401', 'Business rejection'),
      expected: { code: '401', type: 'business', exit_code: 1 },
    },
    {
      failure: new GatewayEnvelopeError('403', 'Access denied'),
      expected: { code: '403', type: 'gateway', exit_code: 1 },
    },
    {
      failure: new GatewayShapeError('Invalid response'),
      expected: { code: 'SHAPE_ERROR', type: 'gateway', exit_code: 1 },
    },
    {
      failure: new GatewayEnvelopeError('401', 'Authentication required'),
      expected: { code: 'AUTH_REQUIRED', exit_code: 2 },
    },
  ])('preserves $expected.code and its exit code in JSON', async ({ failure, expected }) => {
    holder.client = makeMockApiClient({
      getUsageConsumptionLogs: vi.fn().mockRejectedValue(failure),
    });
    const result = await runCommand(build, ['usage', 'logs', '--format', 'json']);
    expect(result.exitCode).toBe(expected.exit_code);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error).toMatchObject(expected);
  });

  it('maps cancellation to 130 with no successful stdout', async () => {
    holder.client = makeMockApiClient({
      getUsageConsumptionLogs: async () => {
        throw new DOMException('Canceled', 'AbortError');
      },
    });
    const r = await runCommand(build, ['usage', 'logs', '--format', 'json']);
    expect(r.exitCode).toBe(130);
    expect(r.stdout).toBe('');
  });

  it('returns 130 when the TTY view invokes its interrupt callback', async () => {
    holder.client = makeMockApiClient({
      getUsageConsumptionLogs: async () => ({ ...(await sample()), totalCount: 30 }),
    });
    interactiveSpy.mockImplementation(async (el: ReactElement<{ onInterrupt: () => void }>) => {
      el.props.onInterrupt();
    });
    await withTerminalTty(true, true, async () => {
      const r = await runCommand(build, ['usage', 'logs', '--format', 'table']);
      expect(r.exitCode).toBe(130);
      expect(interactiveSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('prints complete range, filters, scope, refresh and pagination metadata in text', async () => {
    const data = await sample();
    data.period = {
      from: '2026-11-23T10:00:00+08:00',
      to: '2026-11-23T12:00:00+08:00',
      timezone: 'Asia/Shanghai',
    };
    data.scope = { kind: 'workspace', region: 'ap-southeast-1', id: 'ws-default' };
    data.filters = {
      models: ['qwen-plus', 'qwen-max'],
      statusCodeTypes: ['4xx', '5xx'],
      requestId: 'req-filter-exact',
    };
    data.meta.as_of = '2026-11-23T11:59:00+08:00';
    data.page = 2;
    data.pageSize = 20;
    data.totalCount = 45;
    data.hasMore = true;
    holder.client = makeMockApiClient({ getUsageConsumptionLogs: async () => data });
    const r = await runCommand(build, ['usage', 'logs', '--format', 'text']);
    expect(r.stdout).toContain('2026-11-23 10:00:00');
    expect(r.stdout).toContain('2026-11-23 12:00:00');
    expect(r.stdout).toContain('Asia/Shanghai');
    expect(r.stdout).not.toContain('end inclusive');
    expect(r.stdout).toContain('Workspace: ws-default');
    expect(r.stdout).toContain('ap-southeast-1');
    expect(r.stdout).toContain('qwen-max');
    expect(r.stdout).toContain('4xx');
    expect(r.stdout).toContain('5xx');
    expect(r.stdout).toContain('request ID=req-filter-exact');
    expect(r.stdout).toContain('Updated: 2026-11-23 11:59:00');
    expect(r.stdout).toMatch(/page size\s*20/i);
    expect(r.stdout).toMatch(/Showing 1 of 45/);
    expect(r.stdout).not.toContain(String.fromCharCode(27));

    vi.stubEnv('TZ', 'Asia/Shanghai');
    try {
      for (const [period, localDate] of [
        ['today', '2026-11-23'],
        ['yesterday', '2026-11-22'],
      ]) {
        const selected = await runCommand(build, [
          'usage',
          'logs',
          '--period',
          period,
          '--format',
          'text',
        ]);
        expect(selected.stdout.split('\n').map((line) => line.trim())).toContain(localDate);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
