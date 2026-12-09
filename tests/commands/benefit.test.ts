import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBenefitCommands } from '../../src/commands/benefit/index.js';
import { BenefitQuotaService } from '../../src/services/benefit-quota-service.js';
import { BenefitSafemodeService } from '../../src/services/benefit-safemode-service.js';
import { BenefitCouponService } from '../../src/services/benefit-coupon-service.js';
import {
  clearActiveBenefitPromptInterface,
  setActiveBenefitPromptInterface,
} from '../../src/commands/benefit/confirm.js';
import { CliError } from '../../src/utils/errors.js';
import { makeMockApiClient } from '../helpers/api-client.js';
import { runCommand } from '../helpers/run-command.js';
import {
  couponResult,
  parsedCoupon,
  quotaGroup,
  quotaInstance,
  quotaResult,
  statusResult,
} from '../helpers/benefit-result-fixtures.js';
import {
  coupon,
  instance,
  makeBenefitApi,
  OBSERVED_AT,
  page,
  template,
  type FlatRequest,
} from '../helpers/benefit-fixtures.js';

vi.mock('../../src/auth/credentials.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/auth/credentials.js')>()),
  ensureAuthenticated: vi.fn(),
}));

const inputDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const outputDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

function fixture(
  failure?: unknown,
  writeFailure?: unknown,
  refreshFailure?: unknown,
  batchResponse?: unknown,
  initialState: 'on' | 'off' = 'off',
) {
  let written = false;
  const api = makeBenefitApi(({ action }) => {
    if (failure) throw failure;
    if (written && refreshFailure && action === 'ListBailianFreetier') throw refreshFailure;
    if (action === 'ListBailianFreetier')
      return {
        Success: true,
        Data: [
          template(undefined, undefined, { Safemode: written ? 'on' : initialState }),
          template('quota-max', 'qwen-max', { Safemode: written ? 'on' : initialState }),
        ],
      };
    if (action === 'DescribeFqInstance')
      return page([instance(), instance('quota-max', 'qwen-max')]);
    if (action === 'DescribeCoupon') return page([coupon()]);
    if (action === 'SwitchSafemode' || action === 'BatchSwitchSafemode') {
      written = true;
      if (writeFailure) throw writeFailure;
      if (action === 'BatchSwitchSafemode' && batchResponse !== undefined) return batchResponse;
      return action === 'SwitchSafemode' ? { Success: true, Data: true } : {};
    }
    throw new Error(`Unexpected action: ${action}`);
  });
  const quota = new BenefitQuotaService(api.apiClient, async () => ({
    mapping: {
      'qwen-plus': 'quota-plus-intl',
      'qwen-alias': 'quota-plus-intl',
      'qwen-max': 'quota-max',
    },
    sort: [],
    categories: [],
  }));
  const safe = new BenefitSafemodeService(api.apiClient, quota);
  const coupons = new BenefitCouponService(api.apiClient);
  const facade = makeMockApiClient({
    benefitQuotaService: quota,
    benefitSafemodeService: safe,
    benefitCouponService: coupons,
  });
  const getClient = vi.fn(async () => facade);
  return {
    ...api,
    quota,
    safe,
    coupons,
    getClient,
    run: async (args: string[]) => {
      const directOutput: string[] = [];
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        directOutput.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
        return true;
      });
      try {
        const result = await runCommand(
          (program) => registerBenefitCommands(program, getClient),
          args,
        );
        return { ...result, stdout: directOutput.join('') + result.stdout };
      } finally {
        writeSpy.mockRestore();
      }
    },
  };
}

function writes(requests: FlatRequest[]) {
  return requests.filter(
    (request) => request.action === 'SwitchSafemode' || request.action === 'BatchSwitchSafemode',
  );
}

