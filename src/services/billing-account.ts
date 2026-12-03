import type { ApiClient } from '../api/api-client.js';
import type {
  BillingOverview,
  BillingOverviewOptions,
  BillingTotalDue,
} from '../types/billing-account.js';
import { CliError } from '../utils/errors.js';
import {
  BillingQueryContext,
  checkBillingAuthentication,
  loadBillingNbid,
  protocolError,
  queryRecord,
  safeQueryDiagnostic,
  strictAmount,
  strictCurrency,
  sumQueryAmounts,
  type BillingQueryDiagnostic,
} from './billing-query.js';

export const BILLING_TIME_ZONE = 'UTC';

export function currentBillingMonth(now = new Date(), timeZone = BILLING_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  return `${parts.find((part) => part.type === 'year')!.value}-${parts.find((part) => part.type === 'month')!.value}`;
}

function monthIndex(value: string): number {
  if (value.length !== 7) return NaN;
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : NaN;
}

export function validateBillingOverviewOptions(
  options: BillingOverviewOptions,
): BillingOverviewOptions {
  const current = monthIndex(currentBillingMonth());
  const from = monthIndex(options.from);
  const to = monthIndex(options.to);
  const invalidArgument = (message: string) =>
    new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: 4 });
  if (!['all', 'payg', 'subscription'].includes(options.chargeType))
    throw invalidArgument('--charge-type must be all, payg or subscription.');
  if (!Number.isFinite(from) || !Number.isFinite(to))
    throw invalidArgument('Months must be valid YYYY-MM values.');
  if (from < monthIndex('2025-04') || from > current || to < monthIndex('2025-04') || to > current)
    throw invalidArgument('Monthly queries support April 2025 through the current month (UTC).');
  if (from > to) throw invalidArgument('--from must not be later than --to.');
  return options;
}

function responseObject(raw: unknown): Record<string, unknown> {
  const value = queryRecord(raw);
  checkBillingAuthentication(value);
  if (!value || value.Success === false || value.success === false || value.failed === true)
    throw protocolError('The billing response could not be verified.');
  const code = value.Code ?? value.code;
  if (code !== undefined && !['Success', 'SUCCESS', '200', 'OK'].includes(String(code))) {
    throw protocolError('The billing service did not confirm business success.');
  }
  return value;
}

function confirmsNoData(value: unknown): boolean {
  const raw = queryRecord(value);
  return (
    raw !== null &&
    raw.Success !== false &&
    raw.success !== false &&
    raw.failed !== true &&
    (raw.Code ?? raw.code) === 'OPENAPI_NO_DATA'
  );
}

