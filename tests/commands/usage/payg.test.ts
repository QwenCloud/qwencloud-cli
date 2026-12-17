import { usageOutputLines, type UsageTableOptions } from '../../../src/ui/UsageTable.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runCommand } from '../../helpers/run-command.js';
import { withTerminalTty } from '../../helpers/terminal-tty.js';
import { makeMockApiClient } from '../../helpers/api-client.js';
import type { ApiClient } from '../../../src/api/client.js';
import { renderInkForTest, clearRenderedFrames } from '../../helpers/ink-render-mock.js';

const holder: { client: ApiClient } = { client: makeMockApiClient() };

const { renderInteractiveSpy, renderStaticSpy } = vi.hoisted(() => ({
  renderInteractiveSpy: vi.fn<(el: any) => Promise<void>>(),
  renderStaticSpy: vi.fn<(el: any) => Promise<void>>(),
}));

vi.mock('../../../src/api/client.js', () => ({
  createClient: async () => holder.client,
}));
vi.mock('../../../src/auth/credentials.js', () => ({
  ensureAuthenticated: () => ({}),
}));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, fn: () => Promise<unknown>) => fn(),
  clearSpinnerLine: () => {},
}));
vi.mock('../../../src/ui/render.js', () => ({
  renderWithInk: renderStaticSpy,
  renderInteractive: renderInteractiveSpy,
  renderWithInkSync: vi.fn(),
}));

const { usagePaygAction } = await import('../../../src/commands/usage/payg.js');

beforeEach(() => {
  holder.client = makeMockApiClient();
  renderStaticSpy.mockReset().mockImplementation(renderInkForTest);
  renderInteractiveSpy.mockReset();
  renderInteractiveSpy.mockImplementation(renderInkForTest);
  clearRenderedFrames();
});

function buildPayg(program: import('commander').Command) {
  const usage = program.command('usage');
  const payg = usage
    .command('payg')
    .option('--from <date>')
    .option('--to <date>')
    .option('--days <n>')
    .option('--period <p>')
    .option('--model <id>', '', (value: string, prior: string[]) => [...prior, value], [])
    .option('--page <n>')
    .option('--page-size <n>')
    .option('--sort-field <field>')
    .option('--sort-order <order>');
  payg.action(usagePaygAction(payg));
}

function sample(
  models = ['qwen3-max', 'qwen3-mini'],
): import('../../../src/types/usage-consumption.js').UsagePaygResponse {
  const meta = {
    as_of: null,
    data_status: 'complete' as const,
    collection_status: 'complete' as const,
    warnings: [],
  };
  const period = {
    from: '2026-11-23T00:00:00+08:00',
    to: '2026-11-23T18:00:00+08:00',
    timezone: 'Asia/Shanghai',
  };
  return {
    period,
    filters: { models: [], sortField: 'callCount', sortOrder: 'desc' },
    models: models.map((model_id) => ({
      model_id,
      usage: [{ metric: 'total_tokens', unit: 'tokens', value: '9007199254740993' }],
    })),
    total: {
      period,
      scope: { type: 'workspace', id: 'ws-default' },
      usage: [{ metric: 'tokens', unit: 'tokens', value: '18014398509481986' }],
      raw_usage: [],
      meta,
    },
    totalCount: models.length,
    page: 1,
    pageSize: 20,
    maxResults: 20,
    hasMore: false,
    meta,
  };
}

const totalUnavailableWarning = 'Full-range total temporarily unavailable.';

function failedListPage() {
  const data = sample([]);
  data.meta = {
    ...data.meta,
    collection_status: 'partial',
    data_status: 'partial',
    warnings: ['PAYG model list query failed.'],
  };
  return data;
}

function failedTotalPage(model = 'first-page-model') {
  const data = sample([model]);
  data.totalCount = 24;
  data.hasMore = true;
  data.meta = {
    ...data.meta,
    data_status: 'partial',
    collection_status: 'partial',
    warnings: [totalUnavailableWarning],
  };
  data.total = {
    ...data.total,
    usage: [],
    raw_usage: [],
    meta: {
      ...data.total.meta,
      data_status: 'unavailable',
      collection_status: 'unavailable',
      warnings: [totalUnavailableWarning],
    },
  };
  return data;
}

