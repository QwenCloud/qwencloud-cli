import React from 'react';
import { Command, type ParseOptions } from 'commander';
import type { ClientFactory } from '../../api/client.js';
import {
  QUOTA_FILTERS,
  type CouponStatus,
  type CouponType,
  type Operation,
  type SafeState,
} from '../../types/benefit.js';
import type { ResolvedFormat } from '../../types/config.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { groupModelChanges, publicBenefitResult } from '../../output/benefit-json.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { renderBenefitText } from '../../output/text/benefit.js';
import { BenefitTable } from '../../ui/BenefitTable.js';
import { renderBenefitTable } from '../../ui/BenefitResult.js';
import {
  benefitChangeHeightNote,
  benefitHeightNote,
  benefitPageLabel,
} from '../../ui/benefitLayout.js';
import { renderInteractive } from '../../ui/render.js';
import { hasInteractiveTableHeight } from '../../ui/useTerminalSize.js';
import { beginCommandInterrupt, interruptActiveCommand } from '../../utils/command-interrupt.js';
import { canConfirmInteractively, confirmPrompt } from './confirm.js';
import { CliError, handleError, invalidArgError } from '../../utils/errors.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { addExamples, setLongDescription } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';
import { checkSignal } from '../../services/benefit/common.js';
import { modelQuotaDetails } from '../../services/benefit/quota-utils.js';
import {
  buildCouponViewModel,
  buildQuotaViewModel,
  buildStatusViewModel,
  buildSwitchViewModel,
  type BenefitViewModel,
} from '../../view-models/benefit/index.js';

function positive(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d*$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    throw invalidArgError('Page and page size must be positive safe integers.');
  return Number(value);
}
function model(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value || /\s|,/.test(value))
    throw invalidArgError('Model must be a non-empty code without whitespace.');
  return value;
}
function enumValue<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !allowed.includes(value as T))
    throw invalidArgError(`Expected one of: ${allowed.join(', ')}.`);
  return value as T;
}
function parseModelCodes(values: string[] | undefined): string[] | undefined {
  if (values === undefined) return undefined;
  const codes = values.flatMap((value) => value.split(','));
  if (codes.some((code) => !code || /\s/.test(code)))
    throw invalidArgError(
      '--models requires comma-separated, nonempty model codes without spaces.',
    );
  return [...new Set(codes)];
}

type BenefitAction = 'quota' | 'status' | 'set' | 'coupon';

async function emit<
  T extends {
    items: unknown[];
    unresolvedItems?: unknown[];
    collectionCompleteness?: 'complete' | 'incomplete';
  },
