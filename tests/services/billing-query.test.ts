import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BillingQueryContext,
  protocolError,
  queryRecord,
  safeQueryDiagnostic,
  strictAmount,
  strictCurrency,
  subtractQueryAmounts,
  sumQueryAmounts,
} from '../../src/services/billing-query.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('Strict billing values', () => {
  it('accepts only object records', () => {
    expect(queryRecord({ Data: [] })).toEqual({ Data: [] });
    expect(queryRecord(null)).toBeNull();
    expect(queryRecord([])).toBeNull();
    expect(queryRecord('USD')).toBeNull();
  });

  it('keeps valid currencies and leaves absent or invalid currencies unknown', () => {
    expect(strictCurrency('USD')).toBe('USD');
    expect(strictCurrency('EUR')).toBe('EUR');
    expect(strictCurrency(undefined)).toBeNull();
    expect(strictCurrency('')).toBeNull();
    expect(strictCurrency('US')).toBeNull();
    expect(strictCurrency(840)).toBeNull();
  });

  it.each([
    undefined,
    null,
    '',
    'NaN',
    'Infinity',
    '1e3',
    '1,000.00',
    '****',
    true,
    {},
    NaN,
    Infinity,
  ])('preserves malformed monetary input %j as unknown', (value) => {
    expect(strictAmount(value)).toBeNull();
  });

  it('preserves genuine zero, finite numbers, and signed decimal values', () => {
    expect(strictAmount('0.00')).toBe('0.00');
    expect(strictAmount(0)).toBe('0.00');
    expect(strictAmount(0.12)).toBe('0.12');
    expect(strictAmount('-17.25')).toBe('-17.25');
    expect(strictAmount('9007199254740993.01')).toBe('9007199254740993.01');
    expect(strictAmount(9007199254740992)).toBeNull();
    expect(strictAmount(1e-8)).toBe('0.00000001');
    expect(strictAmount('0.1234567890123')).toBeNull();
    expect(strictAmount('0.1234567890120')).toBe('0.123456789012');
  });

  it('adds decimal values exactly without rounding to cents', () => {
    expect(sumQueryAmounts(['0.10', '0.20'])).toBe('0.30');
    expect(sumQueryAmounts(['9007199254740993.01', '0.02'])).toBe('9007199254740993.03');
    expect(sumQueryAmounts(['0.000001', '0.000009'])).toBe('0.00001');
    expect(sumQueryAmounts(['-1.25', '0.25'])).toBe('-1.00');
    expect(sumQueryAmounts([])).toBe('0.00');
    expect(sumQueryAmounts(['-0.000000000001', '0.000000000001'])).toBe('0.00');
    expect(sumQueryAmounts(['1' + '0'.repeat(309), '0.01'])).toBe('1' + '0'.repeat(309) + '.01');
    expect(() => sumQueryAmounts(['1', 'invalid'])).toThrow('supported precision');
  });

  it('subtracts decimal values exactly and keeps negative results', () => {
    expect(subtractQueryAmounts('108.30', '8.10')).toBe('100.20');
    expect(subtractQueryAmounts('9007199254740993.03', '0.02')).toBe('9007199254740993.01');
    expect(subtractQueryAmounts('0.00001', '0.000009')).toBe('0.000001');
    expect(subtractQueryAmounts('1.00', '2.25')).toBe('-1.25');
  });

  it('uses a nonzero protocol error and sanitizes external error diagnostics', () => {
    expect(protocolError('Missing required array')).toMatchObject({ exitCode: 1 });
    const diagnostic = safeQueryDiagnostic(
      'ListSettleBillTotalSummary',
      new Error('Mock payment material: mock-card-material'),
    );
    expect(diagnostic.api).toBe('ListSettleBillTotalSummary');
    expect(JSON.stringify(diagnostic)).not.toContain('mock-card-material');
    const unknownCode = safeQueryDiagnostic(
      'QueryRepaymentInfo',
      Object.assign(new Error('mock raw response material'), {
        code: 'MOCK_UNKNOWN_' + 'X'.repeat(400),
      }),
    );
    expect(unknownCode.errorCode.length).toBeLessThan(100);
    expect(JSON.stringify(unknownCode)).not.toContain('mock raw response material');
  });
});

