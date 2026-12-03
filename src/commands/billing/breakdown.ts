import { Option, type Command } from 'commander';
import type { ClientFactory } from '../../api/client.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { withSpinner } from '../../ui/spinner.js';
import {
  buildBillingBreakdownViewModel,
  defaultViewContext,
} from '../../view-models/billing/index.js';
import {
  renderBillingBreakdownInk,
  renderBillingBreakdownByPeriodsInk,
} from '../../ui/BillingBreakdown.js';
import {
  renderTextBillingBreakdown,
  renderTextBillingBreakdownByPeriods,
} from '../../output/text/billing.js';
import { handleError, CliError } from '../../utils/errors.js';
import { normalizeToFullDate, resolveDateRange } from '../../utils/date.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { setLongDescription } from '../../utils/commander-helpers.js';
import {
  clampTop,
  defaultCurrentMonthCycle,
  defaultMonthRange,
  parseChargeType,
  parseGranularity,
  parseGroupBy,
} from './shared.js';
import { billingBreakdownNote } from './deprecation.js';

export function registerBillingBreakdownCommand(parent: Command, getClient: ClientFactory): void {
  const breakdown = parent
    .command('breakdown')
    .description(
      'Break down consumption by model / api-key (deprecated; use billing payg-breakdown)',
    )
    .option('--granularity <g>', 'Aggregation granularity (default: month)', 'month')
    .addOption(
      new Option('--group-by <dim>', 'Group by model or API Key (default: model)')
        .choices(['model', 'api-key'])
        .default('model'),
    )
    .option('--from <date>', 'Start date, inclusive (YYYY-MM-DD / YYYY-MM)')
    .option('--to <date>', 'End date, inclusive (YYYY-MM-DD / YYYY-MM)')
    .option('--period <preset>', 'Date preset or month (YYYY-MM)')
    .addOption(
      new Option('--charge-type <type>', 'Filter by charge type (default: all)')
        .choices(['all', 'subscription', 'payg'])
        .default('all'),
    )
    .option('--top <n>', 'Top N rows (1-20, default: 10)', '10')
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(
    breakdown,
    'Break down consumption by model or API key. This command is deprecated and may be removed in a future release. Use billing payg-breakdown for complete monthly PAYG bills or daily charge items.',
  );

  breakdown.action(billingBreakdownAction(breakdown, getClient));
}