>(
  operation: Operation<T>,
  vm: BenefitViewModel,
  format: ResolvedFormat,
  options: Record<string, unknown>,
  signal: AbortSignal,
  action: BenefitAction,
): Promise<void> {
  const paginated = action !== 'set';
  if (paginated) checkSignal(signal);
  const page = positive(options.page, 1),
    pageSize = positive(options.pageSize, 20);
  const total = vm.rows.length;
  const totalPages = Math.ceil(total / pageSize),
    start = (page - 1) * pageSize;
  const rows = paginated ? vm.rows.slice(start, start + pageSize) : vm.rows;
  const pageFooter = paginated && total > 0 ? benefitPageLabel(page, totalPages, total) : undefined;
  const pageView =
    paginated && total > 0 && page > totalPages
      ? { ...vm, footer: [...vm.footer, 'No results on the requested page.'] }
      : vm;
  const completeSinglePage =
    page === 1 &&
    total <= pageSize &&
    rows.length === total &&
    (!paginated || operation.data.collectionCompleteness === 'complete');
  if (format === 'json') {
    if (!paginated) outputJSON(publicBenefitResult(operation.data));
    else {
      const data = operation.data,
        end = start + pageSize;
      const pageData = {
        ...data,
        items: options.all ? data.items : data.items.slice(start, end),
        ...(data.unresolvedItems
          ? {
              unresolvedItems: options.all
                ? data.unresolvedItems
                : data.unresolvedItems.slice(
                    Math.max(0, start - data.items.length),
                    Math.max(0, end - data.items.length),
                  ),
            }
          : {}),
        pagination: {
          page: options.all ? 1 : page,
          pageSize: options.all ? total : pageSize,
          total,
          totalPages: options.all ? (total ? 1 : 0) : totalPages,
          all: options.all === true,
        },
      };
      outputJSON(action === 'coupon' ? pageData : publicBenefitResult(pageData));
    }
  } else if (format === 'table' && process.stdout.isTTY) {
    if (
      rows.length &&
      process.stdin.isTTY &&
      hasInteractiveTableHeight() &&
      !completeSinglePage &&
      !signal.aborted
    ) {
      let staticPage: number | undefined;
      await renderInteractive(
        <BenefitTable
          vm={vm}
          page={page}
          pageSize={pageSize}
          all={false}
          onInterrupt={interruptActiveCommand}
          onStaticFallback={(number) => {
            staticPage = number;
          }}
        />,
        { guardAltScreenResize: true, signal },
      );
      if (!paginated && signal.aborted) await renderBenefitTable(pageView, rows, pageFooter, start);
      else if (staticPage !== undefined && !signal.aborted) {
        const fallbackView = {
          ...vm,
          footer: [...vm.footer, paginated ? benefitHeightNote : benefitChangeHeightNote],
        };
        const pageStart = (staticPage - 1) * pageSize;
        if (paginated)
          await renderBenefitTable(
            fallbackView,
            vm.rows.slice(pageStart, pageStart + pageSize),
            benefitPageLabel(staticPage, totalPages, total),
            pageStart,
          );
        else await renderBenefitTable(fallbackView);
      }
    } else await renderBenefitTable(pageView, rows, pageFooter, start);
  } else console.log(renderBenefitText(pageView, rows, pageFooter));
  checkSignal(signal);
  if (operation.error) throw operation.error;
}
function run(
  cmd: Command,
  body: (format: ResolvedFormat, signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const format = resolveFormatFromCommand(cmd, getEffectiveConfig()),
    interrupt = beginCommandInterrupt();
  return body(format, interrupt.signal)
    .catch((error) => handleError(error, format))
    .finally(interrupt.dispose);
}
function outputOption(cmd: Command): Command {
  return cmd.option('--format <format>', 'Output format: table, json, text (default: auto)');
}
function tableOptions(
  cmd: Command,
  allHelp = 'Return all matching items (JSON only, no pagination)',
): Command {
  return outputOption(
    cmd
      .option('--page <n>', 'Page number (default: 1)')
      .option('--page-size <n>', 'Items per page (default: 20)')
      .option('--all', allHelp),
  );
}
function validateQuery(options: Record<string, unknown>, format: ResolvedFormat): void {
  positive(options.page, 1);
  positive(options.pageSize, 20);
  if (options.model !== undefined && options.all)
    throw invalidArgError('--model and --all cannot be used together.');
  if (options.models !== undefined && options.all)
    throw invalidArgError('--models and --all cannot be used together.');
  if (options.all && format !== 'json')
    throw invalidArgError('--all is only supported with JSON output. Use --format json.');
}
const configuredPrograms = new WeakSet<Command>();
function scopePositionalOptions(program: Command): void {
  if (configuredPrograms.has(program)) return;
  configuredPrograms.add(program);
  const configure = (argv: readonly string[] | undefined, options?: ParseOptions) => {
    const args = [...(argv ?? process.argv)].slice(options?.from === 'user' ? 0 : 2);
    let command: string | undefined;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--format') {
        i++;
        continue;
      }
      if (args[i].startsWith('-')) continue;
      command = args[i];
      break;
    }
    program.enablePositionalOptions(command === 'benefit');
  };
  const parse = program.parse.bind(program),
    parseAsync = program.parseAsync.bind(program);
  // Preserve legacy global option positions while routing the nested benefit options to their leaf.
  program.parse = function (argv, options) {
    configure(argv, options);
    try {
      return parse(argv, options);
    } finally {
      program.enablePositionalOptions(false);
    }
  };
  program.parseAsync = async function (argv, options) {
    configure(argv, options);
    try {
      return await parseAsync(argv, options);
    } finally {
      program.enablePositionalOptions(false);
    }
  };
}

