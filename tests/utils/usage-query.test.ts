import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeUsageModels,
  parseUsagePagination,
  resolveUsageGranularity,
  resolveUsageRange,
} from '../../src/utils/usage-query.js';

const NOW = new Date('2026-11-23T18:30:00+08:00');

afterEach(() => {
  vi.unstubAllEnvs();
});

function expectPeriod(
  range: ReturnType<typeof resolveUsageRange>,
  from: string,
  to: string,
  timezone = 'Asia/Shanghai',
): void {
  expect(range.startTime).toBe(Date.parse(from));
  expect(range.endTime).toBe(Date.parse(to));
  expect(range.from).toBe(from);
  expect(range.to).toBe(to);
  expect(range.timezone).toBe(timezone);
}

describe('consumption query ranges', () => {
  it.each(['summary', 'payg', 'breakdown'] as const)(
    '%s defaults to the first local midnight of the current seven-day window',
    (kind) => {
      vi.stubEnv('TZ', 'Asia/Shanghai');
      const range = resolveUsageRange({}, kind, NOW);
      expectPeriod(range, '2026-11-16T16:00:00Z', '2026-11-23T10:30:00Z');
    },
  );

  it.each([
    ['1h', '2026-11-23T09:30:00Z', '2026-11-23T10:30:00Z'],
    ['3h', '2026-11-23T07:30:00Z', '2026-11-23T10:30:00Z'],
    ['6h', '2026-11-23T04:30:00Z', '2026-11-23T10:30:00Z'],
    ['24h', '2026-11-22T10:30:00Z', '2026-11-23T10:30:00Z'],
    ['today', '2026-11-22T16:00:00Z', '2026-11-23T16:00:00Z'],
    ['yesterday', '2026-11-21T16:00:00Z', '2026-11-22T16:00:00Z'],
    ['week', '2026-11-16T16:00:00Z', '2026-11-23T10:30:00Z'],
  ])('%s resolves its actual query interval', (period, from, to) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(resolveUsageRange({ period }, 'payg', NOW), from, to);
  });

  it.each(['payg', 'breakdown'] as const)('%s keeps the time of day for days=14', (kind) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(
      resolveUsageRange({ days: '14' }, kind, NOW),
      '2026-11-09T10:30:00Z',
      '2026-11-23T10:30:00Z',
    );
  });

  it('accepts a single date as one whole right-open local day', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(
      resolveUsageRange({ from: '2026-11-23', to: '2026-11-23' }, 'payg', NOW),
      '2026-11-22T16:00:00Z',
      '2026-11-23T16:00:00Z',
    );
  });

  it('accepts the earliest explicit calendar date through today', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(
      resolveUsageRange({ from: '2026-11-10', to: '2026-11-23' }, 'payg', NOW),
      '2026-11-09T16:00:00Z',
      '2026-11-23T16:00:00Z',
    );
  });

  it('rejects an explicit calendar start before the permitted first midnight', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expect(() =>
      resolveUsageRange(
        { from: '2026-11-09T23:59:59+08:00', to: '2026-11-23T18:30:00+08:00' },
        'payg',
        NOW,
      ),
    ).toThrow();
  });

  it('honors RFC3339 offsets independently of the machine timezone', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(
      resolveUsageRange(
        { from: '2026-11-23T00:00:00Z', to: '2026-11-23T09:00:00+08:00' },
        'payg',
        NOW,
      ),
      '2026-11-23T00:00:00Z',
      '2026-11-23T01:00:00Z',
    );
  });

  it('keeps milliseconds in both query instants and the displayed interval', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(
      resolveUsageRange(
        {
          from: '2026-11-23T04:00:00.123Z',
          to: '2026-11-23T13:00:00.456+08:00',
        },
        'payg',
        NOW,
      ),
      '2026-11-23T04:00:00.123Z',
      '2026-11-23T05:00:00.456Z',
    );
  });

  it.each([
    { from: '2026-02-29', to: '2026-03-01' },
    { from: '2026-02-29T10:00:00+08:00', to: '2026-03-01T11:00:00+08:00' },
  ])('rejects an impossible calendar date inside the permitted query window: %j', (options) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expect(() =>
      resolveUsageRange(options, 'payg', new Date('2026-03-03T12:00:00+08:00')),
    ).toThrow();
  });

  it('accepts the valid leap date inside the permitted query window', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(
      resolveUsageRange(
        { from: '2028-02-29', to: '2028-03-01' },
        'payg',
        new Date('2028-03-03T12:00:00+08:00'),
      ),
      '2028-02-28T16:00:00Z',
      '2028-03-01T16:00:00Z',
    );
  });

  it.each([
    { period: 'today', days: '1' },
    { period: 'today', from: '2026-11-23', to: '2026-11-23' },
    { days: '1', from: '2026-11-23', to: '2026-11-23' },
    { from: '2026-11-23' },
    { to: '2026-11-23' },
    { period: 'not-a-period' },
    { days: '0' },
    { days: '15' },
    { days: '1.5' },
    { days: 'NaN' },
    { days: Number.POSITIVE_INFINITY },
    { from: '2026-11-23T10:00:00+08:00', to: '2026-11-23T10:00:00+08:00' },
    { from: '2026-11-23T10:00:00+08:00', to: '2026-11-23T02:00:00Z' },
    { from: '2026-11-23T11:00:00+08:00', to: '2026-11-23T10:00:00+08:00' },
    { from: '2026-11-22T24:00:00+08:00', to: '2026-11-23T01:00:00+08:00' },
    { from: '2026-11-22T22:00:00+08:00', to: '2026-11-22T24:00:00+08:00' },
    { from: '2026-11-23', to: '2026-11-24' },
    { from: '2026-11-23T10:00:00+08:00', to: '2026-11-24T00:00:00Z' },
    { from: '2026-11-23T25:00:00+08:00', to: '2026-11-23' },
    { from: 'not-a-date', to: '2026-11-23' },
  ])('rejects an invalid or conflicting range: %j', (options) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expect(() => resolveUsageRange(options, 'payg', NOW)).toThrow();
  });

  it.each(['summary', 'logs'] as const)('%s rejects the PAYG-only days option', (kind) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expect(() => resolveUsageRange({ days: '1' }, kind, NOW)).toThrow();
  });

  it.each(['summary', 'payg', 'breakdown'] as const)(
    '%s rejects the logs-only fourteen-day preset',
    (kind) => {
      vi.stubEnv('TZ', 'Asia/Shanghai');
      expect(() => resolveUsageRange({ period: '14d' }, kind, NOW)).toThrow();
    },
  );

  it('defaults logs to an actual 336-hour range', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(
      resolveUsageRange({}, 'logs', NOW),
      '2026-11-09T10:30:00Z',
      '2026-11-23T10:30:00Z',
    );
  });

  it.each([
    ['3h', '2026-11-23T07:30:00Z'],
    ['6h', '2026-11-23T04:30:00Z'],
    ['7d', '2026-11-16T10:30:00Z'],
    ['14d', '2026-11-09T10:30:00Z'],
  ])('resolves the Logs %s preset', (period, from) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    expectPeriod(resolveUsageRange({ period }, 'logs', NOW), from, '2026-11-23T10:30:00Z');
  });

  it.each([
    ['2026-03-01T16:00:00Z', '2026-03-01T17:00:00Z', '2026-03-15T16:00:00Z'],
    ['2026-10-25T17:00:00Z', '2026-10-25T16:00:00Z', '2026-11-08T17:00:00Z'],
  ])(
    'uses local calendar days for the explicit windows across the clock change at %s',
    (defaultFrom, localFrom, to) => {
      vi.stubEnv('TZ', 'America/New_York');
      const clock = new Date(to);
      expectPeriod(
        resolveUsageRange({ days: 14 }, 'payg', clock),
        localFrom,
        to,
        'America/New_York',
      );
      expectPeriod(
        resolveUsageRange({ period: '14d' }, 'logs', clock),
        localFrom,
        to,
        'America/New_York',
      );
      expectPeriod(resolveUsageRange({}, 'logs', clock), defaultFrom, to, 'America/New_York');
    },
  );

  it.each([
    [
      '2026-03-15T12:00:00-04:00',
      '2026-03-02',
      '2026-03-15',
      '2026-03-02T05:00:00Z',
      '2026-03-16T04:00:00Z',
    ],
    [
      '2026-11-08T12:00:00-05:00',
      '2026-10-26',
      '2026-11-08',
      '2026-10-26T04:00:00Z',
      '2026-11-09T05:00:00Z',
    ],
  ])(
    'accepts fourteen local calendar days across a local clock change at %s',
    (now, from, to, start, end) => {
      vi.stubEnv('TZ', 'America/New_York');
      expectPeriod(
        resolveUsageRange({ from, to }, 'payg', new Date(now)),
        start,
        end,
        'America/New_York',
      );
    },
  );
});

