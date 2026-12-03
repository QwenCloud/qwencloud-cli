import type { ApiClient } from '../api/api-client.js';
import { CliError, isGatewayAuthenticationError } from '../utils/errors.js';
import { loginCommand } from '../utils/runtime-mode.js';
import { sumDecimalAmounts } from '../utils/decimal-amount.js';
import type { BillingQueryDiagnostic } from '../types/billing-query.js';
export type { BillingQueryDiagnostic } from '../types/billing-query.js';

export function protocolError(message: string): CliError {
  return new CliError({ code: 'PROTOCOL_ERROR', message, exitCode: 1 });
}

export function queryRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function checkBillingAuthentication(value: unknown): void {
  const raw = queryRecord(value);
  if (
    !['BailianGateway.Login.NotLogined', 'AUTH_REQUIRED', 'TOKEN_EXPIRED'].includes(
      String(raw?.Code ?? raw?.code ?? ''),
    )
  )
    return;
  throw new CliError({
    code: 'AUTH_REQUIRED',
    message: `Billing identity could not be verified. Run: ${loginCommand()}`,
    exitCode: 2,
  });
}

export function strictCurrency(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value.trim()) ? value.trim() : null;
}

/** Validate before using the existing twelve-decimal arithmetic, without rounding tiny values. */
export function strictAmount(value: unknown): string | null {
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  let text = String(value).trim();
  if (typeof value === 'number' && /e/i.test(text)) {
    const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(text);
    if (!match) return null;
    const digits = match[2] + (match[3] ?? '');
    const point = match[2].length + Number(match[4]);
    text =
      match[1] +
      (point <= 0
        ? `0.${'0'.repeat(-point)}${digits}`
        : point >= digits.length
          ? digits + '0'.repeat(point - digits.length)
          : `${digits.slice(0, point)}.${digits.slice(point)}`);
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const negative = text.startsWith('-');
  const [integer, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const trimmedFraction = fraction.replace(/0+$/, '');
  if (trimmedFraction.length > 12) return null;
  const whole = integer.replace(/^0+(?=\d)/, '');
  if (whole === '0' && !trimmedFraction) return '0.00';
  return `${negative ? '-' : ''}${whole}.${trimmedFraction.padEnd(2, '0')}`;
}

/** Exact signed arithmetic for the new queries, including decimals above Number's range. */
export function sumQueryAmounts(values: string[]): string {
  const amounts = values.map((value) => {
    const validated = strictAmount(value);
    if (validated === null)
      throw protocolError('An amount cannot be summed at the supported precision.');
    return validated;
  });
  return strictAmount(sumDecimalAmounts(amounts))!;
}

export function subtractQueryAmounts(left: string, right: string): string {
  return sumQueryAmounts([left, right.startsWith('-') ? right.slice(1) : `-${right}`]);
}

export function safeQueryDiagnostic(api: string, error: unknown): BillingQueryDiagnostic {
  const object = queryRecord(error);
  const status = object?.status ?? object?.statusCode;
  const name = error instanceof Error ? error.name : '';
  const classified =
    error instanceof CliError
      ? error
      : {
          code: object?.code,
          exitCode:
            isGatewayAuthenticationError(error) ||
            status === 401 ||
            status === 403 ||
            /Auth|TokenExpired/.test(name) ||
            (error instanceof Error && /^(?:HTTP\s+)?(?:401|403)(?:\b|$)/i.test(error.message))
              ? 2
              : name === 'AbortError'
                ? 130
                : name === 'RequestTimeoutError' ||
                    (typeof status === 'number' && status >= 500) ||
                    (error instanceof Error &&
                      /network|fetch failed|timed? ?out|ECONN|ENOTFOUND/i.test(error.message))
                  ? 3
                  : 1,
        };
  const protocol =
    error instanceof SyntaxError ||
    (error instanceof Error && ['ResponseParseError', 'GatewayShapeError'].includes(error.name)) ||
    classified.code === 'PROTOCOL_ERROR';
  const errorCode = protocol
    ? 'PROTOCOL_ERROR'
    : classified.exitCode === 2
      ? 'AUTH_REQUIRED'
      : classified.exitCode === 3
        ? 'NETWORK_ERROR'
        : classified.exitCode === 130
          ? 'INTERRUPTED'
          : 'SERVICE_UNAVAILABLE';
  const errorMessage =
    errorCode === 'AUTH_REQUIRED'
      ? `Billing identity could not be verified. Run: ${loginCommand()}`
      : errorCode === 'NETWORK_ERROR'
        ? 'The billing service could not be reached.'
        : errorCode === 'PROTOCOL_ERROR'
          ? 'The billing response could not be verified.'
          : errorCode === 'INTERRUPTED'
            ? 'The billing query was cancelled.'
            : 'The billing service is temporarily unavailable.';
  return { api, errorCode, errorMessage };
}

export function safeQueryError(error: unknown): CliError {
  if (error instanceof CliError && [1, 2, 3, 4, 130].includes(error.exitCode) && !error.detail)
    return error;
  const diagnostic = safeQueryDiagnostic('Billing', error);
  return new CliError({
    code: diagnostic.errorCode,
    message: diagnostic.errorMessage,
    exitCode:
      diagnostic.errorCode === 'AUTH_REQUIRED'
        ? 2
        : diagnostic.errorCode === 'NETWORK_ERROR'
          ? 3
          : diagnostic.errorCode === 'INTERRUPTED'
            ? 130
            : 1,
  });
}

interface BillingQueryWaiter {
  signal: AbortSignal;
  resume: () => void;
}

interface BillingQueryBudget {
  requests: number;
  records: number;
  names: number;
  namesStopped?: boolean;
  active?: number;
  waiters?: BillingQueryWaiter[];
}

/** Mandatory collection and optional lookups share the initial deadline and request budget. */
export class BillingQueryContext {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly stop: Promise<never>;
  private rejectStop!: (error: CliError) => void;
  private stopped: CliError | undefined;
  private readonly timer: ReturnType<typeof setTimeout>;
  private get active(): number {
    return this.budget.active ?? 0;
  }
  private set active(value: number) {
    this.budget.active = value;
  }
  private get waiters(): BillingQueryWaiter[] {
    return (this.budget.waiters ??= []);
  }
  private readonly cancel = () =>
    this.finish(
      new CliError({
        code: 'INTERRUPTED',
        message: 'Billing query cancelled.',
        exitCode: 130,
      }),
    );

  constructor(
    private readonly externalSignal?: AbortSignal,
    private readonly budget: BillingQueryBudget = { requests: 0, records: 0, names: 0 },
  ) {
    this.stop = new Promise<never>((_, reject) => {
      this.rejectStop = reject;
    });
    // close() may happen after the final request, when no race is listening.
    void this.stop.catch(() => {});
    this.timer = setTimeout(
      () =>
        this.finish(
          new CliError({
            code: 'NETWORK_ERROR',
            message: 'Billing query exceeded the 30 second deadline.',
            exitCode: 3,
          }),
        ),
      30_000,
    );
    externalSignal?.addEventListener('abort', this.cancel, { once: true });
    if (externalSignal?.aborted) this.cancel();
  }

  forDisplayPage(): BillingQueryContext {
    return new BillingQueryContext(this.externalSignal, this.budget);
  }

  throwIfStopped({ allowDeadline = false }: { allowDeadline?: boolean } = {}): void {
    if (allowDeadline && this.stopped?.exitCode === 3) {
      if (this.externalSignal?.aborted)
        throw new CliError({
          code: 'INTERRUPTED',
          message: 'Billing query cancelled.',
          exitCode: 130,
        });
      return;
    }
    if (this.stopped) throw this.stopped;
  }

  private finish(error: CliError): void {
    if (this.stopped) return;
    this.stopped = error;
    this.controller.abort(error);
    this.rejectStop(error);
    clearTimeout(this.timer);
    this.externalSignal?.removeEventListener('abort', this.cancel);
  }

  private failBudget(message: string, optional: boolean): never {
    const error = protocolError(message);
    if (optional) this.budget.namesStopped = true;
    else this.finish(error);
    throw error;
  }

  private throwIfNamesStopped(optional: boolean): void {
    if (optional && this.budget.namesStopped)
      throw protocolError('Billing name lookups have stopped.');
  }

  private wakeNextRequest(): void {
    if (this.active >= 4) return;
    for (let waiter = this.waiters.shift(); waiter; waiter = this.waiters.shift()) {
      if (waiter.signal.aborted) continue;
      waiter.resume();
      return;
    }
  }

  async run<T>(
    request: (signal: AbortSignal) => Promise<T>,
    options: { optional?: boolean } = {},
  ): Promise<T> {
    this.throwIfStopped();
    this.throwIfNamesStopped(options.optional === true);
    try {
      while (this.active >= 4) {
        let resume!: () => void;
        const ready = new Promise<void>((resolve) => {
          resume = resolve;
        });
        const waiter = { signal: this.signal, resume };
        this.waiters.push(waiter);
        try {
          await Promise.race([ready, this.stop]);
        } finally {
          const index = this.waiters.indexOf(waiter);
          if (index !== -1) this.waiters.splice(index, 1);
        }
        this.throwIfStopped();
        this.throwIfNamesStopped(options.optional === true);
      }
      if (this.budget.requests >= 200)
        this.failBudget(
          'Billing query exceeded the 200 request budget.',
          options.optional === true,
        );
    } catch (error) {
      this.wakeNextRequest();
      throw error;
    }
    this.budget.requests += 1;
    this.active += 1;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => {
          this.throwIfStopped();
          this.throwIfNamesStopped(options.optional === true);
          return request(this.signal);
        }),
        this.stop,
      ]);
      this.throwIfStopped();
      return result;
    } finally {
      this.active -= 1;
      this.wakeNextRequest();
    }
  }

  runOptional<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return this.run(request, { optional: true });
  }

  consumeRecords(count: number, options: { optional?: boolean } = {}): void {
    this.throwIfStopped();
    if (!Number.isSafeInteger(count) || count < 0 || this.budget.records + count > 20_000)
      this.failBudget(
        'Billing query exceeded the 20,000 record budget.',
        options.optional === true,
      );
    this.budget.records += count;
  }

  reserveNameRequest(): boolean {
    this.throwIfStopped();
    if (this.budget.namesStopped) return false;
    if (this.budget.names >= 50 || this.budget.requests >= 200) {
      this.budget.namesStopped = true;
      return false;
    }
    this.budget.names += 1;
    return true;
  }

  close(): void {
    this.finish(
      new CliError({ code: 'INTERRUPTED', message: 'Billing query closed.', exitCode: 130 }),
    );
  }
}

