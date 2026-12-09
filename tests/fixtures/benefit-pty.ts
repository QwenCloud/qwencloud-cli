import { register } from 'node:module';
import { Command } from 'commander';
import type { SwitchInput, SwitchPlan, SwitchResult } from '../../src/types/benefit.js';

const [mode, phase] = process.argv.slice(2);
const mark = (name: string) => process.stdout.write(`\n[fixture:${name}]\n`);
const observedAt = '2026-11-06T00:00:00Z';
const result: SwitchResult = {
  scope: 'all',
  requestedState: 'on',
  items: Array.from({ length: 23 }, (_, index) => ({
    modelCode: `result-${String(index + 1).padStart(2, '0')}`,
    templateCode: `tpl-${index + 1}`,
    from: 'off',
    to: 'off',
    error: null,
    submitted: true,
    switchReason: null,
    result: 'unverified',
  })),
  summary: {
    requestedModels: 0,
    observedChanged: 0,
    unchanged: 0,
    skipped: 0,
    accepted: 0,
    failed: 0,
    unverified: 23,
  },
  counts: { success: 23, ignore: 0, failed: 0 },
  serverCounts: { success: 23, ignore: 0, failed: 0 },
  resultCompleteness: 'complete',
  outcome: 'success',
  diagnostics: [],
  beforeObservedAt: observedAt,
  afterObservedAt: observedAt,
};
const client = {
  benefitSafemodeService: {
    prepare: async (input: SwitchInput): Promise<SwitchPlan> => ({
      scope: 'all',
      requestedState: input.state,
      requestedModels: [],
      templateCodes: [],
      unresolvedModels: [],
      targets: [],
      signal: input.signal,
      before: {
        templates: [],
        instances: [],
        metadata: { mapping: {}, sort: [], categories: [] },
        collectionCompleteness: 'complete',
        templateCompleteness: 'complete',
        instanceCompleteness: 'complete',
        diagnostics: [],
        observedAt,
      },
    }),
    set: async () => {
      if (phase === 'before') {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Fixture did not receive SIGINT')),
            5_000,
          );
          process.once('SIGINT', () => {
            clearTimeout(timeout);
            setImmediate(resolve);
          });
          mark('write');
        });
      } else mark('write');
      return { data: result, error: null };
    },
  },
  getUsageSummary: async () => ({
    period: { from: '2026-04-01', to: '2026-04-20' },
    coding_plan: { subscribed: false },
    token_plan: { subscribed: false },
    pay_as_you_go: { models: [], total: { cost: 0, currency: 'USD' } },
    free_tier: Array.from({ length: 18 }, (_, index) => ({
      model_id: `legacy-${String(index + 1).padStart(2, '0')}`,
      quota: {
        remaining: 900 - index,
        total: 1000,
        unit: 'tokens',
        used_pct: 10 + index / 10,
        resetDate: null,
      },
    })),
  }),
};

function intercept(suffix: string, names: string[]) {
  return [
    suffix,
    `data:text/javascript,${encodeURIComponent(names.map((name) => `export const ${name}=globalThis.benefitPtyFixture.${name};`).join('\n'))}`,
  ] as const;
}

const unsupported = () => {
  throw new Error('Unexpected credential operation in the PTY fixture');
};
Object.assign(globalThis, {
  benefitPtyFixture: {
    createClient: async () => client,
    ensureAuthenticated: async () => undefined,
    resolveCredentials: async () => null,
    clearCredentials: unsupported,
    isTokenExpired: unsupported,
    loadCredentials: unsupported,
    saveCredentials: unsupported,
    tryExtractUserFromToken: unsupported,
    createProgram: () => program(),
  },
});
globalThis.fetch = async () => {
  throw new Error('Network is forbidden in the PTY fixture');
};
const stubs = [
  intercept('/api/client.js', ['createClient']),
  intercept('/auth/credentials.js', [
    'ensureAuthenticated',
    'resolveCredentials',
    'clearCredentials',
    'isTokenExpired',
    'loadCredentials',
    'saveCredentials',
    'tryExtractUserFromToken',
  ]),
  intercept('./cli.js', ['createProgram']),
];
// Keep module interception inside this subprocess and never load credential I/O.
const loader = `
let stubs;
export function initialize(data) { stubs = data; }
export function resolve(specifier, context, next) {
  const stub = stubs.find(([suffix]) => specifier.endsWith(suffix));
  return stub ? { url: stub[1], shortCircuit: true } : next(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(loader)}`, {
  parentURL: import.meta.url,
  data: stubs,
});
const { registerBenefitCommands } = await import('../../src/commands/benefit/index.js');
const { usageFreeTierAction } = await import('../../src/commands/usage/free-tier.js');
const { HandledError } = await import('../../src/utils/errors.js');
const getClient = async () => client as unknown as import('../../src/api/client.js').ApiClient;

function program() {
  const root = new Command().name('qwencloud').option('--format <format>').exitOverride();
  registerBenefitCommands(root, getClient);
  const legacy = root.command('usage').command('free-tier');
  legacy.action(usageFreeTierAction(legacy, getClient));
  root.command('fixture-next').action(() => {
    mark('next-command-ran');
  });
  return root;
}

if (mode === 'repl') {
  const { startRepl } = await import('../../src/repl.js');
  await startRepl();
} else {
  const argv =
    mode === 'usage'
      ? ['usage', 'free-tier', '--format', 'table']
      : [
          'benefit',
          'free-tier',
          'free-quota-only',
          'set',
          'on',
          '--all',
          ...(phase === 'confirm' ? [] : ['--confirm']),
          '--format',
          'table',
        ];
  try {
    await program().parseAsync(argv, { from: 'user' });
  } catch (error) {
    if (!(error instanceof HandledError)) throw error;
    process.exitCode = error.exitCode;
  }
}