function paginatedFixture() {
  const test = fixture();
  vi.spyOn(test.quota, 'list').mockResolvedValue({
    data: quotaResult({
      items: Array.from({ length: 25 }, (_, index) =>
        quotaGroup({ modelCode: `model-${index}`, templateCode: `template-${index}` }),
      ),
      summary: {
        templateCount: 25,
        instanceCount: 25,
        eligible: 25,
        expired: 0,
        exhausted: 0,
        expiringSoon: 0,
        lowBalance: 0,
        unresolvedFilterGroups: 0,
      },
    }),
    error: null,
  });
  vi.spyOn(test.safe, 'status').mockResolvedValue({
    data: statusResult({
      items: Array.from({ length: 25 }, (_, index) => ({
        ...statusResult().items[0]!,
        modelCode: `model-${index}`,
        templateCode: `template-${index}`,
      })),
      summary: { models: 25, on: 0, off: 25, unknown: 0 },
    }),
    error: null,
  });
  vi.spyOn(test.coupons, 'list').mockResolvedValue({
    data: couponResult({
      items: Array.from({ length: 25 }, (_, index) =>
        parsedCoupon({ couponNo: `coupon-${index}`, couponId: `coupon-id-${index}` }),
      ),
      totalCount: 25,
      summary: { observedCount: 25 },
    }),
    error: null,
  });
  return test;
}

const queryCommands = [
  ['benefit', 'free-tier'],
  ['benefit', 'free-tier', 'free-quota-only', 'status'],
  ['benefit', 'coupon'],
];

function activePrompt(answer: string) {
  const active = {
    output: process.stdout as NodeJS.WritableStream,
    question: vi.fn((query: string, callback: (value: string) => void) => {
      active.output.write(query);
      callback(answer);
    }),
  };
  setActiveBenefitPromptInterface(active);
  return active.question;
}