describe('consumption pagination', () => {
  it('defaults to page one with twenty results', () => {
    expect(parseUsagePagination({})).toEqual({ page: 1, pageSize: 20 });
  });

  it.each([1, 10, 12, 20, 49, 50])('accepts page size %s', (pageSize) => {
    expect(parseUsagePagination({ page: '2', pageSize })).toEqual({ page: 2, pageSize });
    expect(parseUsagePagination({ page: '2', pageSize: String(pageSize) })).toEqual({
      page: 2,
      pageSize,
    });
  });

  it.each([0, -1, 51, 100, 1.5, 'NaN', 'not-a-number', Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects page size %s',
    (pageSize) => {
      expect(() => parseUsagePagination({ pageSize })).toThrow();
    },
  );

  it.each([0, -1, 1.5, 'not-a-number', Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects page %s',
    (page) => {
      expect(() => parseUsagePagination({ page })).toThrow();
    },
  );
});

describe('exact consumption model filters', () => {
  it('defaults to an unfiltered model list', () => {
    expect(normalizeUsageModels()).toEqual([]);
  });

  it('deduplicates exact IDs while preserving order and letter case', () => {
    expect(normalizeUsageModels(['qwen-plus', 'qwen-turbo', 'qwen-plus', 'Qwen-Plus'])).toEqual([
      'qwen-plus',
      'qwen-turbo',
      'Qwen-Plus',
    ]);
  });

  it('keeps an unknown model ID for the query', () => {
    expect(normalizeUsageModels('unknown-model')).toEqual(['unknown-model']);
  });

  it('does not expand a comma-separated string into repeated model filters', () => {
    expect(normalizeUsageModels('qwen-plus,qwen-turbo')).toEqual(['qwen-plus,qwen-turbo']);
  });
});

describe('consumption granularity boundaries', () => {
  it.each([
    ['2026-11-10T00:30:00Z', 'minute', 60],
    ['2026-11-10T01:00:00Z', 'minute', 60],
    ['2026-11-10T01:00:01Z', 'minute', 60],
    ['2026-11-10T05:59:59Z', 'minute', 60],
    ['2026-11-10T06:00:00Z', 'hour', 3600],
    ['2026-11-11T00:00:00Z', 'hour', 3600],
    ['2026-11-11T00:00:01Z', 'day', 86400],
    ['2026-11-16T16:00:00Z', 'day', 86400],
    ['2026-11-17T00:00:01Z', 'day', 86400],
  ])('defaults correctly through %s', (to, granularity, stepSeconds) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    const range = resolveUsageRange({ from: '2026-11-10T00:00:00Z', to }, 'breakdown', NOW);
    expect(resolveUsageGranularity(range)).toEqual({ granularity, stepSeconds });
  });

  it.each([
    ['2026-11-10T01:00:00Z', 'hour'],
    ['2026-11-10T05:59:59Z', 'day'],
    ['2026-11-10T06:00:00Z', 'day'],
    ['2026-11-11T00:00:00Z', 'day'],
    ['2026-11-11T00:00:01Z', 'minute'],
    ['2026-11-17T00:00:01Z', 'hour'],
    ['2026-11-10T06:00:00Z', 'not-a-granularity'],
  ])('rejects unavailable %s / %s combinations', (to, value) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    const range = resolveUsageRange({ from: '2026-11-10T00:00:00Z', to }, 'breakdown', NOW);
    expect(() => resolveUsageGranularity(range, value)).toThrow();
  });

  it.each([
    ['2026-11-10T01:00:01Z', 'hour', 3600],
    ['2026-11-10T06:00:00Z', 'minute', 60],
    ['2026-11-11T00:00:00Z', 'minute', 60],
    ['2026-11-11T00:00:01Z', 'hour', 3600],
    ['2026-11-16T16:00:00Z', 'hour', 3600],
  ])('allows explicit %s / %s combinations', (to, value, stepSeconds) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    const range = resolveUsageRange({ from: '2026-11-10T00:00:00Z', to }, 'breakdown', NOW);
    expect(resolveUsageGranularity(range, value)).toEqual({ granularity: value, stepSeconds });
  });
});
