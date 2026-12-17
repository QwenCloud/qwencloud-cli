import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEventListeners } from 'node:events';
import { CliError, networkError } from '../../src/utils/errors.js';
import { BenefitQuotaService } from '../../src/services/benefit-quota-service.js';
import type { BenefitMetadata } from '../../src/types/benefit.js';
import {
  EMPTY_METADATA,
  instance,
  makeBenefitApi,
  MODEL_COMMODITIES,
  OBSERVED_AT,
  page,
  template,
} from '../helpers/benefit-fixtures.js';

function setup(
  templates: Record<string, unknown>[] = [template()],
  instances: Record<string, unknown>[] = [instance()],
  metadata: BenefitMetadata = EMPTY_METADATA,
  paymentProgress?: Parameters<typeof makeBenefitApi>[1],
  catalog: () => unknown = () => ({ Data: [{ Items: [{ Model: 'qwen-plus' }] }] }),
) {
  const api = makeBenefitApi(({ action }) => {
    if (action === 'ListBailianFreetier') return { Success: true, Data: templates };
    if (action === 'DescribeFqInstance') return page(instances);
    if (action === 'ListModelSeries') return catalog();
    throw new Error(`Unexpected action: ${action}`);
  }, paymentProgress);
  const metadataLoader = vi.fn(async () => metadata);
  return {
    ...api,
    metadataLoader,
    service: new BenefitQuotaService(api.apiClient, metadataLoader),
  };
}