export async function getBillingOverview(
  api: ApiClient,
  input: BillingOverviewOptions,
): Promise<BillingOverview> {
  const options = validateBillingOverviewOptions(input);
  const ctx = new BillingQueryContext(options.signal);
  const diagnostics: BillingQueryDiagnostic[] = [];
  const emptyAmountDiagnostics = new Set<BillingQueryDiagnostic>();
  const addDiagnostic = (code: string, message: string) => {
    const diagnostic = {
      api: 'ListSettleBillTotalSummary',
      errorCode: code,
      errorMessage: message,
    };
    diagnostics.push(diagnostic);
    return diagnostic;
  };
  try {
    const nbid = await loadBillingNbid(api, ctx);
    const scopes = (
      [
        { type: 'all', charge: '', field: 'totalAmount' },
        { type: 'payg', charge: 'postpaid', field: 'paygAmount' },
        { type: 'subscription', charge: 'prepaid', field: 'subscriptionAmount' },
      ] as const
    ).filter((scope) => options.chargeType === 'all' || scope.type === options.chargeType);
    const results = await Promise.allSettled(
      scopes.map(async (scope) => {
        let raw: unknown;
        try {
          raw = await ctx.run((signal) =>
            api.callFlatApi<unknown>({
              product: 'BssOpenAPI-V3',
              action: 'ListSettleBillTotalSummary',
              params: {
                StartBillingCycle: options.from.replace('-', ''),
                EndBillingCycle: options.to.replace('-', ''),
                ChargeType: scope.charge,
                Nbid: nbid,
              },
              signal,
            }),
          );
        } catch (error) {
          if (confirmsNoData(error)) return [];
          throw error;
        }
        if (confirmsNoData(raw)) return [];
        const response = responseObject(raw);
        if (!Array.isArray(response.Data))
          throw protocolError('Bill summary response is missing Data rows.');
        ctx.consumeRecords(response.Data.length);
        return response.Data;
      }),
    );
    ctx.throwIfStopped();
    if (results.every((result) => result.status === 'rejected')) {
      const failures = results.flatMap((result) =>
        result.status === 'rejected'
          ? [safeQueryDiagnostic('ListSettleBillTotalSummary', result.reason)]
          : [],
      );
      throw new CliError({
        code: 'BILLING_QUERY_FAILED',
        message: 'No billing summary query succeeded.',
        exitCode: failures.some((item) => item.errorCode === 'AUTH_REQUIRED')
          ? 2
          : failures.some((item) => item.errorCode === 'NETWORK_ERROR')
            ? 3
            : 1,
      });
    }
    const cycles = new Map<string, BillingOverview['cycles'][number]>();
    const scopeKeys = scopes.map(() => new Set<string>());
    const scopeMonths = scopes.map(() => new Set<string>());
    const scopeIdentitiesValid = scopes.map(() => true);
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      if (result.status === 'rejected') {
        diagnostics.push(
          safeQueryDiagnostic(
            `ListSettleBillTotalSummary/${scopes[i].charge || 'all'}`,
            result.reason,
          ),
        );
        continue;
      }
      const seen = new Map<string, string | null>();
      const conflicts = new Set<string>();
      for (let rowIndex = 0; rowIndex < result.value.length; rowIndex++) {
        const row = queryRecord(result.value[rowIndex]);
        const cycle = row?.BillingCycle;
        const billingMonth =
          typeof cycle === 'string' && /^\d{6}$/.test(cycle)
            ? `${cycle.slice(0, 4)}-${cycle.slice(4)}`
            : typeof cycle === 'string'
              ? cycle
              : '';
        if (
          !Number.isFinite(monthIndex(billingMonth)) ||
          billingMonth < options.from ||
          billingMonth > options.to
        ) {
          scopeIdentitiesValid[i] = false;
          addDiagnostic(
            'INVALID_CYCLE_IDENTITY',
            'A billing row has an invalid month or lies outside the requested range.',
          );
          continue;
        }
        const currency = strictCurrency(row?.Currency);
        if (currency === null) {
          scopeIdentitiesValid[i] = false;
          addDiagnostic('INVALID_CYCLE_IDENTITY', 'A billing row has an unavailable currency.');
        } else {
          scopeMonths[i].add(billingMonth);
        }
        const key =
          currency === null
            ? `${billingMonth}/unknown/${i}/${rowIndex}`
            : `${billingMonth}/${currency}`;
        if (currency !== null) scopeKeys[i].add(key);
        const item = cycles.get(key) ?? {
          billingMonth,
          currency,
          paygAmount: null,
          subscriptionAmount: null,
          totalAmount: null,
          pretaxPayableAmount: null,
          taxAmount: null,
        };
        const fields =
          scopes[i].field === 'totalAmount' || options.chargeType !== 'all'
            ? ([
                [scopes[i].field, 'TotalPricePostTaxFee'],
                ['pretaxPayableAmount', 'TotalPriceSettleFee'],
                ['taxAmount', 'TotalPriceTaxFee'],
              ] as const)
            : ([[scopes[i].field, 'TotalPricePostTaxFee']] as const);
        for (const [field, source] of fields) {
          let amount = currency === null ? null : strictAmount(row?.[source]);
          const fieldKey = `${key}/${field}`;
          if (amount === null)
            addDiagnostic(
              'INCOMPLETE_AMOUNT',
              `The ${field} value for ${billingMonth} ${currency ?? 'unknown currency'} is unavailable.`,
            );
          if (seen.has(fieldKey) && seen.get(fieldKey) !== amount) {
            conflicts.add(fieldKey);
            addDiagnostic(
              'CONFLICTING_AMOUNT',
              `Conflicting ${field} summary rows for ${billingMonth} ${currency ?? 'unknown currency'}.`,
            );
          }
          seen.set(fieldKey, amount);
          if (conflicts.has(fieldKey)) amount = null;
          item[field] = amount;
        }
        cycles.set(key, item);
      }
    }
    for (const item of cycles.values()) {
      if (item.currency !== null) {
        const key = `${item.billingMonth}/${item.currency}`;
        scopes.forEach((scope, index) => {
          if (results[index].status === 'fulfilled' && !scopeKeys[index].has(key)) {
            const diagnostic = addDiagnostic(
              'INCOMPLETE_AMOUNT',
              `The ${scope.field} summary row for ${item.billingMonth} ${item.currency} is missing.`,
            );
            // A different currency's row is not evidence of an empty charge category.
            if (
              scope.type !== 'all' &&
              scopeIdentitiesValid[index] &&
              !scopeMonths[index].has(item.billingMonth)
            ) {
              (item.emptyChargeTypes ??= []).push(scope.type);
              emptyAmountDiagnostics.add(diagnostic);
            }
          }
        });
      }
      if (
        item.paygAmount !== null &&
        item.subscriptionAmount !== null &&
        item.totalAmount !== null &&
        sumQueryAmounts([item.paygAmount, item.subscriptionAmount]) !== item.totalAmount
      )
        addDiagnostic(
          'SUMMARY_AMOUNT_MISMATCH',
          'Split amounts differ from the authoritative total.',
        );
      if (
        item.pretaxPayableAmount !== null &&
        item.taxAmount !== null &&
        item.totalAmount !== null &&
        sumQueryAmounts([item.pretaxPayableAmount, item.taxAmount]) !== item.totalAmount
      )
        addDiagnostic(
          'SUMMARY_AMOUNT_MISMATCH',
          'Pretax and tax amounts differ from the authoritative total.',
        );
    }
    return {
      period: { from: options.from, to: options.to },
      cycles: [...cycles.values()].sort(
        (a, b) =>
          b.billingMonth.localeCompare(a.billingMonth) ||
          (a.currency ?? '').localeCompare(b.currency ?? ''),
      ),
      ...(diagnostics.length ? { diagnostics } : {}),
      ...(emptyAmountDiagnostics.size
        ? { displayDiagnostics: diagnostics.filter((item) => !emptyAmountDiagnostics.has(item)) }
        : {}),
    };
  } finally {
    ctx.close();
  }
}