export function billingBreakdownAction(cmd: Command, getClient: ClientFactory) {
  return async function (this: Command, options: Record<string, unknown>) {
    const config = getEffectiveConfig();
    const format = resolveFormatFromCommand(this ?? cmd, config);

    let groupBy: ReturnType<typeof parseGroupBy>;
    let chargeType: ReturnType<typeof parseChargeType>;
    let granularity: ReturnType<typeof parseGranularity>;
    let top: number;
    try {
      if (
        options.period !== undefined &&
        (typeof options.period !== 'string' ||
          options.period.trim() !== options.period ||
          options.period.length === 0 ||
          (![
            'today',
            'yesterday',
            'week',
            'this-week',
            'month',
            'this-month',
            'last-month',
            'quarter',
            'year',
          ].includes(options.period) &&
            !(options.period.length === 7 && /^\d{4}-(0[1-9]|1[0-2])$/.test(options.period))))
      )
        throw new CliError({
          code: 'INVALID_ARGUMENT',
          message: 'Invalid --period. Use a supported preset or YYYY-MM.',
          exitCode: 4,
        });
      groupBy = parseGroupBy(options.groupBy);
      chargeType = parseChargeType(options.chargeType);
      granularity = parseGranularity(options.granularity, 'month');
      top = clampTop(options.top);
      for (const flag of ['from', 'to'] as const) {
        const value = options[flag];
        if (value === undefined) continue;
        const day =
          typeof value === 'string' && value.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(value);
        const month =
          typeof value === 'string' && value.length === 7 && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
        const fullDate = day ? value : month ? `${value}-01` : '';
        const parsed = Date.parse(`${fullDate}T00:00:00Z`);
        if (
          (!day && !(month && granularity === 'month')) ||
          !Number.isFinite(parsed) ||
          new Date(parsed).toISOString().slice(0, 10) !== fullDate
        )
          throw new CliError({
            code: 'INVALID_ARGUMENT',
            message: `Invalid date format. --${flag} must be a valid ${granularity === 'month' ? 'YYYY-MM or YYYY-MM-DD' : 'YYYY-MM-DD'} date.`,
            exitCode: 4,
          });
      }
    } catch (err) {
      handleError(err, format);
      return;
    }

    let from: string;
    let to: string;
    if (options.from !== undefined || options.to !== undefined || options.period !== undefined) {
      try {
        const range = resolveDateRange({
          from: typeof options.from === 'string' ? options.from : undefined,
          to: typeof options.to === 'string' ? options.to : undefined,
          period: typeof options.period === 'string' ? options.period : undefined,
          utc: true,
        });
        from = range.from;
        to = range.to;
      } catch (err) {
        handleError(err, format);
        return;
      }
    } else {
      const range = granularity === 'month' ? defaultCurrentMonthCycle() : defaultMonthRange();
      from = range.from;
      to = range.to;
    }

    if (options.period && !options.from && !options.to) {
      const spanFrom = new Date(normalizeToFullDate(from, 'start'));
      const spanTo = new Date(normalizeToFullDate(to, 'end'));
      const spanDays = (spanTo.getTime() - spanFrom.getTime()) / (1000 * 60 * 60 * 24);

      const cmdInstance = this ?? cmd;
      const granularitySource = cmdInstance.getOptionValueSource('granularity');
      if (spanDays < 31) {
        if (granularitySource === 'cli' && granularity === 'month') {
          handleError(
            new CliError({
              code: 'INVALID_ARGUMENT',
              message:
                'Parameter conflict: --period less than a month is incompatible with --granularity month.',
              exitCode: EXIT_CODES.INVALID_ARGUMENT,
            }),
            format,
          );
          return;
        }
        if (granularitySource !== 'cli') {
          granularity = 'day';
        }
      } else if (granularitySource === 'cli' && granularity === 'day') {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message:
              'Parameter conflict: --period spans 31+ days, incompatible with --granularity day (max 31 days).',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    }

    const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
    const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
    const validDate = (v: string) => monthPattern.test(v) || dayPattern.test(v);
    if (granularity === 'month') {
      if ((options.from && !validDate(from)) || (options.to && !validDate(to))) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: 'Invalid date format. Expected YYYY-MM for month granularity.',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    } else {
      if ((options.from && !dayPattern.test(from)) || (options.to && !dayPattern.test(to))) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: 'Invalid date format. Expected YYYY-MM-DD for day granularity.',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    }

    from = normalizeToFullDate(from, 'start');
    to = normalizeToFullDate(to, 'end');

    if (from > to) {
      handleError(
        new CliError({
          code: 'INVALID_ARGUMENT',
          message: '--from must not be later than --to.',
          exitCode: 4,
        }),
        format,
      );
      return;
    }
    const fromDate = new Date(from);
    const toDate = new Date(to);
    if (granularity === 'month') {
      const monthDiff =
        (toDate.getFullYear() - fromDate.getFullYear()) * 12 +
        (toDate.getMonth() - fromDate.getMonth());
      if (monthDiff > 12) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: 'Time range cannot exceed 12 months.',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    } else {
      const diffMs = toDate.getTime() - fromDate.getTime();
      const diffDays = diffMs / (1000 * 60 * 60 * 24) + 1;
      if (diffDays > 31) {
        handleError(
          new CliError({
            code: 'INVALID_ARGUMENT',
            message: 'Time range cannot exceed 31 days for day granularity.',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          }),
          format,
        );
        return;
      }
    }

    try {
      await ensureAuthenticated();
      const client = await getClient();

      const isMultiPeriod = detectMultiPeriod(from, to, granularity);

      if (isMultiPeriod) {
        const periodsData = await withSpinner(
          'Fetching consumption breakdown',
          () =>
            client.getConsumeBreakdownByPeriods({
              groupBy,
              from,
              to,
              chargeType,
              top,
              granularity,
            }),
          format,
        );

        if (format === 'json') {
          outputJSON({ ...periodsData, note: billingBreakdownNote() });
          return;
        }

        process.stderr.write(`${billingBreakdownNote()}\n`);
        if (format === 'text') {
          renderTextBillingBreakdownByPeriods(periodsData, defaultViewContext());
        } else {
          await renderBillingBreakdownByPeriodsInk(periodsData, defaultViewContext());
        }
      } else {
        const data = await withSpinner(
          'Fetching consumption breakdown',
          () => client.getConsumeBreakdown({ groupBy, from, to, chargeType, top, granularity }),
          format,
        );

        if (format === 'json') {
          outputJSON({ ...data, note: billingBreakdownNote() });
          return;
        }

        process.stderr.write(`${billingBreakdownNote()}\n`);
        const vm = buildBillingBreakdownViewModel(data, defaultViewContext());
        if (format === 'text') {
          renderTextBillingBreakdown(vm);
        } else {
          await renderBillingBreakdownInk(vm);
        }
      }
    } catch (error) {
      handleError(error, format);
    }
  };
}

function detectMultiPeriod(from: string, to: string, granularity: 'day' | 'month'): boolean {
  if (granularity === 'month') {
    const fromMonth = from.substring(0, 7);
    const toMonth = to.substring(0, 7);
    return fromMonth !== toMonth;
  }
  // day granularity: spans more than one day
  const fromDay = from.substring(0, 10);
  const toDay = to.substring(0, 10);
  return fromDay !== toDay;
}
