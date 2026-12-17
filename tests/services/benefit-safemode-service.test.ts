import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEventListeners } from 'node:events';
import { BenefitQuotaService } from '../../src/services/benefit-quota-service.js';
import { BenefitSafemodeService } from '../../src/services/benefit-safemode-service.js';
import { CliError, networkError } from '../../src/utils/errors.js';
import type { BenefitMetadata, SwitchInput } from '../../src/types/benefit.js';
import {
  EMPTY_METADATA,
  instance,
  makeBenefitApi,
  MODEL_COMMODITIES,
  OBSERVED_AT,
  page,
  template,
  type FlatRequest,
} from '../helpers/benefit-fixtures.js';

interface Settings {
  beforeTemplates?: Record<string, unknown>[];
  afterTemplates?: Record<string, unknown>[];
  beforeInstances?: Record<string, unknown>[];
  afterInstances?: Record<string, unknown>[];
  writeResponse?: unknown;
  writeError?: unknown;
  refreshError?: unknown;
  instanceError?: unknown;
  instanceResponse?: Record<string, unknown> | ((page: number) => Record<string, unknown>);
  metadata?: BenefitMetadata;
}

function setup(settings: Settings = {}) {
  let written = false;
  const api = makeBenefitApi(({ action, params }) => {
    if (action === 'ListBailianFreetier') {
      if (written && settings.refreshError) throw settings.refreshError;
      return {
        Success: true,
        Data: written
          ? (settings.afterTemplates ?? [template(undefined, undefined, { Safemode: 'on' })])
          : (settings.beforeTemplates ?? [template()]),
      };
    }
    if (action === 'DescribeFqInstance') {
      if (settings.instanceError) throw settings.instanceError;
      if (!written && settings.instanceResponse) {
        const pageNumber = params?.PageNum;
        if (typeof settings.instanceResponse === 'function') {
          return settings.instanceResponse(Number(pageNumber));
        }
        return pageNumber === 1
          ? settings.instanceResponse
          : { ...settings.instanceResponse, Data: [], CurrentPage: pageNumber };
      }
      return page(
        written
          ? (settings.afterInstances ?? [instance()])
          : (settings.beforeInstances ?? [instance()]),
      );
    }
    if (action === 'ListModelSeries') return { Data: [{ Items: [{ Model: 'qwen-plus' }] }] };
    if (action === 'SwitchSafemode' || action === 'BatchSwitchSafemode') {
      written = true;
      if (settings.writeError) throw settings.writeError;
      if ('writeResponse' in settings) return settings.writeResponse;
      return action === 'SwitchSafemode' ? { Success: true, Data: true } : {};
    }
    throw new Error(`Unexpected action: ${action}`);
  });
  const quota = new BenefitQuotaService(
    api.apiClient,
    async () =>
      settings.metadata ?? {
        mapping: {
          'qwen-plus': 'quota-plus-intl',
          'qwen-max': 'quota-max',
          'qwen-turbo': 'quota-turbo',
        },
        sort: [],
        categories: [],
      },
  );
  const service = new BenefitSafemodeService(api.apiClient, quota);
  return { ...api, quota, service };
}

function writes(requests: FlatRequest[]) {
  return requests.filter(
    (request) => request.action === 'SwitchSafemode' || request.action === 'BatchSwitchSafemode',
  );
}

