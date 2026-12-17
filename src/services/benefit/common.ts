import { CliError, configError, networkError } from '../../utils/errors.js';
import { site } from '../../site.js';
import type { Diagnostic } from '../../types/benefit.js';

/** Return one result per setting while retaining unassociated results. */
export function uniqueSettingResults<
  T extends { modelCode: string | null; templateCode: string | null },
>(items: readonly T[], scope: 'model' | 'models' | 'all'): readonly T[] {
  if (scope !== 'models') return items;
  const seen = new Set<string>();
  return items.filter(({ modelCode, templateCode }) => {
    if (modelCode === null || templateCode === null) return true;
    if (seen.has(templateCode)) return false;
    seen.add(templateCode);
    return true;
  });
}

export function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function string(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}
export function benefitError(code: string, message: string): CliError {
  return new CliError({
    code,
    message,
    exitCode: 1,
    ...(code === 'ACCOUNT_NOT_COMPLETE'
      ? { hint: `Complete payment information: ${site.features.benefit.paymentUrl}` }
      : {}),
  });
}
export function diagnostic(error: unknown): Diagnostic {
  const e = error as { code?: unknown; message?: unknown } | null;
  return {
    code: typeof e?.code === 'string' ? e.code : 'BENEFIT_REQUEST_FAILED',
    message: typeof e?.message === 'string' ? e.message : String(error),
  };
}
export function commodities(codes: unknown): string[] {
  if (
    !Array.isArray(codes) ||
    !codes.length ||
    codes.some((code) => typeof code !== 'string' || !code.trim() || code.trim() !== code)
  )
    throw configError('Benefit model commodities must be a non-empty list of codes.');
  return [...new Set(codes)] as string[];
}
export function checkSignal(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw signal.reason instanceof CliError
      ? signal.reason
      : new CliError({ code: 'USER_INTERRUPT', message: 'Command interrupted.', exitCode: 130 });
}
export function requestBudget(external?: AbortSignal) {
  const controller = new AbortController();
  const abort = () =>
    controller.abort(
      external?.reason instanceof CliError
        ? external.reason
        : new CliError({ code: 'USER_INTERRUPT', message: 'Command interrupted.', exitCode: 130 }),
    );
  external?.addEventListener('abort', abort, { once: true });
  if (external?.aborted) abort();
  const timer = setTimeout(
    () => controller.abort(networkError('Benefit collection timed out.')),
    30000,
  );
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', abort);
    },
  };
}
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    checkSignal(signal);
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
/** Check the business error fields in an unwrapped Benefit response. */
export function isBusinessRejection(code: string | null, message: string | null): boolean {
  return code !== null && message !== null && !['200', 'Success', 'SUCCESS', 'OK'].includes(code);
}

export function businessResponse(raw: unknown, checkCode = false): Record<string, unknown> {
  const data = object(raw);
  if (!data) throw benefitError('BENEFIT_INVALID_RESPONSE', 'Invalid benefit response.');
  const code = string(data.Code ?? data.code);
  const message = string(data.Message ?? data.message);
  if (
    data.Success === false ||
    data.success === false ||
    (checkCode && isBusinessRejection(code, message))
  )
    throw benefitError(code ?? 'BENEFIT_REJECTED', message ?? 'The request was rejected.');
  return data;
}
export function dateValue(value: unknown, milliseconds = false): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (milliseconds && typeof value === 'number' && Number.isSafeInteger(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value !== 'string' || !value.trim()) return null;
  const calendar = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (calendar) {
    const year = Number(calendar[1]),
      month = Number(calendar[2]),
      day = Number(calendar[3]);
    if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate())
      return null;
  }
  if (milliseconds && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return null;
  const date = new Date(
    value.replace(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2}:\d{2})/, '$1/$2/$3 $4'),
  );
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
