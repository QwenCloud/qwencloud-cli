import {
  commercialTableLayout,
  commercialFooterLines,
  commercialNoteLines,
  COMMERCIAL_MIN_WIDTHS,
} from '../../ui/commercialOutput.js';
import React from 'react';
import type { Command } from 'commander';
import type { ClientFactory } from '../../api/client.js';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { withSpinner } from '../../ui/spinner.js';
import { buildSubscriptionOrdersViewModel } from '../../view-models/subscription/index.js';
import {
  renderSubscriptionOrdersInk,
  SUBSCRIPTION_ORDERS_COLUMNS,
  buildSubscriptionOrdersRows,
  subscriptionOrderPageLines,
  subscriptionOrderSpec,
} from '../../ui/SubscriptionOrders.js';
import { renderTextSubscriptionOrders } from '../../output/text/subscription.js';
import { formatSubscriptionOrdersJson } from '../../view-models/subscription/orders.js';
import { handleError, CliError, HandledError } from '../../utils/errors.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { type ListOrdersOptions, type OrderType } from '../../types/subscription.js';
import { InteractiveTable } from '../../ui/InteractiveTable.js';
import { renderInteractive } from '../../ui/render.js';
import { hasInteractiveTableHeight } from '../../ui/useTerminalSize.js';
import { site } from '../../site.js';
import { integerOption } from '../../utils/integer-option.js';
import { isCompleteSinglePage } from '../../view-models/pagination.js';
import { registerCommandInterrupt } from '../../utils/command-interrupt.js';
import { addHelpSection, setLongDescription } from '../../utils/commander-helpers.js';

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const DEFAULT_DATE_NOTE = 'Displays data from the last 30 days by default.';
const VALID_TYPE: OrderType[] = ['purchase', 'renew', 'upgrade', 'refund'];

function invalidArgument(message: string, format: 'json' | 'table' | 'text'): never {
  return handleError(
    new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: EXIT_CODES.INVALID_ARGUMENT }),
    format,
  );
}

function dateOption(
  name: string,
  value: unknown,
  format: 'json' | 'table' | 'text',
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    invalidArgument(`${name} must be a valid date in YYYY-MM-DD format.`, format);
  const stamp = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(stamp.getTime()) || stamp.toISOString().slice(0, 10) !== value)
    invalidArgument(`${name} must be a valid date in YYYY-MM-DD format.`, format);
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date(`${today}T00:00:00.000Z`);
  const earliest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1))
    .toISOString()
    .slice(0, 10);
  if (value < earliest || value > today)
    invalidArgument(`${name} must be within the latest 12 months and not in the future.`, format);
  return value;
}

export function registerSubscriptionOrdersCommand(parent: Command, getClient: ClientFactory): void {
  const orders = parent
    .command('orders')
    .description("List subscription orders or expand an order's details")
    .option('--from <date>', 'Inclusive order creation start date (YYYY-MM-DD)')
    .option('--to <date>', 'Inclusive order creation end date (YYYY-MM-DD)')
    .option('--order-id <id>', 'Filter by an exact order ID (1-19 digits)')
    .option('--payment-status <state>', 'Filter payment status; paid excludes refund orders')
    .option('--type <kind>', 'Filter transaction type')
    .option('--detail', 'Expand order details (requires --order-id)')
    .option('--page <n>', 'Page number, starting at 1', String(DEFAULT_PAGE))
    .option('--page-size <n>', `Rows per page, 1-${MAX_PAGE_SIZE}`, String(DEFAULT_PAGE_SIZE))
    .option('--format <fmt>', 'Output format (default: auto)');
  setLongDescription(
    orders,
    "List subscription orders or expand an order's details. A paid order does not mean the subscription is active. Amounts retain pretax, tax and tax-inclusive payable values; use JSON for full details.",
  );
  addHelpSection(orders, 'Date range', [
    'Dates filter order creation time, not payment time (UTC).',
    'Default: last 30 days, including today, unless a date or --order-id is supplied.',
    'Dates: last 12 months only; no future dates; --from <= --to.',
  ]);
  orders.action(subscriptionOrdersAction(orders, getClient));
  addHelpSection(orders, 'Order filters', [
    '--type refund cannot be combined with --payment-status paid.',
  ]);
}