const modelCodeHelp = 'Format: model code (e.g. qwen3.8-max).';
const modelStatusHelp = [
  'Filter templates by quota status. Return all instances in matching templates.',
  '  eligible       at least one instance is valid',
  '  expired        at least one instance has expired status',
  '  exhausted      at least one instance has exhausted status',
  '  expiring-soon  latest expiry among valid instances is within 7 days',
  '  low-balance    every instance has used at least 80% and less than 100%',
  'Optional. Omit to include all statuses.',
].join('\n');
const switchStatusHelp =
  'Show the "Free quota only" switch status for model free tier. When the switch is on for a model, calls to that model stop with an error once its free quota is exhausted, instead of falling back to pay-as-you-go billing. When off, usage continues on pay-as-you-go.';
const switchStatusModelHelp = [
  'Show status for a single model.',
  modelCodeHelp,
  'Optional. Omit to show all models.',
  'Conflicts with --all.',
].join('\n');
const switchStatusAllHelp = 'Show the status of all models.\nOptional. JSON only.';
const switchStateHelp = [
  'Required. Target switch state. One of:',
  '  on     free quota only: stop calls when free quota is exhausted',
  '  off    continue on pay-as-you-go when exhausted',
].join('\n');
const switchHelp =
  'Set the "Free quota only" switch for one model, a batch of models, or all models at once. This corresponds to the "Free quota only" toggle in the console.';
const switchModelHelp =
  'Apply to the eligible settings of a single model.\nFormat: model code (case-sensitive).';
const switchBatchHelp = [
  'Apply to multiple models.',
  'Format: comma-separated model codes, no spaces',
  '(e.g. --models qwen3.8-max,qwen3.8-flash).',
  'Repeatable: --models a,b --models c.',
].join('\n');
const confirmHelp =
  'Skip confirmation. Required in non-interactive mode for --models, --all, and model changes with multiple free quota instances.';
const couponStatusHelp = [
  'Filter by coupon status. One of:',
  '  active           valid now, balance > 0',
  '  fully-redeemed   balance used up',
  '  expired          end time has passed',
  '  voided           invalidated by the issuer',
  'Optional. Omit to query active coupons.',
].join('\n');
const couponTypeHelp = [
  'Filter by coupon type. One of:',
  '  voucher          fixed-amount deduction coupon',
  '  full-reduction   full-reduction coupon',
  '  discount         percentage discount coupon',
  'Optional. Omit to include all types.',
].join('\n');