describe('benefit free quota only service', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(OBSERVED_AT);
  });
  afterEach(() => vi.useRealTimers());

  it('excludes templates with no instances while keeping unknown and unsupported states distinct', async () => {
    const fixture = setup({
      beforeTemplates: [
        template(),
        template('unknown', 'qwen-unknown', { Safemode: 'pending', SupportSafe: null }),
        template('unsupported', 'qwen-unsupported', { Safemode: 'off', SupportSafe: false }),
      ],
      beforeInstances: [
        instance('unknown', 'qwen-unknown', { Status: 'expire' }),
        instance('unsupported', 'qwen-unsupported', { Status: 'runout' }),
      ],
    });
    const result = await fixture.service.status();
    expect(result.error).toBeNull();
    expect(result.data.items).toHaveLength(2);
    expect(result.data.items.find((item) => item.templateCode === 'unknown')).toMatchObject({
      status: null,
      rawStatus: 'pending',
      supportSafe: null,
    });
    expect(result.data.items.find((item) => item.templateCode === 'unsupported')).toMatchObject({
      status: 'off',
      supportSafe: false,
    });
    expect(result.data.summary).toEqual({
      models: 2,
      modelCount: 2,
      settingCount: 2,
      on: 0,
      off: 1,
      unknown: 1,
    });
    expect(result.data.collectionCompleteness).toBe('complete');
    const withoutQuota = await fixture.service.status({ model: 'qwen-plus' });
    expect(withoutQuota.data.items).toEqual([]);
    expect(withoutQuota.data.collectionCompleteness).toBe('complete');
    expect(withoutQuota.error).toBeNull();
    expect(writes(fixture.requests)).toEqual([]);
  });

  it('takes a fresh account snapshot on every status query', async () => {
    let reads = 0;
    const api = makeBenefitApi(({ action }) => {
      if (action === 'ListBailianFreetier') {
        reads += 1;
        return {
          Success: true,
          Data: [template(undefined, undefined, { Safemode: reads === 1 ? 'off' : 'on' })],
        };
      }
      return page([instance()]);
    });
    const quota = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const service = new BenefitSafemodeService(api.apiClient, quota);
    expect((await service.status({ model: 'qwen-plus' })).data.items[0]?.status).toBe('off');
    expect((await service.status({ model: 'qwen-plus' })).data.items[0]?.status).toBe('on');
    expect(reads).toBe(2);
  });

  it('confirms catalog absence before reporting an unknown model on an empty account', async () => {
    const fixture = setup({ beforeTemplates: [] });
    const known = await fixture.service.status({ model: 'qwen-plus' });
    expect(known.error).toBeNull();
    expect(known.data).toMatchObject({ items: [], collectionCompleteness: 'complete' });
    const absent = await fixture.service.status({ model: 'missing' });
    expect(absent.error).toMatchObject({ code: 'MODEL_NOT_FOUND' });
    expect(fixture.requests.map((request) => request.action)).toEqual([
      'ListBailianFreetier',
      'ListModelSeries',
      'ListBailianFreetier',
      'ListModelSeries',
    ]);
  });

  it('uses an instance name ahead of a stale mapping in status and set', async () => {
    const fixture = setup({
      beforeTemplates: [template('old'), template('current')],
      beforeInstances: [instance('old', 'other-model'), instance('current', 'qwen-plus')],
      metadata: { ...EMPTY_METADATA, mapping: { 'qwen-plus': 'old' } },
    });
    const status = await fixture.service.status({ model: 'qwen-plus' });
    expect(status.error).toBeNull();
    expect(status.data.items.map((item) => item.templateCode)).toEqual(['current']);

    const plan = await fixture.service.prepare({ state: 'on', model: 'qwen-plus' });
    await fixture.service.set(plan);
    expect(writes(fixture.requests)).toMatchObject([
      { action: 'SwitchSafemode', params: { templateCode: 'current', safemode: 'on' } },
    ]);
  });

  it('returns every matching template once in the same order as all-model status', async () => {
    const fixture = setup({
      beforeTemplates: [
        template('first', 'qwen-plus', { Safemode: 'on' }),
        template('near', 'qwen-plus-extra'),
        template('second', 'qwen-plus'),
        template('unnamed', '', { TemplateName: null }),
      ],
      beforeInstances: [
        instance('second', 'qwen-plus', { InstanceName: 'grant-second' }),
        instance('near', 'qwen-plus-extra', { InstanceName: 'grant-near' }),
        instance('first', 'qwen-plus', { InstanceName: 'grant-first' }),
        instance('first', 'qwen-plus', { InstanceName: 'grant-first-extra' }),
        instance('unnamed', '', { InstanceName: 'grant-unnamed' }),
      ],
      metadata: { ...EMPTY_METADATA, mapping: { 'qwen-plus': 'second' } },
    });
    const all = await fixture.service.status();
    const selected = await fixture.service.status({ model: 'qwen-plus' });

    expect(selected.error).toBeNull();
    expect(selected.data.items).toEqual(
      all.data.items.filter((item) => item.modelCode === 'qwen-plus'),
    );
    expect(selected.data.items).toHaveLength(2);
    expect(selected.data.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ templateCode: 'first', status: 'on' }),
        expect.objectContaining({ templateCode: 'second', status: 'off' }),
      ]),
    );
    expect(all.data.items).toContainEqual(
      expect.objectContaining({ templateCode: 'unnamed', modelCode: null }),
    );
    expect.soft(all.data.summary).toEqual({
      models: 4,
      modelCount: 2,
      settingCount: 4,
      on: 1,
      off: 3,
      unknown: 0,
    });
    expect(selected.data.summary).toEqual({
      models: 2,
      modelCount: 1,
      settingCount: 2,
      on: 1,
      off: 1,
      unknown: 0,
    });
  });

  it.each([
    {
      secondStatus: 'valid',
      firstStatus: 'valid',
      submitted: ['first', 'second'],
      outcome: 'success',
    },
    {
      secondStatus: 'expire',
      firstStatus: 'valid',
      submitted: ['first'],
      outcome: 'partial_failure',
    },
    { secondStatus: 'expire', firstStatus: 'expire', submitted: [], outcome: 'failed' },
  ])(
    'applies one model across eligible settings: $outcome',
    async ({ secondStatus, firstStatus, submitted, outcome }) => {
      const fixture = setup({
        beforeTemplates: [template('first'), template('second'), template('other', 'other-model')],
        afterTemplates: [
          template('first', 'qwen-plus', { Safemode: 'on' }),
          template('second', 'qwen-plus', { Safemode: secondStatus === 'valid' ? 'on' : 'off' }),
          template('other', 'other-model'),
        ],
        beforeInstances: [
          instance('first', 'qwen-plus', { Status: firstStatus }),
          instance('second', 'qwen-plus', { Status: secondStatus }),
          instance('other', 'other-model'),
        ],
        metadata: { ...EMPTY_METADATA, mapping: { 'qwen-plus': 'first' } },
      });
      const plan = await fixture.service.prepare({ state: 'on', model: 'qwen-plus' });
      const result = await fixture.service.set(plan);
      expect(result.data).toMatchObject({
        scope: 'model',
        outcome,
        summary: {
          requestedModels: 1,
          observedChanged: submitted.length,
          failed: 2 - submitted.length,
        },
      });
      expect(writes(fixture.requests)).toMatchObject(
        submitted.length
          ? [
              {
                action: 'BatchSwitchSafemode',
                params: { Safemode: 'on', TemplateCodeList: submitted },
              },
            ]
          : [],
      );
      if (outcome === 'failed') {
        expect(result.error).toMatchObject({ code: 'BENEFIT_SWITCH_NOT_ALLOWED' });
        expect(result.data.items.every((item) => item.switchReason === 'no_valid_quota')).toBe(
          true,
        );
        expect(result.data.afterObservedAt).toBeNull();
      }
    },
  );

  it.each(['accepted', 'unsupported', 'no_valid_quota'] as const)(
    'preserves the selected batch result for %s alongside a multi-setting model',
    async (scenario) => {
      const skipReason = scenario === 'accepted' ? null : scenario;
      const skipped = skipReason !== null;
      const fixture = setup({
        beforeTemplates: [
          template('first', 'model-a'),
          template('second', 'model-a', { SupportSafe: skipReason !== 'unsupported' }),
          template('other', 'model-b'),
        ],
        afterTemplates: [
          template('first', 'model-a', { Safemode: 'on' }),
          template('second', 'model-a', { Safemode: skipped ? 'off' : 'on' }),
          template('other', 'model-b', { Safemode: skipped ? 'on' : 'off' }),
        ],
        beforeInstances: [
          instance('first', 'model-a'),
          instance('second', 'model-a', {
            Status: skipReason === 'no_valid_quota' ? 'expire' : 'valid',
          }),
          instance('other', 'model-b'),
        ],
      });
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'on', models: ['model-a', 'model-b'] }),
      );
      expect(writes(fixture.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: {
            Safemode: 'on',
            TemplateCodeList: skipped ? ['first', 'other'] : ['first', 'second', 'other'],
          },
        },
      ]);
      expect(result.data.summary).toMatchObject({
        requestedModels: 2,
        observedChanged: 2,
        accepted: skipped ? 0 : 1,
        skipped: skipped ? 1 : 0,
        failed: 0,
      });
      expect(result.data.items[1]).toMatchObject(
        skipped
          ? {
              modelCode: 'model-a',
              templateCode: 'second',
              result: 'skipped',
              submitted: false,
              switchReason: skipReason,
              error: null,
            }
          : { modelCode: 'model-a', templateCode: 'second', result: 'observed_target' },
      );
      expect(result.data.items[2]).toMatchObject({
        modelCode: 'model-b',
        result: skipped ? 'observed_target' : 'accepted',
        to: skipped ? 'on' : 'off',
      });
      expect(result.data.outcome).toBe('success');
      expect(result.error).toBeNull();
    },
  );

  it('reports selected association conflicts without changing collection completeness or setting them', async () => {
    const fixture = setup({
      beforeTemplates: [
        template('first'),
        template('second'),
        template('unrelated', 'unrelated-model'),
      ],
      beforeInstances: [
        instance('first', 'qwen-plus'),
        instance('second', 'qwen-plus'),
        instance('second', 'other-model', { InstanceName: 'conflicting-grant' }),
        instance('unrelated', 'unrelated-model', { InstanceName: 'unrelated-grant' }),
      ],
    });
    const selected = await fixture.service.status({ model: 'qwen-plus' });
    const unaffected = await fixture.service.status({ model: 'unrelated-model' });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', model: 'qwen-plus' }),
    );

    expect(selected.error).toBeNull();
    expect(selected.data).toMatchObject({
      items: [{ templateCode: 'first', modelCode: 'qwen-plus', status: 'off' }],
      collectionCompleteness: 'complete',
    });
    expect.soft(selected.data.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'MODEL_ASSOCIATION_UNCONFIRMED',
        modelCode: 'qwen-plus',
        count: 1,
        message: expect.stringMatching(
          /settings for qwen-plus.*could not be associated.*incomplete/i,
        ),
      }),
    );
    expect(unaffected.data.items).toMatchObject([{ modelCode: 'unrelated-model' }]);
    expect(unaffected.data.diagnostics).not.toContainEqual(
      expect.objectContaining({
        code: 'MODEL_ASSOCIATION_UNCONFIRMED',
      }),
    );
    expect(result.error).toMatchObject({ code: 'MODEL_UNRESOLVED' });
    expect(writes(fixture.requests)).toEqual([]);
  });

  it('reports incomplete status rather than presenting unobserved quota rows on instance failure', async () => {
    const failure = Object.assign(new Error('instance request unavailable'), {
      code: 'NETWORK_ERROR',
    });
    const api = makeBenefitApi(({ action }) => {
      if (action === 'ListBailianFreetier') return { Success: true, Data: [template()] };
      throw failure;
    });
    const quota = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const result = await new BenefitSafemodeService(api.apiClient, quota).status();
    expect(result.error).toBe(failure);
    expect(result.data.items).toEqual([]);
    expect(result.data.collectionCompleteness).toBe('incomplete');
    expect(result.data.diagnostics.length).toBeGreaterThan(0);
  });

  it.each([
    { state: 'off', support: true, quotaStatus: 'valid', canSwitch: true, reason: null },
    {
      state: 'off',
      support: true,
      quotaStatus: 'expire',
      canSwitch: false,
      reason: 'no_valid_quota',
    },
    {
      state: 'off',
      support: true,
      quotaStatus: 'runout',
      canSwitch: false,
      reason: 'no_valid_quota',
    },
    { state: 'on', support: true, quotaStatus: 'expire', canSwitch: true, reason: null },
    { state: 'off', support: false, quotaStatus: 'valid', canSwitch: false, reason: 'unsupported' },
    {
      state: 'off',
      support: null,
      quotaStatus: 'valid',
      canSwitch: null,
      reason: 'support_unknown',
    },
    {
      state: 'pending',
      support: true,
      quotaStatus: 'valid',
      canSwitch: null,
      reason: 'status_unknown',
    },
  ])(
    'reports switch eligibility for state=$state support=$support quota=$quotaStatus',
    async ({ state, support, quotaStatus, canSwitch, reason }) => {
      const fixture = setup({
        beforeTemplates: [
          template(undefined, undefined, { Safemode: state, SupportSafe: support }),
        ],
        beforeInstances: [
          instance(undefined, undefined, {
            Status: quotaStatus,
            CurrCapacity: { BaseValue: 0, BaseUnit: 'Token', ShowValue: 0, ShowUnit: 'Token' },
          }),
        ],
      });
      const result = await fixture.service.status();
      expect(result.error).toBeNull();
      expect(result.data.items[0]).toMatchObject({ canSwitch, switchReason: reason });
      expect(writes(fixture.requests)).toEqual([]);
    },
  );

  it.each(['model', 'models'] as const)(
    'stops a named %s disablement before any write when instance reads still fail',
    async (scope) => {
      const fixture = setup({
        beforeTemplates: [template(undefined, undefined, { Safemode: 'on' })],
        instanceError: networkError('Instances unavailable'),
      });
      const selection =
        scope === 'model' ? { model: 'qwen-plus' } : { models: ['qwen-plus', 'qwen-max'] };
      await expect(fixture.service.prepare({ state: 'off', ...selection })).rejects.toMatchObject({
        code: 'NETWORK_ERROR',
        exitCode: 3,
        message: expect.stringMatching(/No settings were changed.*Instances unavailable/),
      });
      expect(fixture.requests.filter(({ action }) => action === 'DescribeFqInstance')).toHaveLength(
        2,
      );
      expect(writes(fixture.requests)).toEqual([]);
    },
  );

  it.each([
    { state: 'on', retryCompletes: true, unknownScope: false },
    { state: 'off', retryCompletes: true, unknownScope: false },
    { state: 'on', retryCompletes: false, unknownScope: false },
    { state: 'off', retryCompletes: false, unknownScope: true },
  ] as const)(
    'checks named $state after a short instance page (complete retry: $retryCompletes, unknown scope: $unknownScope)',
    async ({ state, retryCompletes, unknownScope }) => {
      const from = state === 'on' ? 'off' : 'on';
      const knownInstance = instance(undefined, undefined, {
        Status: state === 'on' ? 'valid' : 'expire',
      });
      const otherTemplates = unknownScope ? [template('unseen', 'unseen')] : [];
      let reads = 0;
      const fixture = setup({
        beforeTemplates: [template(undefined, undefined, { Safemode: from }), ...otherTemplates],
        afterTemplates: [template(undefined, undefined, { Safemode: state }), ...otherTemplates],
        instanceResponse: (pageNumber) => {
          if (pageNumber === 1) reads += 1;
          return page(
            pageNumber === 1 ? [knownInstance] : [],
            pageNumber,
            retryCompletes && reads > 1 ? 1 : 2,
          );
        },
        afterInstances: [knownInstance],
      });

      const plan = await fixture.service.prepare({ state, model: 'qwen-plus' });
      expect(
        fixture.requests.filter(
          ({ action, params }) => action === 'DescribeFqInstance' && params?.PageNum === 1,
        ),
      ).toHaveLength(2);
      const result = await fixture.service.set(plan);
      expect(result.error).toBeNull();
      if (!retryCompletes) {
        expect(writes(fixture.requests)).toEqual([]);
        expect(result.data).toMatchObject({
          resultCompleteness: 'incomplete',
          summary: { observedChanged: 0, skipped: 1, failed: 0 },
          items: [
            {
              modelCode: 'qwen-plus',
              result: 'skipped',
              submitted: false,
              skipReason: 'quota_incomplete',
            },
          ],
        });
        expect(result.data.diagnostics).toContainEqual(
          expect.objectContaining({
            code: 'MODEL_SWITCH_SCOPE_INCOMPLETE',
            modelCode: 'qwen-plus',
          }),
        );
        return;
      }
      expect(writes(fixture.requests)).toMatchObject([
        { action: 'SwitchSafemode', params: { templateCode: 'quota-plus-intl', safemode: state } },
      ]);
      expect(result.data).toMatchObject({
        resultCompleteness: 'complete',
        summary: { observedChanged: 1, skipped: 0, failed: 0, unverified: 0 },
        items: [
          {
            modelCode: 'qwen-plus',
            templateCode: 'quota-plus-intl',
            from,
            to: state,
            submitted: true,
          },
        ],
      });
      expect(
        result.data.diagnostics.filter(({ code }) => code === 'MODEL_SWITCH_SCOPE_INCOMPLETE'),
      ).toEqual([]);
    },
  );

  it.each([{ Data: null }, {}, { Data: [] }])(
    'does not write from a metadata-only association when a positive-total page has no rows (%j)',
    async (fields) => {
      const fixture = setup({
        beforeTemplates: [template(undefined, undefined, { Safemode: 'on' })],
        instanceResponse: { ...fields, TotalCount: 1, CurrentPage: 1, PageSize: 80 },
      });
      const plan = await fixture.service.prepare({ state: 'off', model: 'qwen-plus' });
      const result = await fixture.service.set(plan);
      expect(writes(fixture.requests)).toEqual([]);
      expect(result.error).toBeNull();
      expect(result.data).toMatchObject({
        resultCompleteness: 'incomplete',
        summary: { observedChanged: 0, failed: 0 },
        items: [{ modelCode: 'qwen-plus', result: 'skipped', submitted: false, error: null }],
      });
      expect(result.data.items).not.toContainEqual(
        expect.objectContaining({ templateCode: 'quota-plus-intl' }),
      );
      expect(result.data.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'MODEL_SWITCH_SCOPE_INCOMPLETE', modelCode: 'qwen-plus' }),
      );
      expect(result.data.diagnostics).not.toContainEqual(
        expect.objectContaining({ code: 'MODEL_UNRESOLVED' }),
      );
    },
  );

  it('aborts a named set when instance Data has a malformed shape', async () => {
    const fixture = setup({
      beforeTemplates: [template(undefined, undefined, { Safemode: 'on' })],
      instanceResponse: { Data: {}, TotalCount: 1, CurrentPage: 1, PageSize: 80 },
    });
    await expect(
      fixture.service.prepare({ state: 'off', model: 'qwen-plus' }),
    ).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringMatching(/No settings were changed/),
    });
    expect(writes(fixture.requests)).toEqual([]);
  });

  it('keeps the commodity-scoped write available when only instance reads fail', async () => {
    const fixture = setup({ instanceError: networkError('Instances unavailable') });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'off', all: true }),
    );
    expect(result.error).toBeNull();
    expect(writes(fixture.requests)).toMatchObject([
      {
        action: 'BatchSwitchSafemode',
        params: { Safemode: 'off', CommodityCodeList: expect.any(Array) },
      },
    ]);
    expect(fixture.requests.filter(({ action }) => action === 'DescribeFqInstance')).toHaveLength(
      2,
    );
  });

  it('marks eligibility unknown when template collection is incomplete', async () => {
    const fixture = setup({
      beforeTemplates: [template(), { TemplateName: 'missing-code', SupportSafe: true }],
    });
    const status = await fixture.service.status();
    expect(status.error).not.toBeNull();
    expect(status.data.items[0]).toMatchObject({
      canSwitch: null,
      switchReason: 'templates_incomplete',
    });
    expect(status.data.collectionCompleteness).toBe('incomplete');
  });

  it('keeps instance cancellation as an interruption rather than a successful status result', async () => {
    const failure = new CliError({ code: 'USER_INTERRUPT', message: 'Interrupted', exitCode: 130 });
    const fixture = setup({ instanceError: failure });
    const result = await fixture.service.status();
    expect(result.error).toMatchObject({ exitCode: 130 });
    expect(writes(fixture.requests)).toEqual([]);
  });

  it('keeps cancellation ahead of an earlier instance failure across template batches', async () => {
    const controller = new AbortController();
    const unavailable = Object.assign(new Error('Instances unavailable'), {
      code: 'NETWORK_ERROR',
    });
    const api = makeBenefitApi(async ({ action, params }) => {
      if (action === 'ListBailianFreetier')
        return {
          Success: true,
          Data: [
            template(),
            ...Array.from({ length: 40 }, (_, index) =>
              template(`quota-${index}`, `model-${index}`),
            ),
          ],
        };
      if ((params?.TemplateCodes as string[]).includes('quota-plus-intl')) throw unavailable;
      await new Promise<void>((done) => setTimeout(done, 0));
      controller.abort();
      return new Promise<unknown>(() => {});
    });
    const quota = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
    const result = await new BenefitSafemodeService(api.apiClient, quota).status({
      signal: controller.signal,
    });
    expect(result.error).toMatchObject({ exitCode: 130 });
    expect(result.data.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'NETWORK_ERROR' }),
    );
    expect(writes(api.requests)).toEqual([]);
  });

  it.each<SwitchInput>([
    { state: 'on' },
    { state: 'on', model: 'qwen-plus', models: ['qwen-plus'] },
    { state: 'on', model: 'qwen-plus', all: true },
    { state: 'on', models: ['qwen-plus'], all: true },
    { state: 'on', models: [] },
    { state: 'on', models: [''] },
    { state: 'on', models: ['qwen-plus', ' qwen-max'] },
  ])('rejects invalid or conflicting scope before any business request: %j', async (input) => {
    const fixture = setup();
    await expect(fixture.service.prepare(input)).rejects.toBeDefined();
    expect(fixture.requests).toEqual([]);
  });

  it('prepares a stable unique-template plan and preserves unresolved model inputs', async () => {
    const fixture = setup({
      metadata: {
        mapping: { 'qwen-plus': 'quota-plus-intl', 'qwen-alias': 'quota-plus-intl' },
        sort: [],
        categories: [],
      },
    });
    const plan = await fixture.service.prepare({
      state: 'on',
      models: ['qwen-plus', 'qwen-alias', 'qwen-plus', 'missing'],
    });
    expect(plan.scope).toBe('models');
    expect(plan.requestedModels).toEqual(['qwen-plus', 'qwen-alias', 'missing']);
    expect(plan.templateCodes).toEqual(['quota-plus-intl']);
    expect(plan.unresolvedModels).toEqual(['missing']);
    expect(plan.before.observedAt).toBe(OBSERVED_AT);
    expect(writes(fixture.requests)).toEqual([]);
  });

  it('prefilters selected models and preserves aliases as separate input results', async () => {
    const fixture = setup({
      beforeTemplates: [
        template(),
        template('quota-max', 'qwen-max', { Safemode: 'on', SupportSafe: false }),
        template('quota-turbo', 'qwen-turbo', { SupportSafe: false }),
      ],
      beforeInstances: [instance()],
      metadata: {
        mapping: {
          'qwen-plus': 'quota-plus-intl',
          'qwen-alias': 'quota-plus-intl',
          'qwen-max': 'quota-max',
          'qwen-turbo': 'quota-turbo',
        },
        sort: [],
        categories: [],
      },
    });
    const plan = await fixture.service.prepare({
      state: 'on',
      models: ['qwen-plus', 'qwen-alias', 'qwen-max', 'qwen-turbo', 'missing'],
    });
    expect(plan.requestedModels).toEqual([
      'qwen-plus',
      'qwen-alias',
      'qwen-max',
      'qwen-turbo',
      'missing',
    ]);
    expect(plan.templateCodes).toEqual(['quota-plus-intl']);
    expect(plan.targets.map((item) => item.modelCode)).toEqual([
      'qwen-plus',
      'qwen-alias',
      'qwen-max',
      'qwen-turbo',
      'missing',
    ]);
    const result = await fixture.service.set(plan);
    expect(writes(fixture.requests)).toHaveLength(1);
    expect(writes(fixture.requests)[0]?.params).toMatchObject({
      TemplateCodeList: ['quota-plus-intl'],
    });
    expect(result.data.items.find((item) => item.modelCode === 'qwen-plus')).toMatchObject({
      result: 'observed_target',
      submitted: true,
    });
    expect(result.data.items.find((item) => item.modelCode === 'qwen-alias')).toMatchObject({
      result: 'observed_target',
      submitted: true,
    });
    expect(result.data.items.find((item) => item.modelCode === 'qwen-max')).toMatchObject({
      result: 'unchanged',
      submitted: false,
      from: 'on',
      to: 'on',
    });
    expect(result.data.items.find((item) => item.modelCode === 'qwen-turbo')).toMatchObject({
      result: 'skipped',
      skipReason: 'unsupported',
      submitted: false,
      from: 'off',
      to: 'off',
    });
    expect(result.data.items.find((item) => item.modelCode === 'missing')).toMatchObject({
      result: 'failed',
      submitted: false,
    });
    expect(result.data.summary).toMatchObject({
      requestedModels: 5,
      observedChanged: 1,
      unchanged: 1,
      skipped: 1,
      failed: 1,
    });
  });

  it.each([
    { support: false, instances: [instance()], reason: 'unsupported' },
    {
      support: true,
      instances: [instance(undefined, undefined, { Status: 'expire' })],
      reason: 'no_valid_quota',
    },
  ])(
    'skips a known ineligible selected model ($reason) without write or refresh',
    async ({ support, instances, reason }) => {
      const fixture = setup({
        beforeTemplates: [template(undefined, undefined, { SupportSafe: support })],
        beforeInstances: instances,
      });
      const plan = await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] });
      expect(plan.templateCodes).toEqual([]);
      const result = await fixture.service.set(plan);
      expect(result.error).toBeNull();
      expect(result.data.items[0]).toMatchObject({
        result: 'skipped',
        skipReason: reason,
        submitted: false,
        from: 'off',
        to: 'off',
      });
      expect(result.data.summary.skipped).toBe(1);
      expect(result.data.afterObservedAt).toBeNull();
      expect(
        fixture.requests.filter((request) => request.action === 'ListBailianFreetier'),
      ).toHaveLength(1);
      expect(writes(fixture.requests)).toEqual([]);
    },
  );

  it('skips unknown selected-model eligibility with an incomplete nonzero result and no write', async () => {
    const fixture = setup({
      beforeTemplates: [template(undefined, undefined, { SupportSafe: null })],
    });
    const plan = await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] });
    const result = await fixture.service.set(plan);
    expect(result.error).toMatchObject({ code: 'BENEFIT_INCOMPLETE_SCOPE', exitCode: 1 });
    expect(result.data.resultCompleteness).toBe('incomplete');
    expect(result.data.items[0]).toMatchObject({
      result: 'skipped',
      skipReason: 'support_unknown',
      switchReason: 'support_unknown',
      submitted: false,
      from: 'off',
      to: 'off',
    });
    expect(result.data.afterObservedAt).toBeNull();
    expect(writes(fixture.requests)).toEqual([]);
  });

  it('preserves all-model backend scope without prefiltering ineligible templates', async () => {
    const fixture = setup({
      beforeTemplates: [template(undefined, undefined, { SupportSafe: false })],
      beforeInstances: [instance(undefined, undefined, { Status: 'expire' })],
      afterTemplates: [template(undefined, undefined, { SupportSafe: false })],
      writeResponse: { Data: [], Other: { success: 0, ignore: 1, failed: 0 } },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', all: true }),
    );
    expect(writes(fixture.requests)).toHaveLength(1);
    expect(writes(fixture.requests)[0]?.params).toMatchObject({
      CommodityCodeList: MODEL_COMMODITIES,
    });
    expect(writes(fixture.requests)[0]?.params).not.toHaveProperty('TemplateCodeList');
    expect(result.data.items[0]).toMatchObject({
      submitted: true,
      result: 'accepted',
      to: 'off',
      switchReason: 'unsupported',
    });
    expect(result.data.counts).toEqual({ success: 0, ignore: 1, failed: 0 });
  });

  it('handles single-model idempotence locally without a write', async () => {
    const fixture = setup({
      beforeTemplates: [template(undefined, undefined, { Safemode: 'on', SupportSafe: false })],
      beforeInstances: [],
    });
    const plan = await fixture.service.prepare({ state: 'on', model: 'qwen-plus' });
    const result = await fixture.service.set(plan);
    expect(result.error).toBeNull();
    expect(result.data.items[0]).toMatchObject({
      from: 'on',
      to: 'on',
      result: 'unchanged',
      error: null,
    });
    expect(result.data.summary).toMatchObject({ unchanged: 1, observedChanged: 0 });
    expect(writes(fixture.requests)).toEqual([]);
  });

  it('allows turning on a supported off model with a valid zero-balance instance', async () => {
    const fixture = setup({
      beforeInstances: [
        instance(undefined, undefined, {
          EndTime: '2026-10-01T00:00:00.000Z',
          CurrCapacity: { BaseValue: 0, ShowValue: 0, ShowUnit: 'Token' },
        }),
      ],
    });
    const plan = await fixture.service.prepare({ state: 'on', model: 'qwen-plus' });
    vi.setSystemTime('2026-11-09T04:00:02.000Z');
    const result = await fixture.service.set(plan);
    expect(result.error).toBeNull();
    expect(writes(fixture.requests)).toHaveLength(1);
    expect(writes(fixture.requests)[0]).toMatchObject({
      product: 'freetier',
      action: 'SwitchSafemode',
      params: { templateCode: 'quota-plus-intl', safemode: 'on' },
    });
    expect(result.data.items[0]).toMatchObject({
      from: 'off',
      to: 'on',
      result: 'observed_target',
    });
    expect(result.data.summary.observedChanged).toBe(1);
    expect(result.data.beforeObservedAt).toBe(OBSERVED_AT);
    expect(result.data.afterObservedAt).toBe('2026-11-09T04:00:02.000Z');
  });

  it('keeps the same cancellation signal through preparation, write, and refresh', async () => {
    const controller = new AbortController();
    const fixture = setup();
    const plan = await fixture.service.prepare({
      state: 'on',
      model: 'qwen-plus',
      signal: controller.signal,
    });
    expect(plan.signal).toBe(controller.signal);
    const result = await fixture.service.set(plan);
    expect(result.error).toBeNull();
    expect(fixture.requests).toHaveLength(5);
    expect(fixture.requests.every((request) => request.signal instanceof AbortSignal)).toBe(true);
  });

  it('allows turning off a supported on model without valid quota', async () => {
    const fixture = setup({
      beforeTemplates: [template(undefined, undefined, { Safemode: 'on' })],
      beforeInstances: [],
      afterTemplates: [template()],
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'off', model: 'qwen-plus' }),
    );
    expect(result.error).toBeNull();
    expect(result.data.items[0]).toMatchObject({
      from: 'on',
      to: 'off',
      result: 'observed_target',
    });
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it.each([
    { beforeTemplates: [template()], beforeInstances: [] },
    {
      beforeTemplates: [template()],
      beforeInstances: [instance(undefined, undefined, { Status: 'expire' })],
    },
    { beforeTemplates: [template(undefined, undefined, { SupportSafe: false })] },
    { beforeTemplates: [template(undefined, undefined, { SupportSafe: null })] },
    { beforeTemplates: [template(undefined, undefined, { Safemode: 'unknown' })] },
  ])('reports local single-model ineligibility without a write: %j', async (settings) => {
    const fixture = setup(settings);
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', model: 'qwen-plus' }),
    );
    expect(result.error).toMatchObject({ code: 'BENEFIT_SWITCH_NOT_ALLOWED' });
    expect(result.data.items[0]?.result).toBe('failed');
    expect(result.data.outcome).toBe('failed');
    expect(writes(fixture.requests)).toEqual([]);
  });

  it('prefilters a specified batch with no eligible candidates without a write or post-state read', async () => {
    const fixture = setup({
      beforeTemplates: [
        template(),
        template('quota-max', 'qwen-max', { Safemode: 'on', SupportSafe: false }),
        template('quota-turbo', 'qwen-turbo', { Safemode: 'unknown', SupportSafe: null }),
      ],
      beforeInstances: [],
      afterTemplates: [
        template(),
        template('quota-max', 'qwen-max', { Safemode: 'on', SupportSafe: false }),
        template('quota-turbo', 'qwen-turbo', { Safemode: 'off', SupportSafe: null }),
      ],
      afterInstances: [],
    });
    const plan = await fixture.service.prepare({
      state: 'on',
      models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'missing'],
    });
    const preparedRequests = [...fixture.requests];
    expect(plan.templateCodes).toEqual([]);
    const result = await fixture.service.set(plan);
    expect(writes(fixture.requests)).toEqual([]);
    expect(fixture.requests).toEqual(preparedRequests);
    expect(result.data.items.find((item) => item.modelCode === 'missing')?.result).toBe('failed');
    expect(result.data.items.find((item) => item.modelCode === 'qwen-plus')).toMatchObject({
      result: 'skipped',
      submitted: false,
      from: 'off',
      to: 'off',
      skipReason: 'no_valid_quota',
    });
    expect(result.data.items.find((item) => item.modelCode === 'qwen-max')).toMatchObject({
      result: 'unchanged',
      submitted: false,
      from: 'on',
      to: 'on',
    });
    expect(result.data.items.find((item) => item.modelCode === 'qwen-turbo')).toMatchObject({
      result: 'skipped',
      submitted: false,
      from: null,
      to: null,
    });
    expect(result.data.summary.observedChanged).toBe(0);
    expect(result.data.summary.skipped).toBe(2);
    expect(result.error).not.toBeNull();
    expect(result.data.resultCompleteness).toBe('incomplete');
  });

  it('uses the complete nine-commodity scope for an all-model batch', async () => {
    const fixture = setup({
      beforeTemplates: [template(undefined, undefined, { SupportSafe: false })],
      beforeInstances: [],
    });
    const plan = await fixture.service.prepare({ state: 'on', all: true });
    const result = await fixture.service.set(plan);
    const submitted = writes(fixture.requests);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      product: 'freetier',
      action: 'BatchSwitchSafemode',
      params: { Safemode: 'on', CommodityCodeList: MODEL_COMMODITIES },
    });
    expect(submitted[0]?.params).not.toHaveProperty('TemplateCodeList');
    expect(result.data.scope).toBe('all');
    expect(result.data.counts?.success).toBe(9);
    expect(result.data.serverCounts?.success ?? null).toBeNull();
    expect(result.data.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'COUNTS_NORMALIZED' }),
    );
  });

  it('keeps an accepted response successful when the new state remains unchanged', async () => {
    const fixture = setup({ afterTemplates: [template()] });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', model: 'qwen-plus' }),
    );
    expect(result.error).toBeNull();
    expect(result.data.outcome).toBe('success');
    expect(result.data.items[0]).toMatchObject({ from: 'off', to: 'off', result: 'accepted' });
    expect(result.data.summary).toMatchObject({
      accepted: 1,
      observedChanged: 0,
      failed: 0,
      unverified: 0,
    });
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it('treats ignore as no change required without guessing ignored model identities', async () => {
    const fixture = setup({
      afterTemplates: [template()],
      writeResponse: { Data: null, Other: { success: 0, failed: 0, ignore: 1 } },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] }),
    );
    expect(result.error).toBeNull();
    expect(result.data.outcome).toBe('success');
    expect(result.data.counts).toEqual({ success: 0, failed: 0, ignore: 1 });
    expect(result.data.serverCounts).toEqual({ success: 0, failed: 0, ignore: 1 });
    expect(result.data.items[0]).toMatchObject({ from: 'off', to: 'off', result: 'accepted' });
    expect(result.data.summary.failed).toBe(0);
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it('accepts the documented lower-case response wrapper and upper-case counts', async () => {
    const fixture = setup({
      writeResponse: { data: [], other: { Success: 1, Failed: 0, Ignore: 0 } },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] }),
    );
    expect(result.error).toBeNull();
    expect(result.data.counts).toEqual({ success: 1, failed: 0, ignore: 0 });
    expect(result.data.items[0]?.result).toBe('observed_target');
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it('keeps raw valid server counts separate from normalized finite estimates', async () => {
    const fixture = setup({
      writeResponse: { Data: [], Other: { success: 2.9, failed: -1, ignore: 0.6 } },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', all: true }),
    );
    expect(result.error).toBeNull();
    expect(result.data.counts).toEqual({ success: 2, failed: 0, ignore: 0 });
    expect(result.data.serverCounts).toEqual({ success: null, failed: null, ignore: null });
    expect(result.data.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'COUNTS_NORMALIZED' }),
    );
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it('reports explicit failure items even when server counts say zero failures and the target is observed', async () => {
    const fixture = setup({
      writeResponse: {
        Success: true,
        Data: [
          {
            TemplateCode: 'quota-plus-intl',
            ErrorCode: 'OPEN_FAILED_NO_FREE_RESOURCE',
            ErrorMessage: 'No free resource',
          },
        ],
        Other: { success: 1, failed: 0, ignore: 0 },
      },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] }),
    );
    expect(result.error).not.toBeNull();
    expect(result.data.items[0]).toMatchObject({
      from: 'off',
      to: 'on',
      result: 'failed',
      error: { code: 'OPEN_FAILED_NO_FREE_RESOURCE', message: 'No free resource' },
    });
    expect(result.data.counts?.failed).toBe(1);
    expect(result.data.serverCounts?.failed).toBe(0);
    expect(result.data.summary.observedChanged).toBe(0);
    expect(result.data.resultCompleteness).toBe('complete');
    expect(result.data.outcome).toBe('failed');
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it('preserves an additional backend failure that cannot be associated with selected models', async () => {
    const fixture = setup({
      writeResponse: {
        Data: [
          {
            templateCode: 'outside-visible-scope',
            errorCode: 'MODEL_DENIED',
            errorMessage: 'Denied',
          },
        ],
        Other: { success: 1, failed: 1, ignore: 0 },
      },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] }),
    );
    expect(result.error).not.toBeNull();
    expect(result.data.items).toContainEqual(
      expect.objectContaining({
        modelCode: null,
        templateCode: 'outside-visible-scope',
        result: 'failed',
        error: { code: 'MODEL_DENIED', message: 'Denied' },
      }),
    );
    expect(result.data.items.find((item) => item.modelCode === 'qwen-plus')?.result).toBe(
      'observed_target',
    );
    expect(result.data.summary.failed).toBe(1);
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it('counts missing failure details per submitted template, not per alias', async () => {
    const templates = [template('tpl-a', 'A'), template('tpl-b', 'B')];
    const instances = [instance('tpl-a', 'A'), instance('tpl-b', 'B', { InstanceName: 'trial-b' })];
    const fixture = setup({
      beforeTemplates: templates,
      afterTemplates: templates,
      beforeInstances: instances,
      afterInstances: instances,
      metadata: { ...EMPTY_METADATA, mapping: { A: 'tpl-a', 'A-alias': 'tpl-a', B: 'tpl-b' } },
      writeResponse: {
        Success: true,
        Data: [{ TemplateCode: 'tpl-a', ErrorCode: 'DENIED', ErrorMessage: 'Not allowed' }],
        Other: { success: 0, ignore: 0, failed: 2 },
      },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', models: ['A', 'A-alias', 'B'] }),
    );

    expect(writes(fixture.requests)).toMatchObject([
      {
        action: 'BatchSwitchSafemode',
        params: { Safemode: 'on', TemplateCodeList: ['tpl-a', 'tpl-b'] },
      },
    ]);
    expect.soft(result.data.items).toMatchObject([
      { modelCode: 'A', result: 'failed', error: { code: 'DENIED', message: 'Not allowed' } },
      { modelCode: 'A-alias', result: 'failed', error: { code: 'DENIED', message: 'Not allowed' } },
      { modelCode: 'B', result: 'unverified', from: 'off', to: 'off' },
    ]);
    expect(result.data.serverCounts).toEqual({ success: 0, ignore: 0, failed: 2 });
    expect
      .soft(result.data.diagnostics)
      .toContainEqual(
        expect.objectContaining({ code: 'BATCH_FAILURE_DETAILS_INCOMPLETE', count: 1 }),
      );
    expect(result.data.resultCompleteness).toBe('incomplete');
    expect(result.error).toBeTruthy();
  });

  it.each([0, 1])(
    'does not confuse all-model counts with visible rows (failed=%i)',
    async (failed) => {
      const offA = template('tpl-a', 'A');
      const offB = template('tpl-b', 'B');
      const instances = [
        instance('tpl-a', 'A'),
        instance('tpl-b', 'B', { InstanceName: 'trial-b' }),
      ];
      const fixture = setup({
        beforeTemplates: [{ ...offA, Safemode: 'on' }, offB],
        afterTemplates: [offA, offB],
        beforeInstances: instances,
        afterInstances: instances,
        metadata: { ...EMPTY_METADATA, mapping: { A: 'tpl-a', B: 'tpl-b' } },
        writeResponse: {
          Success: true,
          Data: failed
            ? [{ TemplateCode: 'tpl-a', ErrorCode: 'DENIED', ErrorMessage: 'Not allowed' }]
            : [],
          Other: { success: 1, ignore: 9, failed },
        },
      });
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'off', all: true }),
      );

      expect(writes(fixture.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'off', CommodityCodeList: MODEL_COMMODITIES },
        },
      ]);
      expect(result.data.items).toHaveLength(2);
      expect(result.data.serverCounts).toEqual({ success: 1, ignore: 9, failed });
      expect(result.data.diagnostics).not.toContainEqual(
        expect.objectContaining({ code: 'BATCH_FAILURE_DETAILS_INCOMPLETE' }),
      );
      expect(result.data.resultCompleteness).toBe('complete');
      if (failed) {
        expect(result.data.items[0]).toMatchObject({ modelCode: 'A', result: 'failed' });
        expect(result.error).not.toBeNull();
      } else {
        expect(result.data.items.map((item) => item.result)).toEqual([
          'observed_target',
          'unchanged',
        ]);
        expect(result.error).toBeNull();
      }
    },
  );

  it('preserves an explicit account rejection and payment navigation ahead of unresolved inputs', async () => {
    const fixture = setup({
      writeResponse: {
        Success: false,
        Code: 'ACCOUNT_NOT_COMPLETE',
        Message: 'Complete account information',
        Data: [],
      },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', models: ['qwen-plus', 'missing'] }),
    );
    expect(result.error).toMatchObject({
      code: 'ACCOUNT_NOT_COMPLETE',
      hint: expect.stringContaining('https://home.qwencloud.com/billing/overview'),
    });
    expect(result.data.items.find((item) => item.modelCode === 'missing')?.result).toBe('failed');
    expect(result.data.items.find((item) => item.modelCode === 'qwen-plus')?.error?.code).toBe(
      'ACCOUNT_NOT_COMPLETE',
    );
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it.each([{ payload: [] }, { payload: {} }])(
    'keeps the explicit account rejection ahead of batch payload $payload',
    async ({ payload }) => {
      const fixture = setup({
        afterTemplates: [template()],
        writeResponse: {
          Code: 'ACCOUNT_NOT_COMPLETE',
          Message: 'Complete account information',
          Data: payload,
        },
      });
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] }),
      );

      expect(writes(fixture.requests)).toHaveLength(1);
      expect(result.error).toMatchObject({
        code: 'ACCOUNT_NOT_COMPLETE',
        message: 'Complete account information',
        exitCode: 1,
        hint: expect.stringContaining('https://home.qwencloud.com/billing/overview'),
      });
      expect(result.data).toMatchObject({
        outcome: 'failed',
        counts: null,
        items: [
          { from: 'off', to: 'off', result: 'failed', error: { code: 'ACCOUNT_NOT_COMPLETE' } },
        ],
      });
    },
  );

  it.each<{ data: Record<string, unknown>[] }>([
    { data: [] },
    {
      data: [
        {
          TemplateCode: 'quota-plus-intl',
          ErrorCode: 'ACCOUNT_NOT_COMPLETE',
          ErrorMessage: 'Complete account information',
        },
      ],
    },
  ])(
    'keeps explicit account refusal ahead of a refresh network error for failure data $data',
    async ({ data }) => {
      const refreshError = new CliError({
        code: 'NETWORK_ERROR',
        message: 'Refresh unavailable',
        exitCode: 3,
      });
      const fixture = setup({
        writeResponse: {
          Success: false,
          Code: 'ACCOUNT_NOT_COMPLETE',
          Message: 'Complete account information',
          Data: data,
        },
        refreshError,
      });
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'on', models: ['qwen-plus', 'missing'] }),
      );
      expect(result.error).toMatchObject({
        code: 'ACCOUNT_NOT_COMPLETE',
        hint: expect.stringContaining('https://home.qwencloud.com/billing/overview'),
      });
      expect(result.data.resultCompleteness).toBe('incomplete');
      expect(result.data.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'NETWORK_ERROR' }),
      );
      expect(result.data.items.find((item) => item.modelCode === 'missing')?.result).toBe('failed');
      expect(result.data.items.find((item) => item.modelCode === 'qwen-plus')?.error?.code).toBe(
        'ACCOUNT_NOT_COMPLETE',
      );
      expect(writes(fixture.requests)).toHaveLength(1);
    },
  );

  it.each<{ data: Record<string, unknown>[] }>([
    { data: [] },
    {
      data: [
        {
          TemplateCode: 'quota-plus-intl',
          ErrorCode: 'ACCOUNT_NOT_COMPLETE',
          ErrorMessage: 'Complete account information',
        },
      ],
    },
  ])(
    'keeps a refresh user interruption ahead of explicit account refusal for failure data $data',
    async ({ data }) => {
      const interruption = new CliError({
        code: 'USER_INTERRUPT',
        message: 'Interrupted',
        exitCode: 130,
      });
      const fixture = setup({
        writeResponse: {
          Success: false,
          Code: 'ACCOUNT_NOT_COMPLETE',
          Message: 'Complete account information',
          Data: data,
        },
        refreshError: interruption,
      });
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'on', models: ['qwen-plus', 'missing'] }),
      );
      expect(result.error).toBe(interruption);
      expect(result.data.resultCompleteness).toBe('incomplete');
      expect(result.data.items.find((item) => item.modelCode === 'missing')?.result).toBe('failed');
      expect(writes(fixture.requests)).toHaveLength(1);
    },
  );

  it('retains an explicit batch rejection regardless of the observed new state', async () => {
    const fixture = setup({
      writeResponse: {
        Success: false,
        Code: 'ACCOUNT_NOT_COMPLETE',
        Message: 'Complete account information',
        Data: [],
      },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] }),
    );
    expect(result.error).toMatchObject({ code: 'ACCOUNT_NOT_COMPLETE' });
    expect(result.data.items[0]?.result).toBe('failed');
    expect(result.data.outcome).toBe('failed');
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it.each([null, undefined, [], 'accepted', true, 1])(
    'does not treat a malformed single-write response as accepted: %j',
    async (writeResponse) => {
      const fixture = setup({ writeResponse });
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'on', model: 'qwen-plus' }),
      );
      expect(result.error).not.toBeNull();
      expect(result.data.outcome).toBe('unverified');
      expect(result.data.items[0]).toMatchObject({ to: 'on', result: 'unverified' });
      expect(writes(fixture.requests)).toHaveLength(1);
    },
  );

  it.each([{}, { Success: true }, { Success: true, Data: 'true' }])(
    'requires boolean true in both single-write fields: %j',
    async (writeResponse) => {
      const fixture = setup({ writeResponse });
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'on', model: 'qwen-plus' }),
      );
      expect(result.error).not.toBeNull();
      expect(result.data.items[0]?.result).toBe('unverified');
      expect(writes(fixture.requests)).toHaveLength(1);
    },
  );

  it.each([null, undefined, [], 'accepted', false, 1, { Data: {} }, { success: null, data: [] }])(
    'does not accept a malformed batch response: %j',
    async (writeResponse) => {
      const fixture = setup({ writeResponse });
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'on', models: ['qwen-plus'] }),
      );
      expect(result.error).not.toBeNull();
      expect(result.data.outcome).toBe('unverified');
      expect(result.data.counts).toBeNull();
      expect(result.data.items[0]?.result).toBe('unverified');
      expect(writes(fixture.requests)).toHaveLength(1);
    },
  );

  it.each([
    { owner: 'model-b', receipt: { Success: null, Data: [] }, to: 'off', result: 'unverified' },
    { owner: 'model-a', receipt: { Success: null, Data: [] }, to: 'off', result: 'unverified' },
    { owner: 'model-b', receipt: { Success: true, Data: [] }, to: null, result: 'accepted' },
    { owner: 'model-a', receipt: { Success: true, Data: [] }, to: null, result: 'accepted' },
  ])(
    'reports an unconfirmed change alongside an already satisfied setting ($owner, $to)',
    async ({ owner, receipt, to, result: itemResult }) => {
      const alreadyOn = template('already-on', 'model-a', { Safemode: 'on' });
      const instances = [instance('already-on', 'model-a'), instance('pending', owner)];
      const fixture = setup({
        beforeTemplates: [alreadyOn, template('pending', owner)],
        afterTemplates: [alreadyOn, template('pending', owner, { Safemode: to })],
        beforeInstances: instances,
        afterInstances: instances,
        writeResponse: receipt,
      });
      const plan = await fixture.service.prepare({
        state: 'on',
        models: [...new Set(['model-a', owner])],
      });
      const result = await fixture.service.set(plan);

      expect(result.error).toMatchObject({ exitCode: 1 });
      expect(result.data.outcome).toBe('unverified');
      expect(result.data.items).toMatchObject([
        { templateCode: 'already-on', to: 'on', result: 'unchanged', submitted: false },
        { templateCode: 'pending', to, result: itemResult, submitted: true },
      ]);
      expect(writes(fixture.requests)).toMatchObject([
        {
          action: 'BatchSwitchSafemode',
          params: { Safemode: 'on', TemplateCodeList: ['pending'] },
        },
      ]);
    },
  );

  it('preserves a specific business rejection despite a concurrent target state', async () => {
    const fixture = setup({
      writeResponse: {
        Success: false,
        Data: false,
        Code: 'ACCOUNT_NOT_COMPLETE',
        Message: 'Complete account information',
      },
    });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', model: 'qwen-plus' }),
    );
    expect(result.error).toMatchObject({ code: 'ACCOUNT_NOT_COMPLETE' });
    expect(result.data.items[0]).toMatchObject({
      to: 'on',
      result: 'failed',
      error: { code: 'ACCOUNT_NOT_COMPLETE' },
    });
    expect(result.data.summary.observedChanged).toBe(0);
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it('does not replay a write after its original network failure', async () => {
    const failure = Object.assign(new Error('write timed out'), { code: 'NETWORK_ERROR' });
    const fixture = setup({ writeError: failure });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', model: 'qwen-plus' }),
    );
    expect(result.error).toBe(failure);
    expect(result.data.items[0]?.result).toBe('unverified');
    expect(result.data.outcome).toBe('unverified');
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it.each<SwitchInput>([
    { state: 'on', models: ['qwen-plus'] },
    { state: 'on', all: true },
  ])('does not retry an uncertain batch write for scope %j', async (input) => {
    const failure = Object.assign(new Error('batch write timed out'), { code: 'NETWORK_ERROR' });
    const fixture = setup({ writeError: failure });
    const result = await fixture.service.set(await fixture.service.prepare(input));
    expect(result.error).toBe(failure);
    expect(result.data.outcome).toBe('unverified');
    expect(result.data.items[0]?.result).toBe('unverified');
    expect(writes(fixture.requests)).toHaveLength(1);
  });

  it.each(['write', 'refresh'])(
    'preserves an actual %s network failure ahead of unresolved model classification',
    async (stage) => {
      const failure = new CliError({
        code: 'NETWORK_ERROR',
        message: 'Request unavailable',
        exitCode: 3,
      });
      const fixture = setup(
        stage === 'write' ? { writeError: failure } : { refreshError: failure },
      );
      const result = await fixture.service.set(
        await fixture.service.prepare({ state: 'on', models: ['qwen-plus', 'missing'] }),
      );
      expect(result.error).toBe(failure);
      expect(result.data.items.find((item) => item.modelCode === 'missing')?.result).toBe('failed');
      expect(result.data.items.find((item) => item.modelCode === 'qwen-plus')?.result).toBe(
        stage === 'write' ? 'unverified' : 'accepted',
      );
      expect(result.data.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'NETWORK_ERROR' }),
      );
      expect(writes(fixture.requests)).toHaveLength(1);
    },
  );

  it('reports the original refresh failure after an accepted write without retrying', async () => {
    const failure = Object.assign(new Error('refresh unavailable'), { code: 'NETWORK_ERROR' });
    const fixture = setup({ refreshError: failure });
    const result = await fixture.service.set(
      await fixture.service.prepare({ state: 'on', model: 'qwen-plus' }),
    );
    expect(result.error).toBe(failure);
    expect(result.data.items[0]?.result).toBe('accepted');
    expect(result.data.diagnostics.length).toBeGreaterThan(0);
    expect(writes(fixture.requests)).toHaveLength(1);
    expect(
      fixture.requests.filter((request) => request.action === 'ListBailianFreetier'),
    ).toHaveLength(2);
  });

  it.each(['write', 'refresh'])(
    'stops external cancellation during %s without replaying the accepted or uncertain write',
    async (stage) => {
      const controller = new AbortController();
      let templateReads = 0;
      let blockedSignal: AbortSignal | undefined;
      const api = makeBenefitApi(({ action, signal }) => {
        if (action === 'ListBailianFreetier') {
          templateReads += 1;
          if (stage === 'refresh' && templateReads === 2) {
            blockedSignal = signal;
            return new Promise<unknown>(() => {});
          }
          return {
            Success: true,
            Data: [
              template(undefined, undefined, { Safemode: templateReads === 1 ? 'off' : 'on' }),
            ],
          };
        }
        if (action === 'DescribeFqInstance') return page([instance()]);
        if (action === 'SwitchSafemode') {
          if (stage === 'write') {
            blockedSignal = signal;
            return new Promise<unknown>(() => {});
          }
          return { Success: true, Data: true };
        }
        throw new Error(`Unexpected action: ${action}`);
      });
      const quota = new BenefitQuotaService(api.apiClient, async () => EMPTY_METADATA);
      const service = new BenefitSafemodeService(api.apiClient, quota);
      const plan = await service.prepare({
        state: 'on',
        model: 'qwen-plus',
        signal: controller.signal,
      });
      const pending = service.set(plan);
      await vi.waitFor(() => expect(blockedSignal).toBeInstanceOf(AbortSignal));
      controller.abort();
      const result = await pending;
      expect(result.error).toMatchObject({ exitCode: 130 });
      expect(blockedSignal?.aborted).toBe(true);
      expect(writes(api.requests)).toHaveLength(1);
      expect(result.data.beforeObservedAt).toBe(OBSERVED_AT);
      expect(result.data.items[0]?.result).toBe(stage === 'write' ? 'unverified' : 'accepted');
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    },
  );
});