export async function getBillingTotalDue(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<BillingTotalDue> {
  const ctx = new BillingQueryContext(signal);
  try {
    const nbid = await loadBillingNbid(api, ctx);
    let raw: unknown;
    try {
      raw = await ctx.run((current) =>
        api.callFlatApi<unknown>({
          product: 'BssOpenAPI-V3',
          action: 'QueryRepaymentInfo',
          params: { Nbid: nbid },
          signal: current,
        }),
      );
    } catch (error) {
      ctx.throwIfStopped();
      if (confirmsNoData(error)) return { balances: [] };
      throw error;
    }
    if (confirmsNoData(raw)) return { balances: [] };
    const response = responseObject(raw);
    const rows = queryRecord(response.Data)?.RepaymentInfoList;
    if (!Array.isArray(rows))
      throw protocolError('Repayment response is missing RepaymentInfoList.');
    ctx.consumeRecords(rows.length);
    const balances = new Map<string, { currency: string | null; amounts: Array<string | null> }>();
    const diagnostics: BillingQueryDiagnostic[] = [];
    rows.forEach((value, index) => {
      const row = queryRecord(value);
      if (!row) throw protocolError('Repayment response contains an invalid row.');
      const currency = strictCurrency(row.Currency);
      const amount = currency === null ? null : strictAmount(row.CanWriteoffAmount);
      if (currency === null || amount === null)
        diagnostics.push({
          api: 'QueryRepaymentInfo',
          errorCode: 'INCOMPLETE_AMOUNT',
          errorMessage: 'An unpaid amount or its currency is unavailable.',
        });
      const key = currency ?? `unknown/${index}`;
      const balance = balances.get(key) ?? { currency, amounts: [] };
      balance.amounts.push(amount);
      balances.set(key, balance);
    });
    return {
      balances: [...balances.values()].map((item) => ({
        currency: item.currency,
        unpaidAmount: item.amounts.some((amount) => amount === null)
          ? null
          : sumQueryAmounts(item.amounts as string[]),
      })),
      ...(diagnostics.length ? { diagnostics } : {}),
    };
  } finally {
    ctx.close();
  }
}