describe('benefit command interface', () => {
  beforeEach(() => {
    clearActiveBenefitPromptInterface();
    Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: false });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(OBSERVED_AT);
  });
  afterEach(() => {
    clearActiveBenefitPromptInterface();
    if (inputDescriptor) Object.defineProperty(process.stdin, 'isTTY', inputDescriptor);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
    if (outputDescriptor) Object.defineProperty(process.stdout, 'isTTY', outputDescriptor);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    vi.useRealTimers();
  });

  it.each<{ args: string[] }>([
    { args: ['benefit'] },
    { args: ['benefit', '--help'] },
    { args: ['benefit', 'free-tier', 'free-quota-only'] },
    { args: ['benefit', 'free-tier', '--help'] },
    { args: ['benefit', 'coupon', '--help'] },
  ])('shows help without authenticating or requesting: %j', async ({ args }) => {
    const test = fixture();
    const result = await test.run(args);
    expect(result.exitCode ?? 0).toBe(0);
    expect(test.getClient).not.toHaveBeenCalled();
    expect(test.requests).toEqual([]);
  });

  it('queries current model quotas with exact flags and one parseable JSON object', async () => {
    const test = fixture();
    const result = await test.run([
      'benefit',
      'free-tier',
      '--model',
      'qwen-plus',
      '--status',
      'eligible',
      '--format',
      'json',
    ]);
    expect(result.exitCode ?? 0).toBe(0);
    const parsed = JSON.parse(result.stdout) as {
      items: { modelCode: string }[];
      filters: unknown;
    };
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.modelCode).toBe('qwen-plus');
    expect(parsed.filters).toEqual({ model: 'qwen-plus', status: 'eligible' });
    expect(result.stderr).toBe('');
  });

  it.each(queryCommands)(
    'paginates the query %s with twenty items and whole-range summaries',
    async (...command) => {
      const test = paginatedFixture();
      const first = await test.run([...command, '--format', 'json']);
      const firstData = JSON.parse(first.stdout);
      expect(first.exitCode ?? 0).toBe(0);
      expect(firstData.items).toHaveLength(20);
      expect(firstData.pagination).toEqual({
        page: 1,
        pageSize: 20,
        total: 25,
        totalPages: 2,
        all: false,
      });
      const second = await test.run([...command, '--page', '2', '--format', 'json']);
      const secondData = JSON.parse(second.stdout);
      expect(secondData.items).toHaveLength(5);
      expect(secondData.pagination).toEqual({
        page: 2,
        pageSize: 20,
        total: 25,
        totalPages: 2,
        all: false,
      });
      expect(secondData.summary).toEqual(firstData.summary);
      const custom = JSON.parse(
        (await test.run([...command, '--page', '3', '--page-size', '10', '--format', 'json']))
          .stdout,
      );
      expect(custom.items).toHaveLength(5);
      expect(custom.pagination).toEqual({
        page: 3,
        pageSize: 10,
        total: 25,
        totalPages: 3,
        all: false,
      });
      const all = JSON.parse(
        (await test.run([...command, '--all', '--page', '99', '--format', 'json'])).stdout,
      );
      expect(all.items).toHaveLength(25);
      expect(all.pagination).toEqual({
        page: 1,
        pageSize: 25,
        total: 25,
        totalPages: 1,
        all: true,
      });
      expect(all.summary).toEqual(firstData.summary);
      const past = JSON.parse(
        (await test.run([...command, '--page', '3', '--format', 'json'])).stdout,
      );
      expect(past.items).toEqual([]);
      expect(past.pagination.page).toBe(3);
    },
  );

  it.each(queryCommands)(
    'rejects non-JSON query --all before acquiring a client: %s',
    async (...command) => {
      for (const format of ['text', 'table']) {
        const test = fixture();
        const result = await test.run([...command, '--all', '--format', format]);
        expect(result.exitCode).toBe(4);
        expect(result.stdout).toBe('');
        expect(test.getClient).not.toHaveBeenCalled();
        expect(test.requests).toEqual([]);
      }
    },
  );

  it('explicit page size counts grant rows and keeps unresolved rows in the same sequence', async () => {
    const test = fixture();
    const data = quotaResult({
      items: [
        quotaGroup({
          modelCode: 'known-a',
          instances: [
            quotaInstance({ instanceName: 'first-grant' }),
            quotaInstance({ instanceName: 'second-grant' }),
          ],
        }),
        quotaGroup({ modelCode: 'known-b' }),
      ],
      unresolvedItems: [
        quotaGroup({
          modelCode: null,
          templateCode: 'unknown-a',
          instances: [quotaInstance({ instanceName: 'unresolved-first' })],
        }),
        quotaGroup({
          modelCode: null,
          templateCode: 'unknown-b',
          instances: [quotaInstance({ instanceName: 'unresolved-second' })],
        }),
      ],
    });
    const original = structuredClone(data);
    const quotaQuery = vi.spyOn(test.quota, 'list').mockResolvedValue({ data, error: null });
    const first = JSON.parse(
      (
        await test.run([
          'benefit',
          'free-tier',
          '--models',
          'known-a,known-b,known-a',
          '--page-size',
          '3',
          '--format',
          'json',
        ])
      ).stdout,
    );
    expect(quotaQuery).toHaveBeenCalledWith(
      expect.objectContaining({ models: ['known-a', 'known-b'] }),
    );
    expect(first.items.map((item: { modelCode: string }) => item.modelCode)).toEqual([
      'known-a',
      'known-a',
      'known-b',
    ]);
    expect(first.items[1]).toMatchObject({ instanceName: 'second-grant' });
    expect(first.items[0]).not.toHaveProperty('templateCode');
    expect(first.items[0].raw).not.toHaveProperty('Template');
    expect(first.unresolvedItems).toEqual([]);
    const second = JSON.parse(
      (
        await test.run([
          'benefit',
          'free-tier',
          '--page',
          '2',
          '--page-size',
          '3',
          '--format',
          'json',
        ])
      ).stdout,
    );
    expect(second.items).toEqual([]);
    expect(
      second.unresolvedItems.map((item: { instanceName: string }) => item.instanceName),
    ).toEqual(['unresolved-first', 'unresolved-second']);
    expect(second.pagination).toEqual({
      page: 2,
      pageSize: 3,
      total: 5,
      totalPages: 2,
      all: false,
    });
    expect(data).toEqual(original);
  });

  it('uses paginated JSON for non-TTY auto and paginated public text for explicit text', async () => {
    const test = paginatedFixture();
    const auto = JSON.parse((await test.run(['benefit', 'free-tier'])).stdout);
    expect(auto.items).toHaveLength(20);
    expect(auto.pagination.pageSize).toBe(20);
    const text = await test.run(['benefit', 'free-tier', '--page', '2', '--format', 'text']);
    expect(text.stdout).toContain('model-20');
    expect(text.stdout).toContain('model-24');
    expect(text.stdout).not.toMatch(/\bmodel-0\b/);
    expect(text.stdout).not.toContain('Template:');
    expect(text.stdout).not.toContain('Instance:');
    expect(text.stdout).toContain('Page 2/2 (25 items)');
  });

  it('uses static table output without raw keyboard input when only stdout is a TTY', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    const test = fixture();
    const result = await test.run(['benefit', 'free-tier', '--format', 'table']);
    expect(result.exitCode ?? 0).toBe(0);
    expect(result.stdout).toContain('qwen-plus');
    expect(result.stdout).toContain('Remaining');
    expect(result.stdout).not.toContain('next');
    expect(result.stderr).not.toContain('Raw mode');
  });

  it.each(['0', '-1', '1.5', 'unsafe'])(
    'rejects the unsafe table page %s before an API request',
    async (value) => {
      const test = fixture();
      const result = await test.run(['benefit', 'free-tier', '--page', value, '--format', 'json']);
      expect(result.exitCode).toBe(4);
      expect(test.requests).toEqual([]);
      expect(JSON.parse(result.stderr)).toHaveProperty('error');
      expect(result.stdout).toBe('');
    },
  );

  it('rejects old date options at the new query entry', async () => {
    const test = fixture();
    const result = await test.run(['benefit', 'free-tier', '--from', '2026-11-01']);
    expect(result.exitCode).not.toBe(0);
    expect(test.requests).toEqual([]);
  });

  it('queries status through its fourth command layer', async () => {
    const test = fixture();
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'status',
      '--model',
      'qwen-plus',
      '--format',
      'json',
    ]);
    expect(result.exitCode ?? 0).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      filters: { model: 'qwen-plus' },
      items: [{ modelCode: 'qwen-plus', status: 'off' }],
    });
    expect(writes(test.requests)).toEqual([]);
  });

  it('keeps coupon defaults and translates the selected type', async () => {
    const test = fixture();
    const result = await test.run(['benefit', 'coupon', '--type', 'voucher', '--format', 'json']);
    expect(result.exitCode ?? 0).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      filters: { status: 'active', type: 'voucher' },
      productCode: 'sfm',
      includeShare: false,
    });
    expect(test.requests[0]?.params).toMatchObject({
      Status: 'AVAILABLE',
      CouponType: 'VOUCHER',
      ProductCode: 'sfm',
      IncludeShare: false,
    });
  });

  it('sets one named model without asking for confirmation', async () => {
    const question = vi.fn((_query: string, callback: (answer: string) => void) => callback('n'));
    setActiveBenefitPromptInterface({ question, output: process.stdout });
    const test = fixture();
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'on',
      '--model',
      'qwen-plus',
      '--format',
      'json',
    ]);
    expect(result.exitCode ?? 0).toBe(0);
    expect(question).not.toHaveBeenCalled();
    expect(writes(test.requests)).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      scope: 'model',
      requestedState: 'on',
      outcome: 'success',
    });
  });

  it('executes an explicitly confirmed repeatable model list once', async () => {
    const test = fixture();
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'on',
      '--models',
      'qwen-plus,qwen-max',
      '--models',
      'qwen-plus',
      '--confirm',
      '--format',
      'json',
    ]);
    expect(result.exitCode ?? 0).toBe(0);
    expect(writes(test.requests)).toHaveLength(1);
    expect(writes(test.requests)[0]).toMatchObject({
      action: 'BatchSwitchSafemode',
      params: { TemplateCodeList: ['quota-plus-intl', 'quota-max'], Safemode: 'on' },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      scope: 'models',
      summary: { requestedModels: 2 },
      outcome: 'success',
    });
    expect(result.stderr).toBe('');
  });

  it('keeps set --all as a complete write scope in text and JSON output', async () => {
    for (const format of ['text', 'json']) {
      const test = fixture();
      const result = await test.run([
        'benefit',
        'free-tier',
        'free-quota-only',
        'set',
        'on',
        '--all',
        '--confirm',
        '--format',
        format,
      ]);
      expect(result.exitCode ?? 0).toBe(0);
      expect(writes(test.requests)).toHaveLength(1);
      if (format === 'json') {
        const data = JSON.parse(result.stdout);
        expect(data.scope).toBe('all');
        expect(data.items).toHaveLength(2);
        expect(data).not.toHaveProperty('pagination');
      } else {
        expect(result.stdout).toContain('Updated');
        expect(result.stdout).not.toContain('observed_target');
      }
    }
  });

  it('keeps an unassociated service failure nonzero without adding it to model failures', async () => {
    const test = fixture(undefined, undefined, undefined, {
      Data: [
        {
          TemplateCode: 'outside-visible-scope',
          ErrorCode: 'SERVICE_DENIED',
          ErrorMessage: 'External processing denied',
        },
      ],
      Other: { success: 2, failed: 1, ignore: 0 },
    });
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'on',
      '--all',
      '--confirm',
      '--format',
      'text',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('1 failure detail that could not be associated with a model');
    expect(result.stdout).not.toContain('without failure details');
    expect(result.stdout).toContain('External processing denied');
    expect(result.stdout).toContain('Recheck:');
    expect(result.stdout).not.toContain('SERVICE_DENIED');
    expect(writes(test.requests)).toHaveLength(1);
  });

  it('shows exactly one missing failure detail even though the known failure has two aliases', async () => {
    const test = fixture(
      undefined,
      undefined,
      undefined,
      {
        Success: true,
        Data: [
          { TemplateCode: 'quota-plus-intl', ErrorCode: 'DENIED', ErrorMessage: 'Not allowed' },
        ],
        Other: { success: 0, ignore: 0, failed: 2 },
      },
      'on',
    );
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'off',
      '--models',
      'qwen-plus,qwen-alias,qwen-max',
      '--confirm',
      '--format',
      'text',
    ]);
    expect(result.exitCode).toBeGreaterThan(0);
    expect(result.stdout).toContain('Not allowed');
    expect(result.stdout).toMatch(
      /\b1 failed processing item\b|\b1\b[^\n]*(?:missing|without)[^\n]*detail/i,
    );
    expect(result.stdout).not.toMatch(
      /\b[02] failed processing items\b|\b[02]\b[^\n]*(?:missing|without)[^\n]*detail/i,
    );
    expect(writes(test.requests)).toHaveLength(1);
  });

  it('rejects a noninteractive batch without confirmation and performs zero writes', async () => {
    const test = fixture();
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'on',
      '--models',
      'qwen-plus',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(writes(test.requests)).toEqual([]);
    expect(JSON.parse(result.stderr)).toHaveProperty('error');
  });

  it('prints the prepared batch counts on stderr and returns structured cancellation on stdout', async () => {
    const question = activePrompt('n');
    const test = fixture(undefined, undefined, undefined, undefined, 'on');
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'off',
      '--models',
      'qwen-plus,qwen-alias,missing',
      '--format',
      'json',
    ]);
    expect(result.exitCode ?? 0, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      scope: 'models',
      requestedState: 'off',
      outcome: 'cancelled',
    });
    expect(result.stderr).toContain('Apply off to 3 selected models.');
    expect(result.stderr).not.toMatch(/template/i);
    expect(result.stderr).toMatch(/pay.as.you.go/i);
    expect(question).toHaveBeenCalledTimes(1);
    expect(writes(test.requests)).toEqual([]);
  });

  it('returns selected no-op results without asking for confirmation or refreshing', async () => {
    const question = activePrompt('n');
    const test = fixture();
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'off',
      '--models',
      'qwen-plus,qwen-alias',
      '--format',
      'json',
    ]);
    expect(result.exitCode ?? 0).toBe(0);
    const data = JSON.parse(result.stdout);
    expect(data.items).toHaveLength(2);
    expect(data.items[0]).toMatchObject({
      modelCode: 'qwen-plus',
      result: 'unchanged',
      submitted: false,
      from: 'off',
      to: 'off',
    });
    expect(data.items[1]).toMatchObject({
      modelCode: 'qwen-alias',
      result: 'unchanged',
      submitted: false,
      from: 'off',
      to: 'off',
    });
    expect(data.afterObservedAt).toBeNull();
    expect(question).not.toHaveBeenCalled();
    expect(writes(test.requests)).toEqual([]);
    expect(
      test.requests.filter((request) => request.action === 'ListBailianFreetier'),
    ).toHaveLength(1);
  });

  it.each(queryCommands)(
    'omits human page information for genuinely empty query %s',
    async (...command) => {
      const test = paginatedFixture();
      vi.spyOn(test.quota, 'list').mockResolvedValue({
        data: quotaResult({ items: [] }),
        error: null,
      });
      vi.spyOn(test.safe, 'status').mockResolvedValue({
        data: statusResult({ items: [] }),
        error: null,
      });
      vi.spyOn(test.coupons, 'list').mockResolvedValue({
        data: couponResult({ items: [] }),
        error: null,
      });
      const result = await test.run([...command, '--format', 'text']);
      expect(result.exitCode ?? 0).toBe(0);
      expect(result.stdout).not.toContain('Page ');
      const json = JSON.parse((await test.run([...command, '--format', 'json'])).stdout);
      expect(json.items).toEqual([]);
      expect(json.pagination.total).toBe(0);
      const nonempty = paginatedFixture();
      const outOfRange = await nonempty.run([...command, '--page', '99', '--format', 'text']);
      expect(outOfRange.stdout).toContain('Page 99/2 (25 items)');
    },
  );

  it('accepts an active REPL y answer while keeping stdout purely JSON', async () => {
    const question = activePrompt('y');
    const test = fixture();
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'on',
      '--all',
      '--format',
      'json',
    ]);
    expect(result.exitCode ?? 0).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ scope: 'all', outcome: 'success' });
    expect(result.stderr).toMatch(/continue/i);
    expect(question).toHaveBeenCalledTimes(1);
    expect(writes(test.requests)).toHaveLength(1);
  });

  it.each<{ args: string[] }>([
    { args: ['set', 'on'] },
    { args: ['set', 'invalid', '--model', 'qwen-plus'] },
    { args: ['set', 'on', '--model', 'qwen-plus', '--all'] },
    { args: ['set', 'on', '--models', 'qwen-plus,,qwen-max', '--confirm'] },
  ])('rejects invalid set parameters without a write: %j', async ({ args }) => {
    const test = fixture();
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      ...args,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(writes(test.requests)).toEqual([]);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toHaveProperty('error');
  });

  it('keeps a query failure on one parseable stderr JSON channel without migration prose', async () => {
    const test = fixture(new Error('API unavailable'));
    const result = await test.run(['benefit', 'coupon', '--format', 'json']);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      collectionCompleteness: 'incomplete',
      diagnostics: [{ code: 'BENEFIT_REQUEST_FAILED' }],
    });
    expect(JSON.parse(result.stderr)).toHaveProperty('error');
    expect(result.stderr).not.toContain('For current model free quotas');
    expect(writes(test.requests)).toEqual([]);
  });

  it('preserves account refusal and payment navigation for a mixed selected batch', async () => {
    const test = fixture(undefined, undefined, undefined, {
      Success: false,
      Code: 'ACCOUNT_NOT_COMPLETE',
      Message: 'Complete account information',
      Data: [],
    });
    const result = await test.run([
      'benefit',
      'free-tier',
      'free-quota-only',
      'set',
      'on',
      '--models',
      'qwen-plus,missing',
      '--confirm',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: {
        code: 'ACCOUNT_NOT_COMPLETE',
        hint: expect.stringContaining('https://home.qwencloud.com/billing/overview'),
      },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ modelCode: 'missing', result: 'failed' }),
      ]),
    });
    expect(writes(test.requests)).toHaveLength(1);
  });

  it.each(['write', 'refresh'])(
    'keeps a mixed batch %s network error classified as exit three',
    async (stage) => {
      const failure = new CliError({
        code: 'NETWORK_ERROR',
        message: 'Request unavailable',
        exitCode: 3,
      });
      const test =
        stage === 'write' ? fixture(undefined, failure) : fixture(undefined, undefined, failure);
      const result = await test.run([
        'benefit',
        'free-tier',
        'free-quota-only',
        'set',
        'on',
        '--models',
        'qwen-plus,missing',
        '--confirm',
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(3);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'NETWORK_ERROR' } });
      expect(JSON.parse(result.stdout)).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({ modelCode: 'missing', result: 'failed' }),
        ]),
      });
      expect(writes(test.requests)).toHaveLength(1);
    },
  );

  it.each<[2 | 3, string]>([
    [2, 'AUTH_EXPIRED'],
    [3, 'NETWORK_ERROR'],
  ])('preserves the typed query exit code %s and error code %s', async (exitCode, code) => {
    const failure = new CliError({ code, message: 'Request unavailable', exitCode });
    const test = fixture();
    test.getClient.mockRejectedValue(failure);
    const result = await test.run(['benefit', 'free-tier', '--format', 'json']);
    expect(result.exitCode).toBe(exitCode);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
    expect(result.stdout).toBe('');
    expect(test.requests).toEqual([]);
  });
});