export function registerBenefitCommands(program: Command, getClient: ClientFactory): void {
  scopePositionalOptions(program);
  const modelListHelp = `Use \`${formatCmd('models list')}\` to find valid codes.`;
  const modelFilterHelp = [
    'Filter results to a single model.',
    modelCodeHelp,
    modelListHelp,
    'Optional. Omit both model filters to list all models.',
    'Conflicts with --models and --all.',
  ].join('\n');
  const modelsFilterHelp = [
    'Filter results to multiple models.',
    'Format: comma-separated model codes, no spaces (e.g. qwen4-max,qwen3.8-max).',
    modelListHelp,
    'Conflicts with --model and --all.',
  ].join('\n');
  const benefit = program
    .command('benefit')
    .description('Manage account benefits: model free tier and coupons.');
  outputOption(benefit);
  benefit.enablePositionalOptions();
  benefit.action(() => benefit.outputHelp());
  const free = tableOptions(
    benefit
      .command('free-tier')
      .description('Show and manage model free quotas')
      .option('--model <code>', modelFilterHelp)
      .option('--models <codes>', modelsFilterHelp, (value: string, previous: string[] = []) => [
        ...previous,
        value,
      ])
      .option('--status <status>', modelStatusHelp),
  );
  free.enablePositionalOptions();
  free.action(function (this: Command, options: Record<string, unknown>) {
    return run(this, async (format, signal) => {
      const selected = model(options.model),
        models = parseModelCodes(options.models as string[] | undefined),
        status = enumValue(options.status, QUOTA_FILTERS);
      if (models && selected !== undefined)
        throw invalidArgError('--model and --models cannot be used together.');
      validateQuery(options, format);
      await ensureAuthenticated();
      const client = await getClient();
      const operation = await client.benefitQuotaService.list({
        model: selected,
        ...(models ? { models } : {}),
        status,
        signal,
      });
      const { data } = operation;
      const output =
        format === 'json'
          ? {
              ...data,
              items: modelQuotaDetails(data.items, data.observedAt),
              unresolvedItems: modelQuotaDetails(data.unresolvedItems, data.observedAt),
            }
          : data;
      await emit(
        { ...operation, data: output },
        buildQuotaViewModel(data),
        format,
        options,
        signal,
        'quota',
      );
    });
  });
  setLongDescription(free, 'Show model free quotas for the current account.');
  addExamples(free, [
    formatCmd('benefit free-tier'),
    formatCmd('benefit free-tier --model qwen3.8-max --format json'),
    formatCmd('benefit free-tier --models qwen4-max,qwen3.8-max'),
    formatCmd('benefit free-tier --status expiring-soon'),
  ]);
  const only = free
    .command('free-quota-only')
    .description('View or toggle the Free quota only setting');
  setLongDescription(only, `${only.description()}.`);
  only.enablePositionalOptions();
  outputOption(only);
  only.action(() => only.outputHelp());
  only.hook('preAction', (_command, actionCommand) => {
    const misplaced = free.options.find(
      (option) =>
        option.long !== '--format' && free.getOptionValueSource(option.attributeName()) === 'cli',
    );
    if (misplaced)
      handleError(
        new CliError({
          code: 'UNKNOWN_OPTION',
          message: `unknown option '${misplaced.long}' before 'free-quota-only'`,
          exitCode: EXIT_CODES.GENERAL_ERROR,
        }),
        resolveFormatFromCommand(actionCommand, getEffectiveConfig()),
      );
  });
  const status = tableOptions(
    only
      .command('status')
      .description('Show free quota only state for models with quota instances')
      .option('--model <code>', switchStatusModelHelp),
    switchStatusAllHelp,
  );
  setLongDescription(status, switchStatusHelp);
  status.action(function (this: Command, options: Record<string, unknown>) {
    return run(this, async (format, signal) => {
      const selected = model(options.model);
      validateQuery(options, format);
      await ensureAuthenticated();
      const client = await getClient();
      const operation = await client.benefitSafemodeService.status({ model: selected, signal });
      await emit(
        operation,
        buildStatusViewModel(operation.data),
        format,
        options,
        signal,
        'status',
      );
    });
  });
  const set = outputOption(
    only
      .command('set')
      .argument('<state>', switchStateHelp)
      .description('Set free quota only state')
      .option('--model <code>', switchModelHelp)
      .option('--models <codes>', switchBatchHelp, (next: string, previous: string[] = []) => [
        ...previous,
        next,
      ])
      .option('--all', 'Apply to all models on the account.')
      .option('--confirm', confirmHelp),
  );
  setLongDescription(set, switchHelp);
  set.action(function (this: Command, state: unknown, options: Record<string, unknown>) {
    return run(this, async (format, signal) => {
      const selected = model(options.model),
        target = enumValue<SafeState>(state, ['on', 'off'])!;
      const models =
        options.models === undefined
          ? undefined
          : (options.models as string[]).flatMap((entry) => entry.split(','));
      if (
        Number(selected !== undefined) +
          Number(models !== undefined) +
          Number(options.all === true) !==
          1 ||
        (models && (!models.length || models.some((entry) => !entry || /\s/.test(entry))))
      )
        throw invalidArgError('Select exactly one non-empty scope: --model, --models or --all.');
      if (!selected && !options.confirm && !canConfirmInteractively())
        throw invalidArgError(
          'Batch and all-model changes require --confirm outside an interactive terminal.',
        );
      await ensureAuthenticated();
      const client = await getClient();
      const plan = await client.benefitSafemodeService.prepare({
        state: target,
        model: selected,
        models,
        all: options.all === true,
        signal,
      });
      const changingSingleModel = plan.scope === 'model' && plan.templateCodes.length > 0;
      const hasMultipleInstances =
        changingSingleModel &&
        plan.before.instances.filter(
          ({ templateCode }) =>
            templateCode && plan.targets.some((target) => target.templateCode === templateCode),
        ).length > 1;
      if (
        !options.confirm &&
        (hasMultipleInstances ||
          plan.scope === 'all' ||
          (plan.scope === 'models' && plan.templateCodes.length > 0))
      ) {
        if (hasMultipleInstances && !canConfirmInteractively())
          throw invalidArgError(
            'Changes for a model with multiple free quota instances require --confirm outside an interactive terminal.',
          );
        const warning =
          target === 'off'
            ? ' Pay-as-you-go usage may continue after free quota is exhausted.'
            : '';
        let prompt: string;
        if (plan.scope === 'all') {
          prompt = `This will turn Free quota only ${target} for all models on your account that support this change.${warning} Continue> [y/N]`;
        } else if (hasMultipleInstances) {
          prompt = `This model has multiple free quota instances. This will turn Free quota only ${target} for this model.${warning} Continue? [y/N]`;
        } else {
          prompt = `Apply ${target} to ${plan.requestedModels.length} selected models. Only eligible settings will be submitted.${warning} Continue? [y/N]`;
        }
        const confirmed = await confirmPrompt(prompt, {
          output: format === 'json' ? process.stderr : process.stdout,
          signal,
        });
        if (!confirmed) {
          const cancelled = { scope: plan.scope, requestedState: target, outcome: 'cancelled' };
          if (format === 'json') outputJSON(cancelled);
          else console.log('Change cancelled.');
          return;
        }
      }
      const operation = await client.benefitSafemodeService.set(plan);
      const view = buildSwitchViewModel(operation.data);
      const data = {
        ...operation.data,
        items: groupModelChanges(operation.data.items, operation.data.scope),
      };
      await emit({ ...operation, data }, view, format, {}, signal, 'set');
    });
  });
  addExamples(status, [
    formatCmd('benefit free-tier free-quota-only status'),
    formatCmd('benefit free-tier free-quota-only status --model qwen3.8-max'),
  ]);
  addExamples(set, [
    formatCmd('benefit free-tier free-quota-only set on --model qwen-plus'),
    formatCmd('benefit free-tier free-quota-only set off --models qwen-plus,qwen-max --confirm'),
    formatCmd('benefit free-tier free-quota-only set on --all --confirm --format json'),
  ]);
  const coupon = tableOptions(
    benefit
      .command('coupon')
      .description('Show coupons in the account')
      .option('--status <status>', couponStatusHelp)
      .option('--type <type>', couponTypeHelp),
  );
  coupon.action(function (this: Command, options: Record<string, unknown>) {
    return run(this, async (format, signal) => {
      const selected = enumValue<CouponStatus>(options.status, [
          'active',
          'fully-redeemed',
          'expired',
          'voided',
        ]),
        type = enumValue<CouponType>(options.type, ['voucher', 'full-reduction', 'discount']);
      validateQuery(options, format);
      await ensureAuthenticated();
      const client = await getClient();
      const operation = await client.benefitCouponService.list({ status: selected, type, signal });
      await emit(
        operation,
        buildCouponViewModel(operation.data),
        format,
        options,
        signal,
        'coupon',
      );
    });
  });
  setLongDescription(coupon, 'Show coupons in the current account.');
  addExamples(coupon, [
    formatCmd('benefit coupon'),
    formatCmd('benefit coupon --status active --format json'),
    formatCmd('benefit coupon --type voucher'),
  ]);
}