describe('Billing query execution budget', () => {
  it('degrades optional budget exhaustion without releasing the primary collection limit', async () => {
    const context = new BillingQueryContext();
    try {
      for (let index = 0; index < 200; index++) await context.run(async () => undefined);
      const optional = vi.fn(async () => 'unused');
      await expect(context.runOptional(optional)).rejects.toMatchObject({ exitCode: 1 });
      expect(optional).not.toHaveBeenCalled();
      expect(context.signal.aborted).toBe(false);
      await expect(context.run(optional)).rejects.toMatchObject({ exitCode: 1 });
      expect(context.signal.aborted).toBe(true);
    } finally {
      context.close();
    }
  });
  it('keeps optional record exhaustion local while mandatory exhaustion stops the context', () => {
    const context = new BillingQueryContext();
    try {
      context.consumeRecords(20_000);
      expect(() => context.consumeRecords(1, { optional: true })).toThrow();
      expect(context.signal.aborted).toBe(false);
      expect(() => context.consumeRecords(1)).toThrow();
      expect(context.signal.aborted).toBe(true);
    } finally {
      context.close();
    }
  });
  it('passes one command signal to every dispatched external request', async () => {
    const context = new BillingQueryContext();
    const request = vi.fn(async (signal: AbortSignal) => {
      expect(signal).toBe(context.signal);
      return 'completed';
    });
    await expect(context.run(request)).resolves.toBe('completed');
    expect(request).toHaveBeenCalledTimes(1);
    context.close();
  });

  it('rejects a pre-canceled execution without dispatching its request', async () => {
    const controller = new AbortController();
    controller.abort();
    const context = new BillingQueryContext(controller.signal);
    const request = vi.fn(async () => 'unexpected');
    await expect(context.run(request)).rejects.toMatchObject({ exitCode: 130 });
    expect(request).not.toHaveBeenCalled();
    context.close();
  });

  it('cancels an in-flight request promptly even when the dependency ignores its signal', async () => {
    const controller = new AbortController();
    const context = new BillingQueryContext(controller.signal);
    let finish: (value: string) => void = () => {};
    const pending = context.run(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 130 });
    controller.abort();
    await assertion;
    finish('late value');
    expect(() => context.throwIfStopped()).toThrow();
    context.close();
  });

  it('limits simultaneous external requests to four while retaining queued work', async () => {
    const context = new BillingQueryContext();
    const finishes: Array<(value: string) => void> = [];
    const request = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishes.push(resolve);
        }),
    );
    const tasks = Array.from({ length: 6 }, () => context.run(request));
    await Promise.resolve();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(4);
    finishes[0]!('first');
    await tasks[0];
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(5));
    finishes[1]!('second');
    await tasks[1];
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(6));
    finishes[2]!('third');
    finishes[3]!('fourth');
    finishes[4]!('fifth');
    finishes[5]!('sixth');
    await expect(Promise.all(tasks)).resolves.toEqual([
      'first',
      'second',
      'third',
      'fourth',
      'fifth',
      'sixth',
    ]);
    context.close();
  });

  it('stops queued dispatches after cancellation', async () => {
    const controller = new AbortController();
    const context = new BillingQueryContext(controller.signal);
    const request = vi.fn(() => new Promise<string>(() => {}));
    const tasks = Array.from({ length: 6 }, () => context.run(request));
    const outcomes = Promise.allSettled(tasks);
    await Promise.resolve();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(4);
    controller.abort();
    const result = await outcomes;
    expect(result).toHaveLength(6);
    for (const outcome of result) {
      expect(outcome).toMatchObject({ status: 'rejected', reason: { exitCode: 130 } });
    }
    expect(request).toHaveBeenCalledTimes(4);
    context.close();
  });

  it('uses one thirty-second deadline including unresolved external requests', async () => {
    vi.useFakeTimers();
    const context = new BillingQueryContext();
    const pending = context.run(() => new Promise<string>(() => {}));
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30_001);
    await assertion;
    expect(context.signal.aborted).toBe(true);
    context.close();
  });

  it('permits two hundred requests and rejects the next before dispatch', async () => {
    const context = new BillingQueryContext();
    const request = vi.fn(async () => 'completed');
    for (let index = 0; index < 200; index++) await context.run(request);
    await expect(context.run(request)).rejects.toMatchObject({ exitCode: 1 });
    expect(request).toHaveBeenCalledTimes(200);
    context.close();
  });

  it('counts all raw records against one twenty-thousand-record budget', () => {
    const context = new BillingQueryContext();
    context.consumeRecords(19_999);
    context.consumeRecords(1);
    expect(() => context.consumeRecords(1)).toThrow();
    context.close();
  });

  it('reserves only fifty optional name requests within the command context', () => {
    const context = new BillingQueryContext();
    for (let index = 0; index < 50; index++) expect(context.reserveNameRequest()).toBe(true);
    expect(context.reserveNameRequest()).toBe(false);
    context.close();
  });

  it.each(['records', 'names', 'requests'] as const)(
    'shares optional %s exhaustion with every display page without stopping mandatory work or independent queries',
    async (limit) => {
      const context = new BillingQueryContext();
      const sibling = context.forDisplayPage();
      const independent = new BillingQueryContext();
      const later = sibling.forDisplayPage();
      try {
        if (limit === 'records') {
          context.consumeRecords(20_000);
          expect(() => context.consumeRecords(1, { optional: true })).toThrow();
        } else if (limit === 'names') {
          for (let index = 0; index < 50; index++) expect(context.reserveNameRequest()).toBe(true);
          expect(context.reserveNameRequest()).toBe(false);
        } else {
          for (let index = 0; index < 200; index++) await context.runOptional(async () => 'done');
          await expect(context.runOptional(async () => 'unexpected')).rejects.toMatchObject({
            exitCode: 1,
          });
        }
        const request = vi.fn(async () => 'unexpected');
        for (const page of [context, sibling, later]) {
          expect.soft(page.reserveNameRequest()).toBe(false);
          const optionalOutcome = await page.runOptional(request).catch((error: unknown) => error);
          expect.soft(optionalOutcome).toMatchObject({ exitCode: 1 });
          const directOutcome = await page
            .run(request, { optional: true })
            .catch((error: unknown) => error);
          expect.soft(directOutcome).toMatchObject({ exitCode: 1 });
          expect.soft(page.signal.aborted).toBe(false);
        }
        expect.soft(request).not.toHaveBeenCalled();
        expect(independent.reserveNameRequest()).toBe(true);
        await expect(independent.runOptional(async () => 'independent')).resolves.toBe(
          'independent',
        );
        if (limit === 'requests') {
          await expect(later.run(request)).rejects.toMatchObject({ exitCode: 1 });
          expect(later.signal.aborted).toBe(true);
          expect(request).not.toHaveBeenCalled();
        } else {
          await expect(later.run(async () => 'required')).resolves.toBe('required');
          expect(later.signal.aborted).toBe(false);
          if (limit === 'records') {
            expect(() => later.consumeRecords(1)).toThrow();
            expect(later.signal.aborted).toBe(true);
          }
        }
      } finally {
        context.close();
        sibling.close();
        later.close();
        independent.close();
      }
    },
  );

  it('shares request, record and name counters rather than refreshing them on display pages', async () => {
    const budget = { requests: 199, records: 19_999, names: 49 };
    const context = new BillingQueryContext(undefined, budget);
    const display = context.forDisplayPage();
    try {
      expect(display.reserveNameRequest()).toBe(true);
      display.consumeRecords(1);
      await expect(display.run(async () => 'last required request')).resolves.toBe(
        'last required request',
      );
      expect(budget).toMatchObject({ requests: 200, records: 20_000, names: 50 });
      expect(budget).toMatchObject({ active: 0, waiters: [] });
      expect(context.reserveNameRequest()).toBe(false);
      const request = vi.fn(async () => 'unexpected');
      await expect(context.runOptional(request)).rejects.toMatchObject({ exitCode: 1 });
      expect(request).not.toHaveBeenCalled();
      expect(() => context.consumeRecords(1)).toThrow();
      expect(context.signal.aborted).toBe(true);
    } finally {
      display.close();
      context.close();
    }
  });

  it('does not dispatch queued optional work after a sibling stops names, but keeps queued required work', async () => {
    const context = new BillingQueryContext();
    const sibling = context.forDisplayPage();
    const finishes: Array<() => void> = [];
    const active = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishes.push(() => resolve('collected'));
        }),
    );
    const tasks = Array.from({ length: 4 }, () => context.run(active));
    const optional = vi.fn(async () => 'unexpected');
    const required = vi.fn(async () => 'required');
    const queuedOptional = context.runOptional(optional);
    const queuedRequired = context.run(required);
    const outcome = Promise.allSettled([...tasks, queuedOptional, queuedRequired]);
    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(active).toHaveBeenCalledTimes(4);
      expect(optional).not.toHaveBeenCalled();
      sibling.consumeRecords(20_000);
      expect(() => sibling.consumeRecords(1, { optional: true })).toThrow();
      for (const finish of finishes) finish();
      const results = await outcome;
      expect(results.slice(0, 4)).toEqual(
        Array.from({ length: 4 }, () => ({ status: 'fulfilled', value: 'collected' })),
      );
      expect.soft(results[4]).toMatchObject({ status: 'rejected', reason: { exitCode: 1 } });
      expect(results[5]).toEqual({ status: 'fulfilled', value: 'required' });
      expect.soft(optional).not.toHaveBeenCalled();
      expect(required).toHaveBeenCalledTimes(1);
      expect(context.signal.aborted).toBe(false);
    } finally {
      for (const finish of finishes) finish();
      sibling.close();
      context.close();
      await outcome;
    }
  });

  it.each([1, 3])(
    'passes a single available slot through %i stopped optional waiters to mandatory work',
    async (optionalCount) => {
      vi.useFakeTimers();
      const context = new BillingQueryContext();
      const finishes: Array<() => void> = [];
      const active = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            finishes.push(() => resolve('collected'));
          }),
      );
      const tasks = Array.from({ length: 4 }, () => context.run(active));
      const optional = vi.fn(async () => 'unexpected');
      const queuedOptional = Array.from({ length: optionalCount }, () =>
        context.runOptional(optional),
      );
      const required = vi.fn(async () => 'required');
      const queuedRequired = context.run(required);
      const outcome = Promise.allSettled([...tasks, ...queuedOptional, queuedRequired]);
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(active).toHaveBeenCalledTimes(4);
        context.consumeRecords(20_000);
        expect(() => context.consumeRecords(1, { optional: true })).toThrow();
        finishes[0]!();
        await tasks[0];
        await vi.advanceTimersByTimeAsync(0);
        expect(optional).not.toHaveBeenCalled();
        expect(required).toHaveBeenCalledTimes(1);
        await expect(queuedRequired).resolves.toBe('required');
        for (const pending of queuedOptional)
          await expect(pending).rejects.toMatchObject({ exitCode: 1 });
        expect(context.signal.aborted).toBe(false);
      } finally {
        for (const finish of finishes) finish();
        context.close();
        await outcome;
      }
    },
  );

  it('passes a freed slot after optional request-budget rejection so mandatory rejection is immediate', async () => {
    vi.useFakeTimers();
    const context = new BillingQueryContext(undefined, { requests: 196, records: 0, names: 0 });
    const finishes: Array<() => void> = [];
    const tasks = Array.from({ length: 4 }, () =>
      context.run(
        () =>
          new Promise<void>((resolve) => {
            finishes.push(resolve);
          }),
      ),
    );
    const optional = vi.fn(async () => 'unexpected');
    const required = vi.fn(async () => 'unexpected');
    const optionalOutcome = context.runOptional(optional).catch((error: unknown) => error);
    const requiredOutcome = context.run(required).catch((error: unknown) => error);
    const outcome = Promise.allSettled([...tasks, optionalOutcome, requiredOutcome]);
    try {
      await vi.advanceTimersByTimeAsync(0);
      finishes[0]!();
      await tasks[0];
      await vi.advanceTimersByTimeAsync(0);
      expect(optional).not.toHaveBeenCalled();
      expect(required).not.toHaveBeenCalled();
      expect(context.signal.aborted).toBe(true);
      await expect(optionalOutcome).resolves.toMatchObject({ exitCode: 1 });
      await expect(requiredOutcome).resolves.toMatchObject({ exitCode: 1 });
    } finally {
      for (const finish of finishes) finish();
      context.close();
      await outcome;
    }
  });

  it('checks optional stop again immediately before microtask dispatch', async () => {
    const context = new BillingQueryContext();
    const sibling = context.forDisplayPage();
    const request = vi.fn(async () => 'unexpected');
    const pending = context.runOptional(request);
    const outcome = pending.catch((error: unknown) => error);
    try {
      expect(request).not.toHaveBeenCalled();
      sibling.consumeRecords(20_000);
      expect(() => sibling.consumeRecords(1, { optional: true })).toThrow();
      expect.soft(await outcome).toMatchObject({ exitCode: 1 });
      expect.soft(request).not.toHaveBeenCalled();
      expect(context.signal.aborted).toBe(false);
    } finally {
      sibling.close();
      context.close();
    }
  });

  it('preserves Ctrl+C 130 across display pages even after optional names have stopped', async () => {
    const controller = new AbortController();
    const context = new BillingQueryContext(controller.signal);
    const display = context.forDisplayPage();
    try {
      context.consumeRecords(20_000);
      expect(() => context.consumeRecords(1, { optional: true })).toThrow();
      controller.abort();
      const request = vi.fn(async () => 'unexpected');
      await expect(display.runOptional(request)).rejects.toMatchObject({ exitCode: 130 });
      await expect(display.run(request)).rejects.toMatchObject({ exitCode: 130 });
      expect(request).not.toHaveBeenCalled();
    } finally {
      display.close();
      context.close();
    }
  });

  it('stops every later request after the shared raw-record budget is exceeded', async () => {
    const context = new BillingQueryContext();
    expect(() => context.consumeRecords(20_001)).toThrow();
    const request = vi.fn(async () => 'unexpected');
    await expect(context.run(request)).rejects.toMatchObject({ exitCode: 1 });
    expect(context.signal.aborted).toBe(true);
    expect(request).not.toHaveBeenCalled();
    context.close();
  });
});