export async function loadBillingNbid(api: ApiClient, ctx: BillingQueryContext): Promise<string> {
  const raw = queryRecord(
    await ctx.run((signal) =>
      api.callFlatApi<unknown>({
        product: 'AccountCenter',
        action: 'QueryAccountBaseInfoApi',
        params: {},
        signal,
      }),
    ),
  );
  const identity = (value: unknown): string | null => {
    if (typeof value === 'string' && /^\d+$/.test(value.trim()) && !/^0+$/.test(value.trim()))
      return value.trim();
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
      ? String(value)
      : null;
  };
  checkBillingAuthentication(raw);
  const data = queryRecord(raw?.Data);
  const nested = identity(data?.NbId);
  const top = identity(raw?.NbId);
  if (
    !raw ||
    raw.Success === false ||
    raw.success === false ||
    ((raw.Code ?? raw.code) !== undefined &&
      !['Success', 'SUCCESS', '200', 'OK'].includes(String(raw.Code ?? raw.code)))
  ) {
    throw protocolError('Billing identity response could not be verified.');
  }
  if ((!nested && !top) || (data && 'NbId' in data && !nested) || ('NbId' in raw && !top))
    throw new CliError({
      code: 'AUTH_REQUIRED',
      message: `Billing identity is unavailable. Run: ${loginCommand()}`,
      exitCode: 2,
    });
  if (nested && top && nested !== top)
    throw protocolError('Billing identity response contains conflicting identities.');
  return nested ?? top!;
}