export function subscriptionOrdersAction(cmd: Command, getClient: ClientFactory) {
  return async function (this: Command, options: Record<string, unknown>) {
    const format = resolveFormatFromCommand(this ?? cmd, getEffectiveConfig());
    let page: number;
    let pageSize: number;
    try {
      page = integerOption(options.page, '--page', DEFAULT_PAGE, 10000);
      pageSize = integerOption(options.pageSize, '--page-size', DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    } catch (error) {
      handleError(error, format);
      return;
    }
    let from = dateOption('--from', options.from, format);
    let to = dateOption('--to', options.to, format);
    if (from && to && from > to)
      invalidArgument('--from must be earlier than or equal to --to.', format);
    const type = options.type;
    if (type !== undefined && (typeof type !== 'string' || !VALID_TYPE.includes(type)))
      invalidArgument('--type must be purchase, renew, upgrade or refund.', format);
    let orderId: string | undefined;
    if (options.orderId !== undefined) {
      if (typeof options.orderId !== 'string' || !/^[0-9]{1,19}$/.test(options.orderId.trim()))
        invalidArgument('--order-id must contain 1-19 digits.', format);
      orderId = options.orderId.trim();
    }
    if (options.detail && !orderId) invalidArgument('--detail requires --order-id.', format);
    const usesDefaultDateRange = !from && !to && !orderId;
    if (usesDefaultDateRange) {
      to = new Date().toISOString().slice(0, 10);
      from = new Date(Date.parse(`${to}T00:00:00.000Z`) - 29 * 86_400_000)
        .toISOString()
        .slice(0, 10);
    }
    const paymentStatus = options.paymentStatus;
    if (
      paymentStatus !== undefined &&
      (typeof paymentStatus !== 'string' || !['paid', 'unpaid', 'canceled'].includes(paymentStatus))
    )
      invalidArgument('--payment-status must be paid, unpaid or canceled.', format);
    if (type === 'refund' && paymentStatus === 'paid')
      invalidArgument('--type refund cannot be combined with --payment-status paid.', format);
    const commodityCodeList = [
      site.features.tokenPlanCommodityCodes.soloBuy,
      site.features.tokenPlanCommodityCodes.soloAddon,
      site.features.tokenPlanCommodityCodes.teams,
      site.features.tokenPlanCommodityCodes.addon,
    ]
      .filter(Boolean)
      .join(',');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const unregister = registerCommandInterrupt(cancel);
    process.on('SIGINT', cancel);
    try {
      await ensureAuthenticated();
      const client = await getClient();
      const queryOptions: Omit<ListOrdersOptions, 'page'> = {
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(type ? { type: type as OrderType } : {}),
        ...(orderId ? { orderId } : {}),
        ...(paymentStatus
          ? { paymentStatus: paymentStatus as 'paid' | 'unpaid' | 'canceled' }
          : {}),
        ...(options.detail ? { detail: true } : {}),
        commodityCodeList,
        pageSize,
        signal: controller.signal,
      };
      const fetchPage = async (nextPage: number) => {
        const result = await client.listSubscriptionOrders({ ...queryOptions, page: nextPage });
        return usesDefaultDateRange ? { ...result, note: DEFAULT_DATE_NOTE } : result;
      };
      const result = await withSpinner(
        'Fetching subscription orders',
        () => fetchPage(page),
        format,
      );
      controller.signal.throwIfAborted();
      if (format === 'json') {
        outputJSON(formatSubscriptionOrdersJson(result));
        return;
      }
      const vm = buildSubscriptionOrdersViewModel(result);
      if (format === 'text') {
        renderTextSubscriptionOrders(vm);
      } else if (
        process.stdin.isTTY &&
        process.stdout.isTTY &&
        hasInteractiveTableHeight() &&
        !vm.isEmpty &&
        !isCompleteSinglePage({
          ...vm.pagination,
          totalCount: vm.pagination.total,
          itemCount: vm.items.length,
        })
      ) {
        let pageError: unknown;
        let staticPage: number | undefined;
        const initialRows = buildSubscriptionOrdersRows(vm);
        const pageDetails = new Map([[page, vm]]);
        const pageSummaries = new Map([[page, vm.pagingNote]]);
        const loadPage = async (nextPage: number): Promise<Record<string, string>[]> => {
          if (nextPage === page) return initialRows;
          const next = await fetchPage(nextPage);
          controller.signal.throwIfAborted();
          const nextVm = buildSubscriptionOrdersViewModel(next);
          pageDetails.set(nextPage, nextVm);
          pageSummaries.set(nextPage, nextVm.pagingNote);
          return buildSubscriptionOrdersRows(nextVm);
        };
        await renderInteractive(
          React.createElement(InteractiveTable, {
            columns: SUBSCRIPTION_ORDERS_COLUMNS,
            totalItems: vm.pagination.total,
            perPage: pageSize,
            loadPage,
            initialPage: page,
            initialRows,
            title: 'SUBSCRIPTION ORDERS',
            contentPadding: 0,
            formatSummary: (summary: string, p: number, width: number) =>
              commercialFooterLines(
                summary,
                width,
                commercialTableLayout(
                  SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
                  [[]],
                  width,
                  { minWidths: COMMERCIAL_MIN_WIDTHS.orders },
                ).narrow,
              ),
            footerNotes: (p: number, width: number) => {
              const narrow = commercialTableLayout(
                SUBSCRIPTION_ORDERS_COLUMNS.map((column) => column.header),
                [[]],
                width,
                { minWidths: COMMERCIAL_MIN_WIDTHS.orders },
              ).narrow;
              const notes = [
                ...(narrow
                  ? ['Widen the terminal and rerun the command to view this section as a table.']
                  : []),
                ...(pageDetails.get(p)
                  ? (subscriptionOrderSpec(pageDetails.get(p)!).notes ?? [])
                  : []),
              ];
              return notes.length ? ['', ...commercialNoteLines(notes, width)] : [];
            },
            paginationSummary: (p: number) => pageSummaries.get(p),
            renderPageLines: (rows: Record<string, string>[], width: number, p?: number) =>
              subscriptionOrderPageLines(
                rows,
                width,
                ((p ?? page) - 1) * pageSize,
                pageDetails.get(p ?? page),
              ),
            signal: controller.signal,
            onInterrupt: cancel,
            onStaticFallback: (p: number) => {
              staticPage = p;
            },
            exitOnLoadError: true,
            onLoadError: (error: unknown) => {
              pageError = error;
            },
          }),
          { repaintOnResize: true },
        );
        if (pageError) throw pageError;
        controller.signal.throwIfAborted();
        if (staticPage !== undefined)
          await renderSubscriptionOrdersInk(pageDetails.get(staticPage)!);
      } else {
        await renderSubscriptionOrdersInk(vm);
      }
    } catch (error) {
      if (error instanceof HandledError) throw error;
      handleError(
        controller.signal.aborted
          ? new CliError({
              code: 'INTERRUPTED',
              message: 'Subscription orders query cancelled.',
              exitCode: 130,
            })
          : error,
        format,
      );
    } finally {
      controller.abort();
      process.removeListener('SIGINT', cancel);
      unregister();
    }
  };
}