describe('usage payg command', () => {
  it('JSON is one document with raw model metrics and a separate full Total', async () => {
    holder.client = makeMockApiClient({ getUsagePayg: async () => sample() });
    const r = await runCommand(buildPayg, ['usage', 'payg', '--format', 'json']);
    const data = JSON.parse(r.stdout);
    expect(r.stderr).toBe('');
    expect(data.pay_as_you_go.models[0].usage[0].value).toBe('9007199254740993');
    expect(data.pay_as_you_go.total.usage[0].value).toBe('18014398509481986');
    expect(data.scope).toEqual({ kind: 'workspace', region: 'ap-southeast-1', id: 'ws-default' });
    expect(data).not.toHaveProperty('models');
    expect(data).not.toHaveProperty('total');
    expect(r.stdout).not.toMatch(/cost|currency/i);
  });
  it('empty query succeeds and still prints Total', async () => {
    const r = await runCommand(buildPayg, ['usage', 'payg', '--format', 'text']);
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('No matching records');
    expect(r.stdout).toContain('Total');
  });
  it('text shows only the available total columns with exact values and units', async () => {
    const data = sample();
    data.filters.sortField = 'callSuccessCount';
    data.filters.sortOrder = 'asc';
    data.total.usage.push(
      { metric: 'seconds', unit: '秒', value: 169 },
      { metric: 'count', unit: '个数', value: 87 },
      { metric: 'characters', unit: '字符', value: 409 },
      { metric: 'apiCalls', unit: '次数', value: 0 },
      { metric: 'count', unit: 'image', value: 2 },
    );
    holder.client = makeMockApiClient({ getUsagePayg: async () => data });
    const r = await runCommand(buildPayg, ['usage', 'payg', '--format', 'text']);
    expect(r.stdout).toContain('9007199254740993');
    const [headers, , values] = r.stdout.split('\nTotal\n')[1].split('\n');
    expect(headers.split('│').map((field) => field.trim())).toEqual([
      'Tokens',
      'Duration (seconds)',
      'Media count (items)',
      'Characters',
      'API calls',
      'Media count (image)',
    ]);
    expect(values.split('│').map((field) => field.trim())).toEqual([
      '18014398509481986',
      '169',
      '87',
      '409',
      '0',
      '2',
    ]);
    expect(r.stdout).toContain('Updated: N/A');
    expect(r.stdout).toContain('Sort: Successful requests (low to high)');
    expect(r.stdout).not.toContain('Page updated:');
    expect(r.stdout).not.toContain('\u001b');
    expect(r.stdout).not.toMatch(/Cost|CNY/);
  });
  it.each([
    [false, true],
    [true, false],
  ])('partial TTY %s/%s uses text', async (stdin, stdout) => {
    holder.client = makeMockApiClient({ getUsagePayg: async () => sample() });
    const r = await withTerminalTty(stdin, stdout, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );
    expect(r.stdout).toContain('Total');
    expect(renderInteractiveSpy).not.toHaveBeenCalled();
  });
  it('TTY uses backend paging with a complete Total in its page content', async () => {
    const model = 'qwen3-model-fixture-name-complete';
    const data = sample([model, 'qwen3-mini']);
    data.models[0].usage.push(
      { metric: 'input_tokens', unit: 'tokens', value: 3 },
      { metric: 'output_tokens', unit: 'tokens', value: 7 },
      { metric: 'input_image_count', unit: '个数', value: 11 },
      { metric: 'output_image_count', unit: '个数', value: 18 },
      { metric: 'characters', unit: '字符数', value: 385 },
      { metric: 'duration', unit: 'seconds', value: null },
      { metric: 'count', unit: '次数', value: 0 },
      { metric: 'custom_metric', unit: 'custom', value: '0.125' },
    );
    data.models[1].usage.push({ metric: 'characters', unit: '字符数', value: null });
    data.total.usage.push({ metric: 'seconds', unit: 'seconds', value: 169 });
    const laterModels = [
      { model_id: 'wan-fixture', usage: [{ metric: 'video_duration', unit: '秒', value: 2 }] },
    ];
    const query = vi.fn(
      async (options: import('../../../src/types/usage-consumption.js').UsagePaygOptions) => ({
        ...data,
        models: options.page === 2 ? laterModels : data.models,
        totalCount: 24,
        hasMore: true,
      }),
    );
    holder.client = makeMockApiClient({ getUsagePayg: query });
    await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );
    const props = renderInteractiveSpy.mock.calls[0][0].props;
    expect(props.perPage).toBe(20);
    expect(props.columns).toHaveLength(2);
    expect(renderInteractiveSpy).toHaveBeenCalledWith(expect.anything(), {
      compactAltScreen: true,
    });
    const pageContent = usageOutputLines(props, props.initial, 1, 180).join('\n');
    expect(pageContent).toContain('Sort: Total requests (high to low)');
    const details = pageContent.split('\nTotal\n')[0];
    expect(details).toMatch(
      /^Model\s+│\s+Tokens\s+│\s+Media count\s+│\s+Characters\s+│\s+API calls\s+│\s+Other usage/m,
    );
    expect(details).toContain('Total tokens: 9007199254740993 tokens');
    expect(details).toContain('Input tokens: 3 tokens');
    expect(details).toContain('Output tokens: 7 tokens');
    expect(details).toContain('Input images: 11');
    expect(details).toContain('Output images: 18');
    expect(details).toContain('API calls: 0');
    expect(details).toContain('custom_metric: 0.125 custom');
    expect(details).toMatch(/qwen3-mini\s+│[^│\n]+│\s+-\s+│\s+Characters: N\/A/);
    expect(pageContent).toMatch(/Tokens\s+│\s+Duration \(seconds\)/);
    const medium = usageOutputLines(props, props.initial, 1, 88).join('\n');
    expect(medium).toMatch(/^Model\s+│\s+Usage/m);
    expect(medium).toContain('Duration: N/A');
    expect(medium).toContain('custom_metric: 0.125 custom');
    const narrow = usageOutputLines(props, props.initial, 1, 34).join('\n');
    expect(narrow).toContain('Model:\n' + model);
    expect(narrow).toContain(
      'Total\nItem 1\nMetric: Tokens\nUnit: tokens\nConsumed: 18014398509481986',
    );
    expect(narrow).toContain('Item 2\nMetric: Duration\nUnit: seconds\nConsumed: 169');
    const nextPage = await props.loadPage(2);
    expect(nextPage.totalsTable).toEqual(props.initial.totalsTable);
    const nextPageContent = usageOutputLines(props, nextPage, 2, 180).join('\n');
    expect(nextPageContent).toMatch(/^Model\s+│\s+Duration *$/m);
    expect(nextPageContent).toContain('Video duration: 2 seconds');
    expect(query.mock.calls[1][0]).toMatchObject({ page: 2, pageSize: 20 });
    expect(query.mock.calls[1][0].range).toEqual(query.mock.calls[0][0].range);
  });
  it.each(['partial', 'precision_lost'])(
    'later page %s keeps an error and exit 1',
    async (kind) => {
      let calls = 0;
      holder.client = makeMockApiClient({
        getUsagePayg: async () => {
          const data = { ...sample(), totalCount: 24, hasMore: true };
          if (calls++ > 0)
            data.meta = {
              ...data.meta,
              data_status: 'partial',
              collection_status: kind === 'partial' ? 'partial' : 'complete',
              warnings: ['Later page unavailable.'],
            };
          return data;
        },
      });
      let loaded: UsageTableOptions['initial'] | undefined;
      renderInteractiveSpy.mockImplementation(async (el) => {
        if (kind === 'partial')
          await expect(el.props.loadPage(2)).rejects.toThrow('Later page unavailable');
        else loaded = await el.props.loadPage(2);
      });
      const result = await withTerminalTty(true, true, () =>
        runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
      );
      if (kind === 'precision_lost')
        expect(loaded).toMatchObject({ rows: expect.any(Array), retryable: true });
      expect(result.exitCode).toBe(1);
    },
  );

  it('keeps the displayed failure when a recovered Total arrives after paging ends', async () => {
    const query = vi
      .fn<ApiClient['getUsagePayg']>()
      .mockResolvedValueOnce(failedTotalPage())
      .mockResolvedValueOnce({ ...sample(), page: 2, totalCount: 24 });
    holder.client = makeMockApiClient({ getUsagePayg: query });
    const controller = new AbortController();
    renderInteractiveSpy.mockImplementation(async (element) => {
      const props = element.props as import('../../../src/ui/UsageTable.js').UsageTableOptions;
      const pending = props.loadPage(2, controller.signal);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    });

    const result = await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );
    const request = query.mock.calls[1][0];
    expect(request.signal).toBe(controller.signal);
    expect(request.signal?.aborted).toBe(true);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
  });

  it.each(['failed list', 'imprecise Total'])(
    'allows same-page retry without a next page for a PAYG %s',
    async (issue) => {
      const initial = issue === 'failed list' ? failedListPage() : sample(['first-page-model']);
      if (issue === 'imprecise Total') {
        initial.total.usage[0] = {
          metric: 'tokens',
          unit: 'tokens',
          value: null,
          value_status: 'precision_lost',
        };
        initial.total.meta = { ...initial.total.meta, data_status: 'partial' };
        initial.meta.data_status = 'partial';
      }
      const query = vi
        .fn<ApiClient['getUsagePayg']>()
        .mockResolvedValueOnce(initial)
        .mockResolvedValueOnce(sample(['recovered-model']));
      holder.client = makeMockApiClient({ getUsagePayg: query });
      let output = '';
      renderInteractiveSpy.mockImplementation(async (element) => {
        const props = element.props as UsageTableOptions;
        const recovered = await props.loadPage(1);
        expect(recovered.retryable).not.toBe(true);
        output = usageOutputLines(props, recovered, 1, 180).join('\n');
      });

      const result = await withTerminalTty(true, true, () =>
        runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
      );
      expect(renderInteractiveSpy).toHaveBeenCalledOnce();
      expect(renderInteractiveSpy.mock.calls[0][0].props.initial.retryable).toBe(true);
      expect(query.mock.calls.map(([options]) => options.page)).toEqual([1, 1]);
      expect(output).toContain('recovered-model');
      expect(output).toContain('18014398509481986');
      expect(output).not.toMatch(/partial|incomplete|query failed/i);
      expect(result.exitCode ?? 0, result.stderr).toBe(0);
    },
  );

  it.each([1, 2])('keeps the page %i list failure after Total recovers', async (page) => {
    const query = vi
      .fn<ApiClient['getUsagePayg']>()
      .mockResolvedValueOnce(failedTotalPage())
      .mockResolvedValueOnce({ ...failedListPage(), page });
    holder.client = makeMockApiClient({ getUsagePayg: query });
    let failure: unknown;
    let displayed = '';
    let retryable: boolean | undefined;
    renderInteractiveSpy.mockImplementation(async (element) => {
      const props = element.props as UsageTableOptions;
      try {
        await props.loadPage(page);
      } catch (error) {
        failure = error;
      }
      const cached = props.refreshPage!(props.initial, 1);
      retryable = cached.retryable;
      displayed = usageOutputLines(props, cached, 1, 180).join('\n');
    });

    const result = await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );
    expect(query.mock.calls.map(([options]) => options.page)).toEqual([1, page]);
    expect(displayed).toContain('Page 1/2');
    expect(displayed).toContain('first-page-model');
    expect(displayed).toContain('18014398509481986');
    expect(displayed).not.toContain(totalUnavailableWarning);
    expect(failure).toEqual(new Error('PAYG model list query failed. Please try again later.'));
    expect(renderInteractiveSpy.mock.calls[0][0].props.initial.retryable).toBe(true);
    expect(retryable === true).toBe(page === 1);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe(
      `Error (page ${page}): PAYG model list query failed. Please try again later.`,
    );
  });

  it.each([
    { page: 1, recover: false },
    { page: 2, recover: false },
    { page: 2, recover: true },
  ])('keeps the previous Total (page=$page, recover=$recover)', async ({ page, recover }) => {
    const initial = { ...sample(['first-page-model']), totalCount: 24, hasMore: true };
    initial.total.usage = [
      { metric: 'tokens', unit: 'tokens', value: null, value_status: 'precision_lost' },
      { metric: 'apiCalls', unit: 'requests', value: 789 },
      { metric: 'seconds', unit: 'seconds', value: 42.25 },
    ];
    initial.total.meta = { ...initial.total.meta, data_status: 'partial' };
    initial.meta.data_status = 'partial';
    const warning = 'PAYG Total query failed.';
    const failed = { ...failedTotalPage('updated-model'), page, hasMore: page === 1 };
    failed.meta.warnings = [warning];
    failed.total.meta = { ...failed.total.meta, warnings: [warning] };
    const query = vi
      .fn<ApiClient['getUsagePayg']>()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ ...sample(['first-page-model']), totalCount: 24, hasMore: true });
    holder.client = makeMockApiClient({ getUsagePayg: query });
    renderInteractiveSpy.mockImplementation(async (element) => {
      const props = element.props as UsageTableOptions;
      const checkPrevious = (data: UsageTableOptions['initial'], index: number, model: string) => {
        const text = usageOutputLines(props, data, index, 180).join('\n');
        for (const value of [model, '789', '42.25', warning]) expect.soft(text).toContain(value);
        expect.soft(text).toMatch(/previous/i);
        expect.soft(text).toMatch(/partial/i);
        expect.soft(data.retryable).toBe(true);
      };
      const updated = await props.loadPage(page);
      checkPrevious(updated, page, 'updated-model');
      if (page === 2) checkPrevious(props.refreshPage!(props.initial, 1), 1, 'first-page-model');
      if (!recover) return;

      const first = await props.loadPage(1);
      const second = props.refreshPage!(updated, 2);
      for (const [index, data] of [first, second].entries()) {
        const text = usageOutputLines(props, data, index + 1, 180).join('\n');
        expect.soft(text).toContain('18014398509481986');
        expect.soft(text).not.toMatch(/789|42\.25|partial|previous|query failed|incomplete/i);
        expect.soft(data.retryable).not.toBe(true);
      }
    });

    const result = await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );
    expect(query.mock.calls.map(([opts]) => opts.page)).toEqual(recover ? [1, 2, 1] : [1, page]);
    expect(result.exitCode ?? 0, result.stderr).toBe(recover ? 0 : 1);
  });

  it('replaces a failed Total on later and cached pages and exits successfully', async () => {
    const initial = failedTotalPage();
    const recovered = { ...sample(['second-page-model']), page: 2, totalCount: 24 };
    const query = vi
      .fn<ApiClient['getUsagePayg']>()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(recovered);
    holder.client = makeMockApiClient({ getUsagePayg: query });
    const output = { initial: '', next: '', cached: '' };
    renderInteractiveSpy.mockImplementation(async (element) => {
      const props = element.props as import('../../../src/ui/UsageTable.js').UsageTableOptions;
      output.initial = usageOutputLines(props, props.initial, 1, 180).join('\n');
      const next = await props.loadPage!(2);
      output.next = usageOutputLines(props, next, 2, 180).join('\n');
      const cached = props.refreshPage!(props.initial, 1);
      output.cached = usageOutputLines(props, cached, 1, 180).join('\n');
    });

    const result = await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );

    expect(output.initial).toContain(totalUnavailableWarning);
    expect(output.initial).not.toContain('18014398509481986');
    expect(output.next).toContain('second-page-model');
    expect(output.next).toContain('Page 2/2');
    expect(output.cached).toContain('first-page-model');
    expect(output.cached).not.toContain('second-page-model');
    expect(output.cached).toContain('Page 1/2');
    for (const text of [output.next, output.cached]) {
      expect(text).toContain('18014398509481986');
      expect(text).not.toContain(totalUnavailableWarning);
      expect(text).not.toMatch(/partial|unavailable/i);
    }
    expect(query.mock.calls.map(([options]) => options.page)).toEqual([1, 2]);
    expect(result.exitCode).toBeUndefined();
    expect(result.stderr).toBe('');
  });

  it.each(['precision loss', 'unknown count'] as const)(
    'preserves cached-page %s after Total recovery and exits with 1',
    async (issue) => {
      const initial = failedTotalPage();
      const pageWarning =
        issue === 'precision loss' ? 'Model usage precision lost.' : 'Total count unavailable.';
      initial.meta.warnings.push(pageWarning);
      if (issue === 'precision loss') {
        initial.models[0].usage[0] = {
          metric: 'total_tokens',
          unit: 'tokens',
          value: null,
          value_status: 'precision_lost',
        };
      } else {
        initial.totalCount = 1;
        initial.totalCountUnavailable = true;
      }
      const query = vi
        .fn<ApiClient['getUsagePayg']>()
        .mockResolvedValueOnce(initial)
        .mockResolvedValueOnce({ ...sample(['second-page-model']), page: 2, totalCount: 24 });
      holder.client = makeMockApiClient({ getUsagePayg: query });
      let cachedOutput = '';
      let retryable: boolean | undefined;
      renderInteractiveSpy.mockImplementation(async (element) => {
        const props = element.props as UsageTableOptions;
        await props.loadPage!(2);
        const cached = props.refreshPage!(props.initial, 1);
        retryable = cached.retryable;
        cachedOutput = usageOutputLines(props, cached, 1, 180).join('\n');
      });

      const result = await withTerminalTty(true, true, () =>
        runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
      );

      expect(cachedOutput).toContain('first-page-model');
      expect(cachedOutput).toContain('18014398509481986');
      expect(cachedOutput).toContain(pageWarning);
      expect(cachedOutput).not.toContain(totalUnavailableWarning);
      expect(cachedOutput).toContain('Usage data may be incomplete.');
      expect(retryable).toBe(true);
      expect(query).toHaveBeenCalledTimes(2);
      expect(result.exitCode).toBe(1);
    },
  );

  it('keeps a usable third page through repeated Total failures and recovery', async () => {
    const initial = { ...failedTotalPage('second-page-model'), page: 2, totalCount: 44 };
    const third = {
      ...failedTotalPage('third-page-model'),
      page: 3,
      totalCount: 44,
      hasMore: false,
    };
    const first = { ...sample(['first-page-model']), totalCount: 44, hasMore: true };
    const scope = { type: 'workspace' as const, id: 'ws-pinned' };
    initial.total.scope = { ...scope, source: 'default' };
    third.total.scope = { ...scope, source: 'explicit' };
    first.total.scope = { ...scope, source: 'explicit' };
    const query = vi
      .fn<ApiClient['getUsagePayg']>()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(third)
      .mockResolvedValueOnce(first);
    holder.client = makeMockApiClient({ getUsagePayg: query });
    const output = { initial: '', third: '', recovered: '', cachedSecond: '', cachedThird: '' };
    renderInteractiveSpy.mockImplementation(async (element) => {
      const props = element.props as import('../../../src/ui/UsageTable.js').UsageTableOptions;
      const initialPage = props.initialPage ?? 1;
      output.initial = usageOutputLines(props, props.initial, initialPage, 180).join('\n');
      const page = await props.loadPage(3);
      output.third = usageOutputLines(props, page, 3, 180).join('\n');
      output.recovered = usageOutputLines(props, await props.loadPage(1), 1, 180).join('\n');
      const cachedSecond = props.refreshPage!(props.initial, 2);
      output.cachedSecond = usageOutputLines(props, cachedSecond, 2, 180).join('\n');
      output.cachedThird = usageOutputLines(props, props.refreshPage!(page, 3), 3, 180).join('\n');
    });

    const result = await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--page', '2', '--format', 'table']),
    );
    expect(output.initial).toContain('second-page-model');
    expect(output.initial).toContain('Page 2/3');
    expect(output.initial).toContain(totalUnavailableWarning);
    expect(output.third).toContain('third-page-model');
    expect(output.third).toContain('Page 3/3');
    expect(output.third).toContain(totalUnavailableWarning);
    expect(output.third).toMatch(/^Workspace: .*\bdefault\b/m);
    expect(output.recovered).toContain('first-page-model');
    expect(output.cachedSecond).toContain('second-page-model');
    expect(output.cachedSecond).toContain('Page 2/3');
    expect(output.cachedThird).toContain('third-page-model');
    expect(output.cachedThird).toContain('Page 3/3');
    for (const text of [output.recovered, output.cachedSecond, output.cachedThird]) {
      expect(text).toContain('18014398509481986');
      expect(text).not.toMatch(/partial|unavailable|incomplete/i);
      expect(text).toMatch(/^Workspace: .*\bdefault\b/m);
    }
    expect(query.mock.calls.map(([options]) => options.page)).toEqual([2, 3, 1]);
    expect(query.mock.calls[1][0].workspaceId).toBe('ws-pinned');
    expect(query.mock.calls[2][0].workspaceId).toBe('ws-pinned');
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBeUndefined();
  });

  it('retains an unread page failure when another page restores Total', async () => {
    const initial = { ...failedTotalPage(), page: 2, totalCount: 44 };
    const query = vi
      .fn<ApiClient['getUsagePayg']>()
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new Error('Third page is still unavailable.'))
      .mockResolvedValueOnce({ ...sample(['previous-page-model']), totalCount: 44, hasMore: true });
    holder.client = makeMockApiClient({ getUsagePayg: query });
    let failure: unknown;
    let cachedOutput = '';
    renderInteractiveSpy.mockImplementation(async (element) => {
      const props = element.props as import('../../../src/ui/UsageTable.js').UsageTableOptions;
      try {
        await props.loadPage!(3);
      } catch (error) {
        failure = error;
      }
      await props.loadPage!(1);
      cachedOutput = usageOutputLines(props, props.refreshPage!(props.initial, 2), 2, 180).join(
        '\n',
      );
    });

    const result = await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--page', '2', '--format', 'table']),
    );

    expect(failure).toEqual(new Error('Third page is still unavailable.'));
    expect(cachedOutput).toContain('first-page-model');
    expect(cachedOutput).toContain('Page 2/3');
    expect(cachedOutput).toContain('18014398509481986');
    expect(cachedOutput).not.toContain(totalUnavailableWarning);
    expect(query.mock.calls.map(([options]) => options.page)).toEqual([2, 3, 1]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('Error (page 3): Could not load this page. Please try again later.');
  });

  it('clears the page error after an explicit successful retry also restores Total', async () => {
    const query = vi
      .fn<ApiClient['getUsagePayg']>()
      .mockResolvedValueOnce(failedTotalPage())
      .mockRejectedValueOnce(new Error('Second page temporarily unavailable.'))
      .mockResolvedValueOnce({ ...sample(['recovered-page-model']), page: 2, totalCount: 24 });
    holder.client = makeMockApiClient({ getUsagePayg: query });
    let failure: unknown;
    let output = '';
    renderInteractiveSpy.mockImplementation(async (element) => {
      const props = element.props as import('../../../src/ui/UsageTable.js').UsageTableOptions;
      try {
        await props.loadPage!(2);
      } catch (error) {
        failure = error;
      }
      output = usageOutputLines(props, await props.loadPage!(2), 2, 180).join('\n');
    });

    const result = await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );

    expect(failure).toEqual(new Error('Second page temporarily unavailable.'));
    expect(output).toContain('recovered-page-model');
    expect(output).toContain('18014398509481986');
    expect(output).not.toMatch(/partial|unavailable/i);
    expect(query.mock.calls.map(([options]) => options.page)).toEqual([1, 2, 2]);
    expect(result.exitCode).toBeUndefined();
    expect(result.stderr).toBe('');
  });

  it('complete first-page TTY results render statically with one query', async () => {
    const query = vi.fn(async () => sample());
    holder.client = makeMockApiClient({ getUsagePayg: query });
    await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );
    expect(renderStaticSpy).toHaveBeenCalledOnce();
    expect(renderStaticSpy).toHaveBeenCalledWith(expect.anything(), { trailingNewline: false });
    expect(renderInteractiveSpy).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledOnce();
  });
  it('empty TTY does not mount an interactive table', async () => {
    await withTerminalTty(true, true, () =>
      runCommand(buildPayg, ['usage', 'payg', '--format', 'table']),
    );
    expect(renderInteractiveSpy).not.toHaveBeenCalled();
    expect(renderStaticSpy).toHaveBeenCalledOnce();
  });
  it.each([10, 20, 50])('forwards filters and page size %s', async (pageSize) => {
    const query = vi.fn(
      async (_options: import('../../../src/types/usage-consumption.js').UsagePaygOptions) => ({
        ...sample(),
        totalCount: 24,
        hasMore: true,
      }),
    );
    holder.client = makeMockApiClient({ getUsagePayg: query });
    await runCommand(buildPayg, [
      'usage',
      'payg',
      '--model',
      'a',
      '--model',
      'b',
      '--model',
      'a',
      '--page',
      '2',
      '--page-size',
      String(pageSize),
      '--sort-order',
      'none',
      '--format',
      'json',
    ]);
    expect(query.mock.calls[0][0]).toMatchObject({
      models: ['a', 'b'],
      page: 2,
      pageSize,
      sortOrder: 'none',
    });
  });
  it.each(['0', '1', '2', '3', '5', '12', '25', '49', '51', '100', '1.5', 'NaN'])(
    'rejects page-size %s before querying',
    async (value) => {
      const query = vi.fn(
        async (_options: import('../../../src/types/usage-consumption.js').UsagePaygOptions) =>
          sample(),
      );
      holder.client = makeMockApiClient({ getUsagePayg: query });
      const r = await runCommand(buildPayg, [
        'usage',
        'payg',
        '--page-size',
        value,
        '--format',
        'json',
      ]);
      expect(r.exitCode).toBe(4);
      expect(JSON.parse(r.stderr).error).toMatchObject({
        code: 'INVALID_ARGUMENT',
        message: '--page-size must be one of: 10, 20, 50.',
      });
      expect(query).not.toHaveBeenCalled();
    },
  );
  it('partial response is retained with exit 1', async () => {
    const data = sample();
    data.meta = {
      ...data.meta,
      data_status: 'partial',
      warnings: ['Some total values are unavailable.'],
    };
    data.total.meta = data.meta;
    data.total.usage.push(
      { metric: 'seconds', unit: 'seconds', value: null },
      { metric: 'custom', unit: null, value: 2 },
    );
    holder.client = makeMockApiClient({ getUsagePayg: async () => data });
    const r = await runCommand(buildPayg, ['usage', 'payg', '--format', 'json']);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.stdout).pay_as_you_go.models).toHaveLength(2);
    const text = await runCommand(buildPayg, ['usage', 'payg', '--format', 'text']);
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain('Subtotal (partial)');
    expect(text.stdout).toMatch(/Tokens\s+│\s+custom \(unit N\/A\)/);
    expect(text.stdout).not.toContain('Duration');
    expect(text.stderr).toContain('Warning: Some total values are unavailable.');
  });
  it('query failure has nonzero exit and stderr', async () => {
    holder.client = makeMockApiClient({
      getUsagePayg: async () => {
        throw new Error('payg-fail');
      },
    });
    const r = await runCommand(buildPayg, ['usage', 'payg', '--format', 'json']);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('payg-fail');
  });
});