describe('benefit model quota service', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(OBSERVED_AT);
  });
  afterEach(() => vi.useRealTimers());

  it('restarts only the failed shard from page one before a model write', async () => {
    const codes = Array.from({ length: 41 }, (_, index) => 'model-template-' + index);
    const pages: number[] = [];
    let otherReads = 0;
    const readInstances = (params: Record<string, unknown>) => {
      const keys = params.TemplateCodes as string[];
      const current = params.PageNum as number;
      if (keys[0] === codes[40]) {
        otherReads++;
        return page([instance(codes[40], 'other')]);
      }
      pages.push(current);
      if (current === 2 && pages.length === 2) throw networkError('Read interrupted');
      if (current === 2) return page([instance(codes[1], 'same-model')], 2, 81);
      const code = pages.length === 1 ? codes[2] : codes[0];
      return page(
        Array.from({ length: 80 }, () => instance(code, 'same-model')),
        1,
        81,
      );
    };
    const api = makeBenefitApi(({ action, params }) => {
      if (action === 'ListBailianFreetier')
        return { Success: true, Data: codes.map((code) => template(code)) };
      if (action === 'DescribeFqInstance') return readInstances(params ?? {});
      throw new Error('Unexpected action: ' + action);
    });
    const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const result = await service.snapshot(undefined, true);
    expect(pages).toEqual([1, 2, 1, 2]);
    expect(otherReads).toBe(1);
    expect(result.error).toBeNull();
    expect(result.data.instanceCompleteness).toBe('complete');
    expect(result.data.instances).toHaveLength(82);
    expect(result.data.instances.some((row) => row.templateCode === codes[2])).toBe(false);
  });

  it('does not retry an authentication rejection while preparing a model write', async () => {
    const failure = new CliError({ code: 'AUTH_REQUIRED', message: 'Sign in again', exitCode: 2 });
    let reads = 0;
    const api = makeBenefitApi(({ action }) => {
      if (action === 'ListBailianFreetier') return { Success: true, Data: [template()] };
      reads++;
      throw failure;
    });
    const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const result = await service.snapshot(undefined, true);
    expect(result.error).toBe(failure);
    expect(result.data.instanceCompleteness).toBe('incomplete');
    expect(reads).toBe(1);
  });

  it('reads the nine model commodities together and preserves the observation time', async () => {
    const fixture = setup();
    const result = await fixture.service.snapshot();
    expect(fixture.requests[0]).toMatchObject({
      product: 'freetier',
      action: 'ListBailianFreetier',
      params: { CommodityList: MODEL_COMMODITIES },
    });
    expect(fixture.requests).toHaveLength(2);
    expect(result.error).toBeNull();
    expect(result.data.observedAt).toBe(OBSERVED_AT);
    expect(result.data.collectionCompleteness).toBe('complete');
    expect(result.data.templates).toHaveLength(1);
    expect(result.data.instances).toHaveLength(1);
  });

  it('propagates the supplied cancellation signal to every external dependency', async () => {
    const fixture = setup();
    const controller = new AbortController();
    const result = await fixture.service.list({ signal: controller.signal });
    expect(result.error).toBeNull();
    expect(fixture.requests).toHaveLength(3);
    expect(fixture.requests.every((request) => request.signal instanceof AbortSignal)).toBe(true);
    expect(fixture.metadataLoader).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it.each<[number, number[]]>([
    [40, [40]],
    [41, [40, 1]],
    [80, [40, 40]],
  ])('splits %s templates into the required forty-template requests', async (count, sizes) => {
    const templates = Array.from({ length: count }, (_, index) =>
      template(`quota-${index}`, `m-${index}`),
    );
    const api = makeBenefitApi(({ action, params }) => {
      if (action === 'ListBailianFreetier') return { Success: true, Data: templates };
      expect(action).toBe('DescribeFqInstance');
      expect(params?.PageSize).toBe(80);
      expect(params?.PageNum).toBe(1);
      expect(params).not.toHaveProperty('PageNumber');
      return page([]);
    });
    const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const result = await service.snapshot();
    expect(result.error).toBeNull();
    expect(
      api.requests
        .filter((request) => request.action === 'DescribeFqInstance')
        .map((request) => (request.params?.TemplateCodes as string[]).length),
    ).toEqual(sizes);
  });

  it('uses PageNum to collect all instance pages inside a template shard', async () => {
    const templates = Array.from({ length: 41 }, (_, index) =>
      template(`quota-${index}`, `m-${index}`),
    );
    const firstPage = Array.from({ length: 80 }, (_, index) =>
      instance('quota-0', 'm-0', { Lifecycle: index }),
    );
    const api = makeBenefitApi(({ action, params }) => {
      if (action === 'ListBailianFreetier') return { Success: true, Data: templates };
      const codes = params?.TemplateCodes as string[];
      if (codes[0] === 'quota-40') return page([instance('quota-40', 'm-40')]);
      return params?.PageNum === 1
        ? page(firstPage, 1, 81)
        : page([instance('quota-0', 'm-0', { Lifecycle: 80 })], 2, 81);
    });
    const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const result = await service.list();
    expect(result.error).toBeNull();
    expect(result.data.summary.instanceCount).toBe(82);
    expect(
      result.data.items.find((item) => item.templateCode === 'quota-0')?.instances,
    ).toHaveLength(81);
    expect(api.requests.filter((request) => request.action === 'DescribeFqInstance')).toHaveLength(
      3,
    );
    expect(
      api.requests.every((request) => !request.params || !('PageNumber' in request.params)),
    ).toBe(true);
  });

  it('allows at most three template shards in flight before starting the fourth shard', async () => {
    const templates = Array.from({ length: 121 }, (_, index) =>
      template(`quota-${index}`, `m-${index}`),
    );
    const finish: ((value: unknown) => void)[] = [];
    const api = makeBenefitApi(({ action }) => {
      if (action === 'ListBailianFreetier') return { Success: true, Data: templates };
      return new Promise<unknown>((resolve) => finish.push(resolve));
    });
    const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const pending = service.snapshot();
    await vi.waitFor(() => expect(finish).toHaveLength(3));
    expect(api.requests.filter((request) => request.action === 'DescribeFqInstance')).toHaveLength(
      3,
    );
    finish[0]?.(page([]));
    finish[1]?.(page([]));
    finish[2]?.(page([]));
    await vi.waitFor(() => expect(finish).toHaveLength(4));
    finish[3]?.(page([]));
    const result = await pending;
    expect(result.error).toBeNull();
    expect(result.data.collectionCompleteness).toBe('complete');
    expect(api.requests.filter((request) => request.action === 'DescribeFqInstance')).toHaveLength(
      4,
    );
  });

  it.each(['ListBailianFreetier', 'DescribeFqInstance'])(
    'terminates an actual external cancellation while awaiting %s without retrying',
    async (blockedAction) => {
      const controller = new AbortController();
      let requestSignal: AbortSignal | undefined;
      const api = makeBenefitApi(({ action, signal }) => {
        if (action === blockedAction) {
          requestSignal = signal;
          return new Promise<unknown>(() => {});
        }
        return { Success: true, Data: [template()] };
      });
      const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
      const pending = service.list({ signal: controller.signal });
      await vi.waitFor(() => expect(requestSignal).toBeInstanceOf(AbortSignal));
      controller.abort();
      const result = await pending;
      expect(result.error).toMatchObject({ exitCode: 130 });
      expect(result.data.collectionCompleteness).toBe('incomplete');
      expect(requestSignal?.aborted).toBe(true);
      expect(api.requests.filter((request) => request.action === blockedAction)).toHaveLength(1);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    },
  );

  it.each([
    ['eligible', 'expire', 'expired', 'expire'],
    ['expired', 'expire', 'expired', 'valid'],
    ['exhausted', 'exhaust', 'exhausted', 'valid'],
  ] as const)(
    '%s keeps both same-name grants and their combined quota in the matching template',
    async (status, otherRawStatus, otherStatus, nonMatchingRawStatus) => {
      const fixture = setup(
        [template(), template('quota-max', 'qwen-max')],
        [
          instance(),
          instance(undefined, undefined, { Status: otherRawStatus }),
          instance('quota-max', 'qwen-max', { Status: nonMatchingRawStatus }),
        ],
      );
      const result = await fixture.service.list({ status });
      expect(result.error).toBeNull();
      expect(result.data.items.map((item) => item.templateCode)).toEqual(['quota-plus-intl']);
      expect(result.data.items[0]?.instances.map((grant) => grant.status)).toEqual([
        'eligible',
        otherStatus,
      ]);
      expect(result.data.items[0]?.quota).toEqual({
        remaining: '40',
        total: '200',
        used: '160',
        unit: 'tokens',
      });
      expect(result.data.summary).toMatchObject({
        templateCount: 1,
        instanceCount: 2,
        eligible: 1,
        [otherStatus]: 1,
      });
    },
  );

  it('does not reclassify a valid instance with a real zero remaining value', async () => {
    const fixture = setup(undefined, [
      instance(undefined, undefined, {
        CurrCapacity: { BaseValue: 0, BaseUnit: 'Token', ShowValue: '0', ShowUnit: 'Token' },
      }),
    ]);
    const result = await fixture.service.list({ status: 'eligible' });
    expect(result.error).toBeNull();
    expect(result.data.items[0]?.quota).toEqual({
      remaining: '0',
      total: '100',
      used: '100',
      unit: 'tokens',
    });
    expect(result.data.items[0]?.warningFlags.lowBalance).toBe(false);
    expect(result.data.items[0]?.instances[0]).toMatchObject({
      status: 'eligible',
      rawStatus: 'valid',
    });
    expect(result.data.summary.eligible).toBe(1);
    expect(result.data.summary).not.toHaveProperty('active');
  });

  it('keeps missing capacity unknown and a fractional base value exact', async () => {
    const fixture = setup(undefined, [
      instance(undefined, undefined, { CurrCapacity: null }),
      instance(undefined, undefined, {
        InstanceName: 'fractional',
        InitCapacity: { BaseValue: 50, ShowValue: '50', ShowUnit: 'second' },
        CurrCapacity: { BaseValue: 44.466667, ShowValue: '44.466667', ShowUnit: 'second' },
      }),
    ]);
    const result = await fixture.service.list();
    expect(result.error).toBeNull();
    expect(result.data.items[0]?.quota.remaining).toBeNull();
    expect(result.data.items[0]?.fieldCompleteness).toBe('incomplete');
    expect(result.data.items[0]?.instances[0]?.quota.remaining).toBeNull();
    expect(result.data.items[0]?.instances[1]?.quota).toEqual({
      remaining: '44.466667',
      total: '50',
      used: '5.533333',
      unit: 'seconds',
    });
  });

  it('uses base tokens once despite a thousand-token display scale', async () => {
    const fixture = setup(undefined, [
      instance(undefined, undefined, {
        InitCapacity: { BaseValue: 1000000, ShowValue: '1000.000000', ShowUnit: 'Thousand Tokens' },
        CurrCapacity: { BaseValue: 900000, ShowValue: '900.000000', ShowUnit: 'Thousand Tokens' },
      }),
    ]);
    const result = await fixture.service.list();
    expect(result.data.items[0]?.quota).toEqual({
      remaining: '900000',
      total: '1000000',
      used: '100000',
      unit: 'tokens',
    });
    expect(result.data.items[0]?.instances[0]?.initCapacity.showValue).toBe('1000');
    expect(result.data.items[0]?.instances[0]?.initCapacity.showUnit).toBe('Thousand Tokens');
  });

  it('subtracts compatible mixed word display units in their common base unit', async () => {
    const fixture = setup(undefined, [
      instance(undefined, undefined, {
        InitCapacity: { BaseValue: 10000, ShowValue: '1.000000', ShowUnit: 'TenThousand Word' },
        CurrCapacity: { BaseValue: 9826, ShowValue: '9826.000000', ShowUnit: 'word' },
      }),
    ]);
    const result = await fixture.service.list();
    expect(result.error).toBeNull();
    expect(result.data.items[0]?.quota).toEqual({
      remaining: '9826',
      total: '10000',
      used: '174',
      unit: 'words',
    });
  });

  it('does not aggregate capacities that belong to conflicting physical units', async () => {
    const fixture = setup(undefined, [
      instance(),
      instance(undefined, undefined, {
        InstanceName: 'seconds',
        InitCapacity: {
          BaseValue: '100',
          BaseUnit: 'second',
          ShowValue: '100',
          ShowUnit: 'second',
        },
        CurrCapacity: { BaseValue: '20', BaseUnit: 'second', ShowValue: '20', ShowUnit: 'second' },
      }),
    ]);
    const result = await fixture.service.list();
    expect(result.error).toBeNull();
    expect(result.data.items[0]?.quota).toEqual({
      remaining: null,
      total: null,
      used: null,
      unit: null,
    });
    expect(result.data.items[0]?.instances).toHaveLength(2);
  });

  it.each<[string, string]>([
    ['speech', 'calls'],
    ['visual', 'images'],
    ['unknown', 'Piece'],
  ])(
    'uses template classification %s as evidence for the Piece display unit',
    async (classification, expectedUnit) => {
      const fixture = setup(
        undefined,
        [
          instance(undefined, undefined, {
            InitCapacity: {
              BaseValue: '100',
              BaseUnit: 'Piece',
              ShowValue: '100',
              ShowUnit: 'Piece',
            },
            CurrCapacity: {
              BaseValue: '20',
              BaseUnit: 'Piece',
              ShowValue: '20',
              ShowUnit: 'Piece',
            },
          }),
        ],
        {
          mapping: {},
          sort: [],
          categories: [{ models: ['quota-plus-intl'], type: classification }],
        },
      );
      const result = await fixture.service.list();
      expect(result.error).toBeNull();
      expect(result.data.items[0]?.quota).toEqual({
        remaining: '20',
        total: '100',
        used: '80',
        unit: expectedUnit,
      });
    },
  );

  it.each<[string, string | null, string[] | undefined]>([
    ['20', '19', ['20', '19']],
    ['10', '90', undefined],
    ['20', '0', undefined],
    ['20.00001', '1', undefined],
    ['10', null, undefined],
  ])(
    'requires every grant in a low-balance template to qualify at remaining %s and %s',
    async (firstRemaining, secondRemaining, expectedRemaining) => {
      const fixture = setup(undefined, [
        instance(undefined, undefined, {
          CurrCapacity: {
            BaseValue: firstRemaining,
            BaseUnit: 'Token',
            ShowValue: firstRemaining,
            ShowUnit: 'Token',
          },
        }),
        instance(undefined, undefined, {
          InstanceName: 'second',
          CurrCapacity:
            secondRemaining === null
              ? null
              : {
                  BaseValue: secondRemaining,
                  BaseUnit: 'Token',
                  ShowValue: secondRemaining,
                  ShowUnit: 'Token',
                },
        }),
      ]);
      const result = await fixture.service.list({ status: 'low-balance' });
      expect(result.error).toBeNull();
      expect(result.data.items[0]?.instances.map((grant) => grant.currCapacity.baseValue)).toEqual(
        expectedRemaining,
      );
      expect(result.data.summary.lowBalance).toBe(expectedRemaining ? 1 : 0);
      const unfiltered = await fixture.service.list();
      expect(unfiltered.data.items[0]?.warningFlags.lowBalance).toBe(Boolean(expectedRemaining));
      expect(unfiltered.data.summary.lowBalance).toBe(expectedRemaining ? 1 : 0);
    },
  );

  it.each([
    ['2026-11-16T04:00:00.000Z', true],
    ['2026-11-16T04:00:00.001Z', false],
    ['2026-11-09T04:00:00.000Z', true],
    ['2026-11-08T04:00:00.000Z', false],
  ])('applies the seven-day filter at %s', async (endTime, expected) => {
    const fixture = setup(undefined, [instance(undefined, undefined, { EndTime: endTime })]);
    const result = await fixture.service.list({ status: 'expiring-soon' });
    expect(result.data.items).toHaveLength(expected ? 1 : 0);
  });

  it('uses the latest valid expiry within each template and retains every grant in a match', async () => {
    const fixture = setup(
      [template(), template('quota-max', 'qwen-max')],
      [
        instance(undefined, undefined, { EndTime: '2026-11-10T04:00:00.000Z' }),
        instance(undefined, undefined, {
          InstanceName: 'expired-grant',
          Status: 'expire',
          EndTime: '2027-01-01T04:00:00.000Z',
        }),
        instance(undefined, undefined, { InstanceName: 'invalid-date-grant', EndTime: 'invalid' }),
        instance('quota-max', 'qwen-max', { EndTime: '2026-11-10T04:00:00.000Z' }),
        instance('quota-max', 'qwen-max', { EndTime: '2026-11-20T04:00:00.000Z' }),
      ],
    );
    const result = await fixture.service.list({ status: 'expiring-soon' });
    expect(result.data.items.map((item) => item.templateCode)).toEqual(['quota-plus-intl']);
    expect(result.data.items[0]?.instances.map((grant) => grant.instanceName)).toEqual([
      'trial-plus',
      'expired-grant',
      'invalid-date-grant',
    ]);
    expect(result.data.summary.expiringSoon).toBe(1);

    const unfiltered = await fixture.service.list();
    expect(unfiltered.data.summary).toMatchObject({
      templateCount: 2,
      instanceCount: 5,
      eligible: 2,
      expired: 1,
      exhausted: 0,
      expiringSoon: 1,
      lowBalance: 2,
    });
  });

  it('retains an ambiguous model association as unresolved instead of claiming absence', async () => {
    const fixture = setup(
      [template('shared-quota', '', { TemplateName: null })],
      [instance('shared-quota', '', { Template: { Code: 'shared-quota' } })],
      { mapping: { 'qwen-a': 'shared-quota', 'qwen-b': 'shared-quota' }, sort: [], categories: [] },
    );
    const result = await fixture.service.list({ model: 'qwen-a' });
    expect(result.data.items).toEqual([]);
    expect(result.data.unresolvedItems).toHaveLength(1);
    expect(result.data.unresolvedItems[0]?.modelCode).toBeNull();
    expect(result.data.guidance).toBeNull();
    expect(result.data.diagnostics.length).toBeGreaterThan(0);
  });

  it('keeps raw unknown status and never infers it from balance or expiry', async () => {
    const fixture = setup(undefined, [
      instance(undefined, undefined, {
        Status: 'pending',
        EndTime: '2026-10-01',
        CurrCapacity: { BaseValue: 0, ShowValue: 0, ShowUnit: 'Token' },
      }),
    ]);
    const result = await fixture.service.list();
    expect(result.data.items[0]?.instances[0]).toMatchObject({
      status: null,
      rawStatus: 'pending',
    });
    expect(result.data.summary).toMatchObject({ eligible: 0, expired: 0, exhausted: 0 });
  });

  it('uses empty templates for pending issuance without guessing payment information', async () => {
    const fixture = setup([], []);
    const empty = await fixture.service.list();
    expect(empty.error).toBeNull();
    expect(empty.data.guidance).toBeNull();
    expect(empty.data.isAwaitingQuota).toBe(true);
    expect(empty.data.paymentInfoComplete).toBe(true);
    const filtered = await fixture.service.list({ status: 'eligible' });
    expect(filtered.data.guidance).toBeNull();
  });

  it('keeps instances and diagnostics when optional metadata is unavailable', async () => {
    const api = makeBenefitApi(({ action }) =>
      action === 'ListBailianFreetier' ? { Success: true, Data: [template()] } : page([instance()]),
    );
    const service = new BenefitQuotaService(api.apiClient, async () => {
      throw new Error('metadata unavailable');
    });
    const result = await service.list();
    expect(result.data.items[0]?.instances).toHaveLength(1);
    expect(result.data.collectionCompleteness).toBe('complete');
    expect(result.data.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'METADATA_UNAVAILABLE' }),
    );
  });

  it('preserves first-page instances and the original later-page failure', async () => {
    const failure = Object.assign(new Error('request timed out'), { code: 'NETWORK_ERROR' });
    const firstPage = Array.from({ length: 80 }, (_, index) =>
      instance(undefined, undefined, { Lifecycle: index }),
    );
    const api = makeBenefitApi(({ action, params }) => {
      if (action === 'ListBailianFreetier') return { Success: true, Data: [template()] };
      if (params?.PageNum === 2) throw failure;
      return page(firstPage, 1, 81);
    });
    const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const result = await service.list();
    expect(result.error).toBe(failure);
    expect(result.data.summary.instanceCount).toBe(80);
    expect(result.data.collectionCompleteness).toBe('incomplete');
    expect(result.data.guidance).toBeNull();
    expect(api.requests).toHaveLength(3);
  });

  it.each([{}, page([])])(
    'preserves the instance rejection and records from a successful shard with payload %j',
    async (fields) => {
      const templates = Array.from({ length: 41 }, (_, index) =>
        template(`quota-${index}`, `m-${index}`),
      );
      const api = makeBenefitApi(({ action, params }) => {
        if (action === 'ListBailianFreetier') return { Success: true, Data: templates };
        expect(action).toBe('DescribeFqInstance');
        return (params?.TemplateCodes as string[]).includes('quota-40')
          ? { Code: 'INSTANCE_DENIED', Message: 'Instance query denied', ...fields }
          : page([instance('quota-0', 'm-0')]);
      });
      const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
      const result = await service.list();

      expect(result.error).toMatchObject({
        code: 'INSTANCE_DENIED',
        message: 'Instance query denied',
        exitCode: 1,
      });
      expect(result.data.collectionCompleteness).toBe('incomplete');
      expect(result.data.items.map((item) => item.templateCode)).toEqual(['quota-0']);
      expect(result.data.guidance).toBeNull();
    },
  );

  it.each(['thrown', 'success', 'lowercase'])(
    'preserves a %s pending-account rejection without creating empty-state guidance',
    async (shape) => {
      const failure = Object.assign(new Error('free tier pending'), {
        code: 'USER_FREETIER_PENDING',
      });
      const api = makeBenefitApi(() => {
        if (shape === 'thrown') throw failure;
        return shape === 'success'
          ? { Success: true, Code: failure.code, Message: failure.message, Data: [] }
          : { success: true, code: failure.code, message: failure.message, data: [] };
      });
      const metadataLoader = vi.fn(async () => EMPTY_METADATA);
      const service = new BenefitQuotaService(api.apiClient, metadataLoader);
      const result = await service.list();
      if (shape === 'thrown') expect(result.error).toBe(failure);
      else
        expect(result.error).toMatchObject({
          code: failure.code,
          message: failure.message,
          exitCode: 1,
        });
      expect(result.data.collectionCompleteness).toBe('incomplete');
      expect(result.data.guidance).toMatchObject({
        reason: 'risk_blocked',
        verificationState: 'unknown',
        url: 'https://home.qwencloud.com/billing/overview',
        recheckCommand: 'qwencloud benefit free-tier',
        autoDialogSupported: false,
      });
      expect(result.data.isAwaitingQuota).toBeNull();
      expect(result.data.paymentInfoComplete).toBeNull();
      expect(result.data.items).toEqual([]);
      expect(result.data.diagnostics).toContainEqual({
        code: failure.code,
        message: failure.message,
      });
      expect(api.requests).toHaveLength(1);
      expect(metadataLoader).not.toHaveBeenCalled();
    },
  );

  it.each<[string[]]>([[[]], [['']]])(
    'rejects invalid commodity configuration without any API request',
    async (codes) => {
      const api = makeBenefitApi(() => {
        throw new Error('must not request');
      });
      await expect(async () => {
        const service = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA, codes);
        const result = await service.snapshot();
        if (result.error) throw result.error;
      }).rejects.toBeDefined();
      expect(api.requests).toEqual([]);
    },
  );

  it('matches model codes exactly and keeps a status-filter empty state ordinary', async () => {
    const fixture = setup();
    await expect(fixture.service.list({ model: 'Qwen-plus' })).rejects.toMatchObject({
      code: 'MODEL_NOT_FOUND',
    });
    expect(fixture.requests).toContainEqual(
      expect.objectContaining({
        action: 'ListModelSeries',
        params: expect.objectContaining({ Query: 'Qwen-plus', MatchOnly: true }),
      }),
    );
    const noStatus = await fixture.service.list({ status: 'exhausted' });
    expect(noStatus.error).toBeNull();
    expect(noStatus.data.items).toEqual([]);
    expect(noStatus.data.guidance).toBeNull();
  });

  it('checks payment information for a catalog model on an account awaiting quota', async () => {
    const fixture = setup([], [], undefined, () => ({
      Success: true,
      ProgressDto: { Progress: 'NEED_ADD_PAYMENT' },
    }));
    const result = await fixture.service.list({ model: 'qwen-plus' });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({
      items: [],
      isAwaitingQuota: true,
      paymentInfoComplete: false,
      guidance: { reason: 'payment_info_incomplete' },
    });
    expect(fixture.requests.map((request) => request.action)).toEqual([
      'ListBailianFreetier',
      'ListModelSeries',
      'FindAccountCompleteProgress',
    ]);
  });

  it.each([
    { Data: [{ Items: null }] },
    { Success: false, Code: 'CATALOG_UNAVAILABLE', Data: [] },
    { Code: 'CATALOG_UNAVAILABLE', Data: [] },
    { Success: null, Data: [] },
  ])('keeps the quota empty state when the catalog response is unconfirmed: %j', async (raw) => {
    const fixture = setup([], [], undefined, undefined, () => raw);
    const result = await fixture.service.list({ model: 'qwen-plus' });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({
      items: [],
      isAwaitingQuota: true,
      paymentInfoComplete: true,
    });
    expect(result.data.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'MODEL_CATALOG_UNVERIFIED' }),
    );
  });

  it.each([
    'BASIC_INFO_UNCOMPLETED',
    'TAX_NUMBER_REQUIRED_UNCOMPLETED',
    'PAYMENT_UNCOMPLETED',
    'NEED_ADD_PAYMENT',
    'NEED_MONEY_OR_CARD',
    'NO_ALIYUN_QUOTA_PAYMENT_METHOD',
    'NO_AVAILABLE_PAYMENT_METHOD',
    'CASH_BOOK_INSUFFICIENT',
  ])(
    'payment progress %s gives payment guidance with quotas and empty filters alike',
    async (Progress) => {
      const fixture = setup(undefined, undefined, undefined, () => ({
        Success: true,
        ProgressDto: { Progress },
      }));
      const full = await fixture.service.list();
      const filtered = await fixture.service.list({ status: 'expired' });
      expect(full.data.items).toHaveLength(1);
      expect(filtered.data.items).toEqual([]);
      for (const result of [full, filtered]) {
        expect(result.error).toBeNull();
        expect(result.data.paymentInfoComplete).toBe(false);
        expect(result.data.isAwaitingQuota).toBe(false);
        expect(result.data.guidance).toMatchObject({
          reason: 'payment_info_incomplete',
          verificationState: 'incomplete',
          url: 'https://home.qwencloud.com/billing/overview',
        });
      }
      const accountRequests = fixture.requests.filter(
        (r) => r.action === 'FindAccountCompleteProgress',
      );
      expect(accountRequests).toHaveLength(2);
      expect(accountRequests[0]).toMatchObject({
        product: 'occa-maas-account',
        gatewayPath: '/data/custom.json',
        params: { LongLang: 'en_US', CommodityCode: '', RequestId: expect.any(String) },
        signal: expect.any(AbortSignal),
      });
      expect(accountRequests[0]?.params?.RequestId).not.toBe(accountRequests[1]?.params?.RequestId);
    },
  );

  it.each([undefined, null, '', 'ALL_COMPLETED', 'FUTURE_PROGRESS'])(
    'accepts successful missing or unrecognized progress %s like the console',
    async (Progress) => {
      const fixture = setup(
        undefined,
        [],
        { ...EMPTY_METADATA, mapping: { 'qwen-plus': 'quota-plus-intl' } },
        () => ({ Success: true, ProgressDto: { Progress } }),
      );
      const result = await fixture.service.list();
      expect(result.error).toBeNull();
      expect(result.data.items).toEqual([]);
      expect(result.data.isAwaitingQuota).toBe(false);
      expect(result.data.paymentInfoComplete).toBe(true);
      expect(result.data.guidance).toBeNull();
    },
  );

  it.each([{ Success: true }, { Success: true, ProgressDto: null }])(
    'accepts missing successful progress details %j',
    async (raw) => {
      const fixture = setup([], [], undefined, () => raw);
      const result = await fixture.service.list();
      expect(result.data.isAwaitingQuota).toBe(true);
      expect(result.data.paymentInfoComplete).toBe(true);
      expect(result.data.guidance).toBeNull();
    },
  );

  it.each([
    null,
    [],
    {},
    { Success: true, ProgressDto: [] },
    { Success: true, ProgressDto: 'invalid' },
    { Success: true, ProgressDto: { Progress: false } },
    { Success: false, Code: 'PAYMENT_DENIED', Message: 'payment unavailable' },
  ])(
    'failed or invalid progress %j stays unknown with quotas and original diagnostics',
    async (raw) => {
      const fixture = setup(undefined, undefined, undefined, () => raw);
      const result = await fixture.service.list();
      expect(result.error).toBeNull();
      expect(result.data.items).toHaveLength(1);
      expect(result.data.collectionCompleteness).toBe('complete');
      expect(result.data.paymentInfoComplete).toBeNull();
      expect(result.data.guidance).toBeNull();
      expect(result.data.diagnostics).toContainEqual(
        expect.objectContaining({
          code: raw && !Array.isArray(raw) && 'Code' in raw ? raw.Code : 'BENEFIT_INVALID_RESPONSE',
        }),
      );
    },
  );

  it('keeps payment transport errors diagnostic without inferring incomplete payment', async () => {
    const failure = Object.assign(new Error('account timed out'), { code: 'NETWORK_ERROR' });
    const fixture = setup(undefined, undefined, undefined, () => {
      throw failure;
    });
    const result = await fixture.service.list();
    expect(result.error).toBeNull();
    expect(result.data.summary.instanceCount).toBe(1);
    expect(result.data.paymentInfoComplete).toBeNull();
    expect(result.data.guidance).toBeNull();
    expect(result.data.diagnostics).toContainEqual({
      code: failure.code,
      message: `Payment information could not be checked: ${failure.message}`,
    });
  });

  it('preserves cancellation during payment check, quotas and signal, ignoring late responses', async () => {
    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let finish!: (value: unknown) => void;
    let requestSignal: AbortSignal | undefined;
    const fixture = setup(undefined, undefined, undefined, (request) => {
      requestSignal = request.signal;
      markStarted();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const pending = fixture.service.list({ signal: controller.signal });
    await started;
    controller.abort();
    const result = await pending;
    expect(result.error).toMatchObject({ exitCode: 130 });
    expect(requestSignal?.aborted).toBe(true);
    expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
    expect(result.data.items).toHaveLength(1);
    expect(result.data.paymentInfoComplete).toBeNull();
    expect(result.data.isAwaitingQuota).toBeNull();
    finish({ Success: true, ProgressDto: { Progress: 'NEED_ADD_PAYMENT' } });
    await Promise.resolve();
    expect(result.data.guidance).toBeNull();
  });
});
