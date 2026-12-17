import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBenefitCommands } from '../../src/commands/benefit/index.js';
import { BenefitQuotaService } from '../../src/services/benefit-quota-service.js';
import { BenefitSafemodeService } from '../../src/services/benefit-safemode-service.js';
import { BenefitCouponService } from '../../src/services/benefit-coupon-service.js';
import {
  clearActiveBenefitPromptInterface,
  setActiveBenefitPromptInterface,
} from '../../src/commands/benefit/confirm.js';
import { CliError, networkError } from '../../src/utils/errors.js';
import { makeMockApiClient } from '../helpers/api-client.js';
import { runCommand } from '../helpers/run-command.js';
import {
  couponResult,
  parsedCoupon,
  quotaGroup,
  quotaInstance,
  quotaResult,
  statusResult,
  switchResult,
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
  reads?: {
    templates: (written: boolean) => ReturnType<typeof template>[];
    instances: (
      written: boolean,
      pageNumber: number,
      templateCodes: string[],
    ) => ReturnType<typeof page>;
  },
) {
  let written = false;
  const api = makeBenefitApi(({ action, params }) => {
    if (failure) throw failure;
    if (written && refreshFailure && action === 'ListBailianFreetier') throw refreshFailure;
    if (action === 'ListBailianFreetier')
      return {
        Success: true,
        Data: reads?.templates(written) ?? [
          template(undefined, undefined, { Safemode: written ? 'on' : initialState }),
          template('quota-max', 'qwen-max', { Safemode: written ? 'on' : initialState }),
        ],
      };
    if (action === 'DescribeFqInstance')
      return (
        reads?.instances(written, Number(params?.PageNum), params?.TemplateCodes as string[]) ??
        page([instance(), instance('quota-max', 'qwen-max')])
      );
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

function namedQuotaFixture(
  initialState: 'on' | 'off',
  targetState: 'on' | 'off',
  {
    secondTemplate = 'quota-plus-intl',
    secondState = 'on',
    secondSupportSafe = true,
    conflictingSecondModel,
    firstStatus = 'valid',
    additionalGrantTemplates = [],
    batchResponse = { Success: true, Data: [] },
  }: {
    secondTemplate?: string;
    secondState?: 'on' | 'off';
    secondSupportSafe?: boolean;
    conflictingSecondModel?: string;
    firstStatus?: 'valid' | 'expire';
    additionalGrantTemplates?: string[];
    batchResponse?: unknown;
  } = {},
) {
  const instances = [
    instance(undefined, undefined, { Status: firstStatus }),
    instance(secondTemplate, 'qwen-plus', { InstanceName: 'second-grant', Status: 'expire' }),
  ];
  if (conflictingSecondModel) {
    instances.push(
      instance(secondTemplate, conflictingSecondModel, { InstanceName: 'conflicting-grant' }),
    );
  }
  for (const [index, code] of additionalGrantTemplates.entries()) {
    instances.push(instance(code, 'qwen-plus', { InstanceName: `additional-grant-${index}` }));
  }
  return fixture(undefined, undefined, undefined, batchResponse, initialState, {
    templates: (written) => {
      const templates = [
        template(undefined, undefined, { Safemode: written ? targetState : initialState }),
      ];
      for (const code of new Set([secondTemplate, ...additionalGrantTemplates])) {
        if (code !== 'quota-plus-intl') {
          templates.push(
            template(code, 'qwen-plus', {
              Safemode: code === secondTemplate ? secondState : 'on',
              SupportSafe: code === secondTemplate ? secondSupportSafe : true,
            }),
          );
        }
      }
      return templates;
    },
    instances: (_written, pageNumber) => page(instances, pageNumber),
  });
}

interface QuotaShard {
  templates: ReturnType<typeof template>[];
  instances: ReturnType<typeof instance>[];
  retryInstances?: ReturnType<typeof instance>[];
  retryCompletes?: boolean;
}

function shortQuotaPageFixture(complete: QuotaShard, short: QuotaShard, updatedCode: string) {
  const templatesPerShard = 40;
  const padding = Array.from(
    { length: templatesPerShard - complete.templates.length },
    (_, index) => template(`padding-${index}`, `unused-model-${index}`),
  );
  const templates = [...complete.templates, ...padding, ...short.templates];
  let shortReads = 0;
  return fixture(undefined, undefined, undefined, { Success: true, Data: [] }, 'on', {
    templates: (written) =>
      templates.map((setting) =>
        written && setting.TemplateCode === updatedCode ? { ...setting, Safemode: 'off' } : setting,
      ),
    instances: (written, pageNumber, codes) => {
      const isShort = short.templates.some(({ TemplateCode }) =>
        codes.includes(String(TemplateCode)),
      );
      if (!isShort) return page(complete.instances, pageNumber);
      if (pageNumber === 1) shortReads += 1;
      const rows = shortReads > 1 ? (short.retryInstances ?? short.instances) : short.instances;
      const completeRetry = short.retryCompletes && shortReads > 1;
      const totalCount = completeRetry || written ? rows.length : short.instances.length + 1;
      return page(pageNumber === 1 ? rows : [], pageNumber, totalCount);
    },
  });
}

function shortPageDisableFixture(
  scope: 'target' | 'unobserved' | 'unrelated',
  initialState: 'on' | 'off' = 'on',
  recoverMultipleGrants = false,
) {
  const target: QuotaShard = {
    templates: [template(undefined, undefined, { Safemode: initialState })],
    instances: [instance()],
  };
  if (scope === 'target') {
    if (recoverMultipleGrants) {
      target.retryCompletes = true;
      target.retryInstances = [
        instance(),
        instance(undefined, undefined, { InstanceName: 'second-grant' }),
      ];
    }
    return shortQuotaPageFixture({ templates: [], instances: [] }, target, 'quota-plus-intl');
  }
  const short = {
    templates: [template('quota-max', 'qwen-max')],
    instances: [instance('quota-max', 'qwen-max')],
  };
  if (scope === 'unobserved') {
    short.templates.push(template('unknown-setting', '', { TemplateName: null, Safemode: 'on' }));
  }
  return shortQuotaPageFixture(target, short, 'quota-plus-intl');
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
      summary: { models: 25, modelCount: 25, settingCount: 25, on: 0, off: 25, unknown: 0 },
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
const switchSet = ['benefit', 'free-tier', 'free-quota-only', 'set'];

function activePrompt(answer: string, beforeAnswer?: () => void) {
  const active = {
    output: process.stdout as NodeJS.WritableStream,
    question: vi.fn((query: string, callback: (value: string) => void) => {
      active.output.write(query);
      beforeAnswer?.();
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
    const test = namedQuotaFixture('off', 'off', {
      secondTemplate: 'conflicting-setting',
      conflictingSecondModel: 'other-model',
    });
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
    const data = JSON.parse(result.stdout);
    expect.soft(data).toMatchObject({
      filters: { model: 'qwen-plus' },
      items: [{ modelCode: 'qwen-plus', status: 'off' }],
      summary: { models: 1, modelCount: 1, settingCount: 1, on: 0, off: 1, unknown: 0 },
    });
    expect(data.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'MODEL_ASSOCIATION_UNCONFIRMED',
        modelCode: 'qwen-plus',
        count: 1,
      }),
    );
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

  describe('benefit single-model confirmation', () => {
    const base = ['benefit', 'free-tier', 'free-quota-only', 'set'];

    it.each([
      { from: 'off', state: 'on', answer: 'y', outcome: 'success', writeCount: 1, warning: '' },
      {
        from: 'on',
        state: 'off',
        answer: 'n',
        outcome: 'cancelled',
        writeCount: 0,
        warning: 'Pay-as-you-go usage may continue after free quota is exhausted. ',
      },
    ] as const)(
      'confirms a named model with two grants on one template before switching $state',
      async ({ from, state, answer, outcome, writeCount, warning }) => {
        const test = namedQuotaFixture(from, state);
        const question = activePrompt(answer, () => expect(writes(test.requests)).toEqual([]));

        const result = await test.run([...base, state, '--model', 'qwen-plus', '--format', 'json']);

        expect(result.exitCode ?? 0, result.stderr).toBe(0);
        expect(question).toHaveBeenCalledTimes(1);
        expect(result.stderr).toContain(
          `This model has multiple free quota instances. This will turn Free quota only ${state} for this model. ${warning}Continue? [y/N]`,
        );
        const data = JSON.parse(result.stdout);
        expect(data).toMatchObject({
          scope: 'model',
          requestedState: state,
          outcome,
        });
        if (outcome === 'success') {
          expect(data.items).toHaveLength(1);
          expect(data.items[0]).toMatchObject({ from: 'off', to: 'on' });
          expect(data.items[0]).not.toHaveProperty('modelChanges');
        }
        expect(writes(test.requests)).toHaveLength(writeCount);
      },
    );

    it('requires --confirm for a named model with two grants and only one pending change', async () => {
      const test = namedQuotaFixture('off', 'on', { secondTemplate: 'already-on-template' });
      const args = [...base, 'on', '--model', 'qwen-plus', '--format', 'json'];

      const result = await test.run(args);

      expect(result.exitCode).toBe(4);
      expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
      expect(result.stderr).toContain('--confirm');
      expect(writes(test.requests)).toEqual([]);
    });

    it('bypasses the single-model prompt with explicit --confirm', async () => {
      const test = namedQuotaFixture('off', 'on', { secondTemplate: 'already-on-template' });
      const question = activePrompt('n');
      const args = [...base, 'on', '--model', 'qwen-plus', '--confirm', '--format', 'json'];

      const result = await test.run(args);

      expect(result.exitCode ?? 0, result.stderr).toBe(0);
      expect(question).not.toHaveBeenCalled();
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toMatchObject({ outcome: 'success' });
      expect(writes(test.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'on', TemplateCodeList: ['quota-plus-intl'] },
        },
      ]);
    });

    it('skips confirmation for a named model with two grants when no setting will change', async () => {
      const test = namedQuotaFixture('off', 'off');

      const result = await test.run([...base, 'off', '--model', 'qwen-plus', '--format', 'json']);

      expect(result.exitCode ?? 0, result.stderr).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout).items[0]).toMatchObject({
        result: 'unchanged',
        submitted: false,
      });
      expect(writes(test.requests)).toEqual([]);
    });

    it('preserves an ineligible single-model result with two expired grants', async () => {
      const test = namedQuotaFixture('off', 'on', { firstStatus: 'expire' });

      const result = await test.run([...base, 'on', '--model', 'qwen-plus', '--format', 'json']);

      expect(result.exitCode).toBeGreaterThan(0);
      expect(JSON.parse(result.stderr).error.code).toBe('BENEFIT_SWITCH_NOT_ALLOWED');
      expect(JSON.parse(result.stdout).items[0]).toMatchObject({
        result: 'failed',
        submitted: false,
      });
      expect(writes(test.requests)).toEqual([]);
    });

    it.each([
      { scope: 'target', confirm: false, initialState: 'on' },
      { scope: 'target', confirm: false, initialState: 'off' },
      { scope: 'target', confirm: true, initialState: 'on' },
      { scope: 'unobserved', confirm: true, initialState: 'on' },
      { scope: 'unrelated', confirm: true, initialState: 'on' },
    ] as const)(
      'skips named writes when the $scope quota page remains short (confirm: $confirm, current: $initialState)',
      async ({ scope, confirm, initialState }) => {
        const test = shortPageDisableFixture(scope, initialState);
        const question = activePrompt('n');
        const result = await test.run([
          ...base,
          'off',
          '--model',
          'qwen-plus',
          ...(confirm ? ['--confirm'] : []),
          '--format',
          'json',
        ]);

        expect.soft(result.exitCode ?? 0, result.stderr).toBe(0);
        expect.soft(question).not.toHaveBeenCalled();
        expect.soft(writes(test.requests)).toEqual([]);
        expect(JSON.parse(result.stdout)).toMatchObject({
          resultCompleteness: 'incomplete',
          items: [
            {
              modelCode: 'qwen-plus',
              result: 'skipped',
              submitted: false,
              switchReason: 'quota_incomplete',
              error: null,
            },
          ],
        });
      },
    );

    it.each([
      { answer: 'n', outcome: 'cancelled', writeCount: 0 },
      { answer: 'y', outcome: 'success', writeCount: 1 },
    ] as const)(
      'confirms multiple grants found on a complete quota reread ($answer)',
      async ({ answer, outcome, writeCount }) => {
        const test = shortPageDisableFixture('target', 'on', true);
        const question = activePrompt(answer, () => expect(writes(test.requests)).toEqual([]));
        const result = await test.run([...base, 'off', '--model', 'qwen-plus', '--format', 'json']);

        expect(result.exitCode ?? 0, result.stderr).toBe(0);
        expect(question).toHaveBeenCalledTimes(1);
        expect(result.stderr).toContain('multiple free quota instances');
        expect(result.stderr).toContain(
          'Pay-as-you-go usage may continue after free quota is exhausted.',
        );
        expect(JSON.parse(result.stdout).outcome).toBe(outcome);
        const expectedWrite = {
          action: 'SwitchSafemode',
          params: { templateCode: 'quota-plus-intl', safemode: 'off' },
        };
        expect(writes(test.requests)).toMatchObject(writeCount === 1 ? [expectedWrite] : []);
      },
    );
  });

  it.each(['conflicting', 'conflict-missing-on-retry', 'unrelated'] as const)(
    'rejects an observed conflict and also skips its peer when a quota page remains short (%s shard)',
    async (scope) => {
      const selected = {
        templates: [
          template(undefined, undefined, { Safemode: 'on' }),
          template('quota-max', 'qwen-max', { Safemode: 'on' }),
        ],
        instances: [instance(), instance('quota-max', 'qwen-max')],
      };
      const conflict = {
        templates: [template('conflicting-setting', 'qwen-plus', { Safemode: 'on' })],
        instances: [
          instance('conflicting-setting', 'qwen-plus', { InstanceName: 'plus-grant' }),
          instance('conflicting-setting', 'other-model', { InstanceName: 'other-grant' }),
        ],
        retryInstances:
          scope === 'conflict-missing-on-retry'
            ? [instance('conflicting-setting', 'qwen-plus', { InstanceName: 'plus-grant' })]
            : undefined,
      };
      const unrelated = {
        templates: [template('unrelated-setting', 'unrelated-model')],
        instances: [instance('unrelated-setting', 'unrelated-model')],
      };
      const withShortPage = () =>
        scope !== 'unrelated'
          ? shortQuotaPageFixture(selected, conflict, 'quota-max')
          : shortQuotaPageFixture(
              {
                templates: [...selected.templates, ...conflict.templates],
                instances: [...selected.instances, ...conflict.instances],
              },
              unrelated,
              'quota-max',
            );
      const test = withShortPage();
      const result = await test.run([
        ...switchSet,
        'off',
        '--models',
        'qwen-plus,qwen-max',
        '--confirm',
        '--format',
        'json',
      ]);

      expect.soft(result.exitCode).toBe(1);
      if (scope === 'conflict-missing-on-retry') {
        const reads = test.requests.filter(
          ({ action, params }) =>
            action === 'DescribeFqInstance' &&
            params?.PageNum === 1 &&
            (params.TemplateCodes as string[]).includes('conflicting-setting'),
        );
        expect.soft(reads).toHaveLength(2);
      }
      expect.soft(writes(test.requests)).toEqual([]);
      expect.soft(JSON.parse(result.stdout)).toMatchObject({
        resultCompleteness: 'incomplete',
        items: [
          {
            modelCode: 'qwen-plus',
            result: 'failed',
            submitted: false,
            error: { code: 'MODEL_UNRESOLVED' },
          },
          {
            modelCode: 'qwen-max',
            result: 'skipped',
            submitted: false,
            switchReason: 'quota_incomplete',
          },
        ],
      });

      const single = withShortPage();
      const rejected = await single.run([
        ...switchSet,
        'off',
        '--model',
        'qwen-plus',
        '--confirm',
        '--format',
        'json',
      ]);

      expect.soft(rejected.exitCode).toBe(1);
      expect.soft(rejected.stderr).toContain('MODEL_UNRESOLVED');
      expect.soft(writes(single.requests)).toEqual([]);
      expect(JSON.parse(rejected.stdout)).toMatchObject({
        outcome: 'failed',
        items: [
          {
            modelCode: 'qwen-plus',
            result: 'failed',
            submitted: false,
            error: { code: 'MODEL_UNRESOLVED' },
          },
        ],
      });
    },
  );

  it.each(['short', 'complete'] as const)(
    'retains an ownership conflict across verified pages after HTTP 503 and a %s retry',
    async (retryResult) => {
      const pageSize = 80;
      const totalCount = 2 * pageSize + 1;
      const healthyRow = instance('quota-max', 'qwen-max', { InstanceName: 'healthy-grant' });
      const baseRows = [
        instance(),
        instance('conflicting-setting', 'qwen-plus', { InstanceName: 'plus-grant' }),
        healthyRow,
      ];
      const peerRows = Array.from({ length: 2 * pageSize }, (_, index) => ({
        ...healthyRow,
        InstanceName: `healthy-grant-${index}`,
      }));
      const firstPageRows = [...baseRows, ...peerRows.slice(0, pageSize - baseRows.length)];
      const secondPageRows = peerRows.slice(pageSize);
      const conflict = instance('conflicting-setting', 'other-model', {
        InstanceName: 'conflicting-grant',
      });
      const tail = { ...healthyRow, InstanceName: 'healthy-grant-last' };
      const pages: number[] = [];
      const test = fixture(undefined, undefined, undefined, { Success: true, Data: [] }, 'off', {
        templates: (written) => [
          template(),
          template('conflicting-setting', 'qwen-plus'),
          template('quota-max', 'qwen-max', { Safemode: written ? 'on' : 'off' }),
        ],
        instances: (written, pageNumber) => {
          if (written) return page(baseRows);
          pages.push(pageNumber);
          if (pages.length === 3) throw networkError('HTTP 503: Service Unavailable');
          const rows = [
            firstPageRows,
            pages.length === 2 ? [conflict, ...secondPageRows.slice(1)] : secondPageRows,
            retryResult === 'complete' ? [tail] : [],
          ];
          return page(rows[pageNumber - 1], pageNumber, totalCount);
        },
      });
      const result = await test.run([
        ...switchSet,
        'on',
        '--models',
        'qwen-plus,qwen-alias,qwen-max',
        '--confirm',
        '--format',
        'json',
      ]);

      expect(pages).toEqual([1, 2, 3, 1, 2, 3]);
      expect.soft(result.exitCode).toBe(1);
      const recovered = retryResult === 'complete';
      expect.soft(writes(test.requests)).toMatchObject(
        recovered
          ? [
              {
                action: 'BatchSwitchSafemode',
                params: { Safemode: 'on', TemplateCodeList: ['quota-max'] },
              },
            ]
          : [],
      );
      const data = JSON.parse(result.stdout);
      expect(data.items).toMatchObject([
        { modelCode: 'qwen-plus', submitted: false, error: { code: 'MODEL_UNRESOLVED' } },
        { modelCode: 'qwen-alias', submitted: false, error: { code: 'MODEL_UNRESOLVED' } },
        recovered
          ? { modelCode: 'qwen-max', submitted: true, result: 'observed_target' }
          : {
              modelCode: 'qwen-max',
              submitted: false,
              result: 'skipped',
              switchReason: 'quota_incomplete',
            },
      ]);
      if (!recovered) expect(data.resultCompleteness).toBe('incomplete');
    },
  );

  it.each([
    {
      scope: '--models',
      input: 'qwen-plus,qwen-alias,other-model,qwen-max',
      conflictCode: 'conflicting-setting',
    },
    { scope: '--model', input: 'qwen-alias', conflictCode: 'conflicting-setting' },
    { scope: '--model', input: 'qwen-alias', conflictCode: 'quota-plus-intl' },
  ])(
    'rejects names that resolve to a conflicted owner ($scope $input, conflict: $conflictCode)',
    async ({ scope, input, conflictCode }) => {
      const instances = [
        instance(conflictCode, 'qwen-plus', { InstanceName: 'first-grant' }),
        instance(conflictCode, 'other-model', { InstanceName: 'second-grant' }),
        instance('other-model-setting', 'other-model', { InstanceName: 'other-model-grant' }),
        instance('quota-max', 'healthy-owner', { InstanceName: 'healthy-grant' }),
      ];
      if (conflictCode !== 'quota-plus-intl') instances.push(instance());
      const test = fixture(undefined, undefined, undefined, { Success: true, Data: [] }, 'off', {
        templates: (written) => [
          template(),
          ...(conflictCode !== 'quota-plus-intl' ? [template(conflictCode, 'qwen-plus')] : []),
          template('other-model-setting', 'other-model'),
          template('quota-max', 'healthy-owner', { Safemode: written ? 'on' : 'off' }),
        ],
        instances: (_written, pageNumber) => page(instances, pageNumber),
      });
      const result = await test.run([
        ...switchSet,
        'on',
        scope,
        input,
        '--confirm',
        '--format',
        'json',
      ]);

      expect.soft(result.exitCode).toBe(1);
      const data = JSON.parse(result.stdout);
      if (scope === '--model') {
        expect.soft(writes(test.requests)).toEqual([]);
        expect.soft(result.stderr).toContain('MODEL_UNRESOLVED');
        expect(data.items).toMatchObject([
          { modelCode: 'qwen-alias', submitted: false, error: { code: 'MODEL_UNRESOLVED' } },
        ]);
        return;
      }
      expect.soft(writes(test.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'on', TemplateCodeList: ['quota-max'] },
        },
      ]);
      expect(data).toMatchObject({
        outcome: 'partial_failure',
        items: [
          { modelCode: 'qwen-plus', submitted: false, error: { code: 'MODEL_UNRESOLVED' } },
          { modelCode: 'qwen-alias', submitted: false, error: { code: 'MODEL_UNRESOLVED' } },
          { modelCode: 'other-model', submitted: false, error: { code: 'MODEL_UNRESOLVED' } },
          { modelCode: 'qwen-max', submitted: true, result: 'observed_target' },
        ],
      });
    },
  );

  it.each(['json', 'text'] as const)(
    'reports each independent setting once in successful model-list %s output',
    async (format) => {
      const test = namedQuotaFixture('off', 'on', {
        secondTemplate: 'already-on-template',
        additionalGrantTemplates: ['quota-plus-intl', 'still-on-template'],
      });
      const result = await test.run([
        'benefit',
        'free-tier',
        'free-quota-only',
        'set',
        'on',
        '--models',
        'qwen-plus',
        '--confirm',
        '--format',
        format,
      ]);

      expect(result.exitCode ?? 0, result.stderr).toBe(0);
      expect(writes(test.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'on', TemplateCodeList: ['quota-plus-intl'] },
        },
      ]);
      expect(result.stdout).not.toContain('quota-plus-intl');
      expect(result.stdout).not.toContain('already-on-template');
      expect(result.stdout).not.toContain('still-on-template');
      if (format === 'text') {
        expect(result.stdout.match(/\bqwen-plus\b/g)).toHaveLength(1);
        expect(result.stdout).toContain('Settings');
        expect(result.stdout).toContain(
          'off → on (success), on → on (unchanged), on → on (unchanged)',
        );
        return;
      }
      const data = JSON.parse(result.stdout);
      expect(data.outcome).toBe('success');
      expect(data.items).toHaveLength(1);
      expect(data.items[0]).toMatchObject({ modelCode: 'qwen-plus', from: null, to: 'on' });
      expect(data.items[0].modelChanges?.settings).toEqual([
        {
          from: 'off',
          to: 'on',
          submitted: true,
          result: 'observed_target',
          switchReason: null,
          error: null,
        },
        {
          from: 'on',
          to: 'on',
          submitted: false,
          result: 'unchanged',
          switchReason: null,
          error: null,
        },
        {
          from: 'on',
          to: 'on',
          submitted: false,
          result: 'unchanged',
          switchReason: null,
          error: null,
        },
      ]);
    },
  );

  it('summarizes partially changed settings as one model in JSON and text', async () => {
    const test = fixture();
    const data = switchResult();
    const run = (format: string) =>
      test.run([
        'benefit',
        'free-tier',
        'free-quota-only',
        'set',
        'on',
        '--model',
        data.items[0].modelCode!,
        '--format',
        format,
      ]);
    const message = 'No valid free quota is available to enable this setting.';
    data.items.push({
      ...data.items[0],
      templateCode: 'another-quota',
      from: 'off',
      to: 'off',
      submitted: false,
      switchReason: 'no_valid_quota',
      result: 'failed',
      error: { code: 'BENEFIT_SWITCH_NOT_ALLOWED', message },
    });
    data.summary = { ...data.summary, observedChanged: 1, failed: 1 };
    data.outcome = 'partial_failure';
    const failure = new CliError({ code: 'BENEFIT_SWITCH_NOT_ALLOWED', message, exitCode: 1 });
    vi.spyOn(test.safe, 'set').mockResolvedValue({ data, error: failure });
    const json = await run('json');
    expect(json.exitCode).toBe(1);
    const result = JSON.parse(json.stdout);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      modelCode: data.items[0].modelCode,
      from: 'off',
      to: null,
      result: 'failed',
      modelChanges: { counts: { observed_target: 1, failed: 1 }, reasons: [message] },
    });
    expect(result.items[0]).not.toHaveProperty('templateCode');
    expect(json.stdout).not.toContain('another-quota');
    expect.soft(result.items[0].modelChanges?.settings).toEqual([
      {
        from: 'off',
        to: 'on',
        submitted: true,
        result: 'observed_target',
        switchReason: null,
        error: null,
      },
      {
        from: 'off',
        to: 'off',
        submitted: false,
        result: 'failed',
        switchReason: 'no_valid_quota',
        error: { code: 'BENEFIT_SWITCH_NOT_ALLOWED', message },
      },
    ]);

    const text = await run('text');
    expect(text.exitCode).toBe(1);
    expect(text.stdout).toContain('partially applied');
    expect(text.stdout).toMatch(/1 updated.*1 failed/);
    expect(text.stdout).not.toContain('another-quota');
    expect(text.stdout).toContain('Reason');
    expect(text.stdout).toContain(message);
    expect(text.stdout).toContain('Settings');
    expect(text.stdout).toContain('off → on (success), off → off (failed)');
  });

  it.each(['json', 'text'] as const)(
    'shows the unsupported reason for a failed, unsubmitted setting in %s',
    async (format) => {
      const test = namedQuotaFixture('off', 'on', {
        secondTemplate: 'unsupported-setting',
        secondState: 'off',
        secondSupportSafe: false,
      });
      const result = await test.run([
        ...switchSet,
        'on',
        '--model',
        'qwen-plus',
        '--confirm',
        '--format',
        format,
      ]);

      expect(result.exitCode).toBeGreaterThan(0);
      expect(writes(test.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'on', TemplateCodeList: ['quota-plus-intl'] },
        },
      ]);
      if (format === 'text') {
        expect.soft(result.stdout).toMatch(/unsupported model/i);
        expect(result.stdout).toContain(
          'The model does not meet the requirements for this free quota only change.',
        );
        return;
      }
      const error = JSON.parse(result.stderr).error;
      expect(error).toMatchObject({
        code: 'BENEFIT_SWITCH_NOT_ALLOWED',
        message: expect.any(String),
      });
      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: 'partial_failure',
        items: [
          {
            modelCode: 'qwen-plus',
            result: 'failed',
            modelChanges: {
              counts: { observed_target: 1, failed: 1 },
              eligibilityReasons: ['unsupported'],
              settings: [
                { from: 'off', to: 'on' },
                { from: 'off', to: 'off' },
              ],
            },
          },
        ],
      });
    },
  );

  it.each(['json', 'text'] as const)(
    'does not turn duplicate batch failure details for one named setting into an unassociated failure in %s',
    async (format) => {
      const test = namedQuotaFixture('off', 'off', {
        secondTemplate: 'already-on-template',
        batchResponse: {
          Success: true,
          Data: [
            { TemplateCode: 'quota-plus-intl', ErrorCode: 'DENIED', ErrorMessage: 'First denial' },
            { TemplateCode: 'quota-plus-intl', ErrorCode: 'DENIED', ErrorMessage: 'Second denial' },
          ],
          Other: { success: 0, ignore: 0, failed: 1 },
        },
      });
      const result = await test.run([
        ...switchSet,
        'on',
        '--model',
        'qwen-plus',
        '--confirm',
        '--format',
        format,
      ]);

      expect(result.exitCode).toBeGreaterThan(0);
      expect(writes(test.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'on', TemplateCodeList: ['quota-plus-intl'] },
        },
      ]);
      if (format === 'text') {
        expect(result.stdout).toMatch(/\b1 failed\b/);
        expect(result.stdout).toMatch(/(?:First|Second) denial/);
        expect(result.stdout).not.toMatch(
          /could not be associated|without failure details|did not return failure details/i,
        );
        return;
      }
      const data = JSON.parse(result.stdout);
      expect.soft(data.serverCounts?.failed).toBe(1);
      expect.soft(data.counts?.failed).toBe(2);
      expect(data.items).toMatchObject([
        {
          modelCode: 'qwen-plus',
          result: 'failed',
          modelChanges: {
            counts: { failed: 1 },
            settings: [
              {
                from: 'off',
                to: 'off',
                submitted: true,
                result: 'failed',
                error: {
                  code: 'DENIED',
                  message: expect.stringMatching(/(?:First|Second) denial/),
                },
              },
              { from: 'on', to: 'on', submitted: false, result: 'unchanged', error: null },
            ],
          },
        },
      ]);
      expect(data.diagnostics).not.toContainEqual(
        expect.objectContaining({ code: 'UNASSOCIATED_FAILURE' }),
      );
      expect(data.diagnostics).not.toContainEqual(
        expect.objectContaining({ code: 'BATCH_FAILURE_DETAILS_INCOMPLETE' }),
      );
    },
  );

  it.each([
    {
      scenario: 'unassociated failure',
      details: {
        Data: [
          { TemplateCode: 'unknown-setting', ErrorCode: 'DENIED', ErrorMessage: 'Not allowed' },
        ],
      },
      warning: /1 failure detail that could not be associated with a model/i,
    },
    {
      scenario: 'missing failure detail',
      details: {},
      warning: /1 failed processing item without failure details/i,
    },
  ])('shows a real $scenario for a named model', async ({ details, warning }) => {
    const test = namedQuotaFixture('off', 'off', {
      secondTemplate: 'already-on-template',
      batchResponse: { Success: true, ...details, Other: { success: 0, ignore: 0, failed: 1 } },
    });
    const result = await test.run([
      ...switchSet,
      'on',
      '--model',
      'qwen-plus',
      '--confirm',
      '--format',
      'text',
    ]);

    expect(result.exitCode).toBeGreaterThan(0);
    expect(result.stdout).toMatch(warning);
  });

  it.each(['json', 'text'] as const)(
    'reports a partial failure when a selected model has an update and a setting with missing support in %s',
    async (format) => {
      const instances = [
        instance(),
        instance('unknown-setting', 'qwen-plus', { InstanceName: 'other-grant' }),
      ];
      const test = fixture(undefined, undefined, undefined, { Success: true, Data: [] }, 'off', {
        templates: (written) => [
          template(undefined, undefined, { Safemode: written ? 'on' : 'off' }),
          { TemplateCode: 'unknown-setting', TemplateName: 'qwen-plus', Safemode: 'off' },
        ],
        instances: (_written, pageNumber) => page(instances, pageNumber),
      });
      const result = await test.run([
        ...switchSet,
        'on',
        '--models',
        'qwen-plus',
        '--confirm',
        '--format',
        format,
      ]);

      expect.soft(result.exitCode).toBe(1);
      expect(writes(test.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'on', TemplateCodeList: ['quota-plus-intl'] },
        },
      ]);
      if (format === 'text') {
        expect.soft(result.stdout).toContain('partially failed');
        expect(result.stdout).toContain('model support unknown');
        expect(result.stdout).toMatch(/incomplete/i);
        return;
      }
      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: 'partial_failure',
        resultCompleteness: 'incomplete',
        summary: { requestedModels: 1, observedChanged: 1, skipped: 1, failed: 0 },
        items: [
          {
            modelCode: 'qwen-plus',
            modelChanges: {
              counts: { observed_target: 1, skipped: 1 },
              eligibilityReasons: ['support_unknown'],
            },
          },
        ],
      });
    },
  );

  it.each(['json', 'text'] as const)(
    'reports missing named quota details without writing in %s',
    async (format) => {
      const instances = [
        instance(),
        instance('expired-setting', 'qwen-plus', {
          Status: 'expire',
          InstanceName: 'expired-grant',
        }),
      ];
      const test = fixture(undefined, undefined, undefined, { Success: true, Data: [] }, 'off', {
        templates: (written) => [
          template(undefined, undefined, { Safemode: written ? 'on' : 'off' }),
          template('expired-setting', 'qwen-plus'),
          template('quota-max', 'qwen-max'),
        ],
        instances: (written, pageNumber) =>
          page(pageNumber === 1 ? instances : [], pageNumber, written ? instances.length : 3),
      });
      const result = await test.run([
        'benefit',
        'free-tier',
        'free-quota-only',
        'set',
        'on',
        '--models',
        'qwen-plus,qwen-max',
        '--confirm',
        '--format',
        format,
      ]);

      expect(result.exitCode ?? 0, result.stderr).toBe(0);
      expect.soft(writes(test.requests)).toEqual([]);
      if (format === 'text') {
        expect(result.stdout).toContain('qwen-plus');
        expect(result.stdout).toMatch(/incomplete/i);
        expect(result.stdout).toContain('qwen-max');
        return;
      }
      const data = JSON.parse(result.stdout);
      expect(data).toMatchObject({
        resultCompleteness: 'incomplete',
        summary: { requestedModels: 2, observedChanged: 0, failed: 0 },
        items: [
          {
            modelCode: 'qwen-plus',
            result: 'skipped',
            submitted: false,
            switchReason: 'quota_incomplete',
            error: null,
          },
          {
            modelCode: 'qwen-max',
            result: 'skipped',
            submitted: false,
            switchReason: 'quota_incomplete',
            error: null,
          },
        ],
      });
      expect(data.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'MODEL_SWITCH_SCOPE_INCOMPLETE', modelCode: 'qwen-max' }),
      );
    },
  );

  it.each(['json', 'text'] as const)(
    'keeps a model-list update successful when a single-setting model stays off after acceptance in %s',
    async (format) => {
      const settings = [
        { code: 'quota-plus-intl', model: 'qwen-plus' },
        { code: 'quota-plus-extra', model: 'qwen-plus' },
        { code: 'quota-max', model: 'qwen-max' },
      ];
      const instances = settings.map(({ code, model }) =>
        instance(code, model, { InstanceName: `grant-${code}` }),
      );
      const test = fixture(undefined, undefined, undefined, { Success: true, Data: [] }, 'off', {
        templates: (written) =>
          settings.map(({ code, model }) =>
            template(code, model, { Safemode: written && model === 'qwen-plus' ? 'on' : 'off' }),
          ),
        instances: (_written, pageNumber) => page(instances, pageNumber),
      });

      const result = await test.run([
        ...switchSet,
        'on',
        '--models',
        'qwen-plus,qwen-max',
        '--confirm',
        '--format',
        format,
      ]);

      expect(writes(test.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: {
            Safemode: 'on',
            TemplateCodeList: ['quota-plus-intl', 'quota-plus-extra', 'quota-max'],
          },
        },
      ]);
      expect(result.exitCode ?? 0, result.stderr).toBe(0);
      if (format === 'text') {
        expect(result.stdout).toContain('qwen-max');
        expect(result.stdout).toContain('not changed');
        return;
      }
      expect(JSON.parse(result.stdout)).toMatchObject({
        scope: 'models',
        outcome: 'success',
        summary: { requestedModels: 2 },
        items: [
          {
            modelCode: 'qwen-plus',
            result: 'observed_target',
            modelChanges: { counts: { observed_target: 2 } },
          },
          {
            modelCode: 'qwen-max',
            from: 'off',
            to: 'off',
            submitted: true,
            result: 'accepted',
            error: null,
          },
        ],
      });
    },
  );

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

  it('reports partial failure when a readback is unknown alongside unchanged and changed models', async () => {
    const instances = [
      instance('setting-a', 'model-a', { InstanceName: 'grant-a' }),
      instance('setting-b', 'model-b', { InstanceName: 'grant-b' }),
      instance('setting-c', 'model-c', { InstanceName: 'grant-c' }),
    ];
    const test = fixture(undefined, undefined, undefined, { Success: true, Data: [] }, 'off', {
      templates: (written) => [
        template('setting-a', 'model-a', { Safemode: 'on' }),
        template('setting-b', 'model-b', { Safemode: written ? null : 'off' }),
        template('setting-c', 'model-c', { Safemode: written ? 'on' : 'off' }),
      ],
      instances: (_written, pageNumber) => page(instances, pageNumber),
    });
    const result = await test.run([
      ...switchSet,
      'on',
      '--models',
      'model-a,model-b,model-c',
      '--confirm',
      '--format',
      'json',
    ]);

    expect(writes(test.requests)).toMatchObject([
      {
        action: 'BatchSwitchSafemode',
        params: { Safemode: 'on', TemplateCodeList: ['setting-b', 'setting-c'] },
      },
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcome: 'partial_failure',
      resultCompleteness: 'incomplete',
      summary: { requestedModels: 3, unchanged: 1, accepted: 1, observedChanged: 1 },
      items: [
        { modelCode: 'model-a', from: 'on', to: 'on', submitted: false, result: 'unchanged' },
        { modelCode: 'model-b', from: 'off', to: null, submitted: true, result: 'accepted' },
        { modelCode: 'model-c', from: 'off', to: 'on', submitted: true, result: 'observed_target' },
      ],
    });
  });

  it.each(['json', 'text'] as const)(
    'counts one observed change when two inputs share the updated setting in %s',
    async (format) => {
      const test = fixture();
      const result = await test.run([
        ...switchSet,
        'on',
        '--models',
        'qwen-plus,qwen-alias',
        '--confirm',
        '--format',
        format,
      ]);

      expect(result.exitCode ?? 0, result.stderr).toBe(0);
      expect(writes(test.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'on', TemplateCodeList: ['quota-plus-intl'] },
        },
      ]);
      if (format === 'text') {
        expect(result.stdout).toMatch(/^Updated[ \t]+[^\n]+\n1[ \t]/m);
        return;
      }
      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: 'success',
        summary: { requestedModels: 2, observedChanged: 1 },
        items: [
          { modelCode: 'qwen-plus', submitted: true, result: 'observed_target', to: 'on' },
          { modelCode: 'qwen-alias', submitted: true, result: 'observed_target', to: 'on' },
        ],
      });
    },
  );

  it.each(['json', 'text'] as const)(
    'reports failure and counts a shared accepted setting once without an observed change in %s',
    async (format) => {
      const settings = [template('quota-plus-extra'), template()];
      const instances = [
        instance('quota-plus-extra', 'qwen-plus', { InstanceName: 'extra-grant' }),
        instance(),
      ];
      const test = fixture(
        undefined,
        undefined,
        undefined,
        {
          Success: true,
          Data: [{ TemplateCode: 'quota-plus-extra', ErrorCode: 'DENIED', ErrorMessage: 'Denied' }],
          Other: { success: 1, ignore: 0, failed: 1 },
        },
        'off',
        {
          templates: () => settings,
          instances: (_written, pageNumber) => page(instances, pageNumber),
        },
      );
      const result = await test.run([
        ...switchSet,
        'on',
        '--models',
        'qwen-plus,qwen-alias',
        '--confirm',
        '--format',
        format,
      ]);

      expect.soft(result.exitCode).toBeGreaterThan(0);
      const writeRequests = writes(test.requests);
      expect(writeRequests).toHaveLength(1);
      expect(writeRequests[0]).toMatchObject({
        action: 'BatchSwitchSafemode',
        params: { Safemode: 'on', TemplateCodeList: ['quota-plus-extra', 'quota-plus-intl'] },
      });
      if (format === 'text') {
        expect
          .soft(result.stdout)
          .toMatch(
            /^Updated[ \t]+Unchanged[ \t]+Skipped[ \t]+Not changed[ \t]+Failed[ \t]+Not confirmed\n0[ \t]+0[ \t]+0[ \t]+1[ \t]+1[ \t]+0[ \t]*$/m,
          );
        expect(result.stdout).toMatch(/Operation result: failed\./i);
        return;
      }
      const data = JSON.parse(result.stdout);
      expect.soft(data.outcome).toBe('failed');
      expect.soft(data.summary).toMatchObject({
        requestedModels: 2,
        observedChanged: 0,
        failed: 1,
        accepted: 1,
        unchanged: 0,
        skipped: 0,
        unverified: 0,
      });
      expect.soft(data.counts).toMatchObject({ success: 1, ignore: 0, failed: 1 });
      const accepted = { from: 'off', to: 'off', submitted: true, result: 'accepted', error: null };
      expect(data.items).toMatchObject([
        {
          modelCode: 'qwen-plus',
          result: 'failed',
          modelChanges: {
            settings: [
              {
                from: 'off',
                to: 'off',
                submitted: true,
                result: 'failed',
                error: { code: 'DENIED' },
              },
              accepted,
            ],
          },
        },
        { modelCode: 'qwen-alias', ...accepted },
      ]);
    },
  );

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
        expect(result.stdout).not.toContain('Settings');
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
    expect.soft(result.stderr).toContain('Only eligible settings will be submitted.');
    expect(result.stderr).toContain(
      'Pay-as-you-go usage may continue after free quota is exhausted.',
    );
    expect.soft(result.stderr).not.toContain('for all models on your account');
    expect(result.stderr).not.toMatch(/template/i);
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
    expect(result.stderr).toContain('for all models on your account');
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
