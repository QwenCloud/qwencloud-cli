import { randomUUID } from 'node:crypto';
import type { ApiClient } from '../api/api-client.js';
import { HttpResponseError, ResponseParseError } from '../api/base-client.js';
import {
  QUOTA_FILTERS,
  type BenefitMetadataLoader,
  type BenefitSnapshot,
  type Guidance,
  type Operation,
  type QuotaGroup,
  type QuotaOptions,
  type QuotaResult,
} from '../types/benefit.js';
import { parseBenefitInstance } from '../api/adapters/benefit-adapter.js';
import { flattenApiModels } from '../api/model-mapper/index.js';
import { site } from '../site.js';
import { CliError, invalidArgError, modelNotFoundError } from '../utils/errors.js';
import {
  abortable,
  benefitError,
  businessResponse,
  checkSignal,
  commodities,
  diagnostic,
  isBusinessRejection,
  object,
  requestBudget,
  string,
} from './benefit/common.js';
import { collectPages, MissingInstanceDetailsError } from './benefit/collector.js';
import { loadBenefitMetadata } from './benefit/metadata.js';
import { queryExactModelSeries } from './models-service.js';
import {
  flagsForInstances,
  isUnfilteredEmptyQuota,
  matchesQuotaStatus,
  quotaForInstances,
} from './benefit/quota-utils.js';

export function orderModelQuotaInstances(snapshot: BenefitSnapshot): BenefitSnapshot['instances'] {
  const ranks = new Map<string, number>();
  snapshot.metadata.sort.forEach((value, index) => {
    const key = value.toLowerCase();
    if (!ranks.has(key)) ranks.set(key, index);
  });
  const rank = (instance: BenefitSnapshot['instances'][number]): number => {
    const code = object(instance.raw.Template)?.Name;
    const key = typeof code === 'string' ? code.trim().toLowerCase() : '';
    return ranks.get(key) ?? Number.MAX_SAFE_INTEGER;
  };
  return [...snapshot.instances].sort((left, right) => rank(left) - rank(right));
}

const INCOMPLETE_PAYMENT_PROGRESS = new Set([
  'BASIC_INFO_UNCOMPLETED',
  'TAX_NUMBER_REQUIRED_UNCOMPLETED',
  'PAYMENT_UNCOMPLETED',
  'NEED_ADD_PAYMENT',
  'NEED_MONEY_OR_CARD',
  'NO_ALIYUN_QUOTA_PAYMENT_METHOD',
  'NO_AVAILABLE_PAYMENT_METHOD',
  'CASH_BOOK_INSUFFICIENT',
]);

const RETRYABLE_INSTANCE_ERRORS = new Set([
  'NETWORK_ERROR',
  'BENEFIT_INVALID_RESPONSE',
  'BENEFIT_INVALID_PAGE',
  'BENEFIT_TOTAL_CHANGED',
  'BENEFIT_EARLY_EMPTY_PAGE',
  'BENEFIT_REPEATED_PAGE',
]);

function canRetryInstanceRead(error: unknown): boolean {
  const code = object(error)?.code;
  return (
    error instanceof MissingInstanceDetailsError ||
    (typeof code === 'string' && RETRYABLE_INSTANCE_ERRORS.has(code)) ||
    error instanceof ResponseParseError ||
    (error instanceof HttpResponseError && error.status >= 500)
  );
}

/** Keep ownership evidence separate from the instances used to determine current eligibility. */
function recordInstanceOwners(
  owners: Map<string, Set<string>>,
  scope: ReadonlySet<string>,
  rows: readonly Record<string, unknown>[],
): void {
  const templates = rows.map(({ Template }) => object(Template));
  if (templates.some((template) => !scope.has(string(template?.Code) ?? ''))) return;
  for (const template of templates) {
    const code = string(template?.Code);
    const model = string(template?.Name);
    if (!code || !model) continue;
    const models = owners.get(code) ?? new Set<string>();
    models.add(model);
    owners.set(code, models);
  }
}

export class BenefitQuotaService {
  constructor(
    private readonly api: ApiClient,
    private readonly metadataLoader: BenefitMetadataLoader = loadBenefitMetadata,
    private readonly commodityCodes: string[] = site.features.benefit.commodityCodes,
  ) {}

  private async paymentInfoComplete(signal?: AbortSignal): Promise<boolean> {
    const timer = requestBudget(signal);
    try {
      checkSignal(timer.signal);
      const raw = businessResponse(
        await abortable(
          this.api.callFlatApi<unknown>({
            product: 'occa-maas-account',
            action: 'FindAccountCompleteProgress',
            gatewayPath: '/data/custom.json',
            params: { RequestId: randomUUID(), LongLang: 'en_US', CommodityCode: '' },
            signal: timer.signal,
          }),
          timer.signal,
        ),
      );
      if (raw.Success !== true)
        throw benefitError('BENEFIT_INVALID_RESPONSE', 'Invalid payment progress response.');
      const dto = raw.ProgressDto;
      if (dto != null && !object(dto))
        throw benefitError('BENEFIT_INVALID_RESPONSE', 'Invalid payment progress details.');
      const progress = object(dto)?.Progress;
      if (progress != null && typeof progress !== 'string')
        throw benefitError('BENEFIT_INVALID_RESPONSE', 'Invalid payment progress value.');
      // The console accepts missing or unrecognized progress on a successful response.
      checkSignal(timer.signal);
      return typeof progress !== 'string' || !INCOMPLETE_PAYMENT_PROGRESS.has(progress);
    } finally {
      timer.dispose();
    }
  }

  async snapshot(signal?: AbortSignal, forModelWrite = false): Promise<Operation<BenefitSnapshot>> {
    const codes = commodities(this.commodityCodes),
      timer = requestBudget(signal);
    const data: BenefitSnapshot = {
      templates: [],
      instances: [],
      metadata: { mapping: {}, sort: [], categories: [] },
      collectionCompleteness: 'complete',
      templateCompleteness: 'complete',
      instanceCompleteness: 'complete',
      diagnostics: [],
      observedAt: new Date().toISOString(),
    };
    let error: unknown | null = null;
    try {
      checkSignal(timer.signal);
      const raw = businessResponse(
        await abortable(
          this.api.callFlatApi<unknown>({
            product: 'freetier',
            action: 'ListBailianFreetier',
            params: { CommodityList: codes },
            signal: timer.signal,
          }),
          timer.signal,
        ),
      );
      if (string(raw.Code ?? raw.code) === 'USER_FREETIER_PENDING')
        throw benefitError(
          'USER_FREETIER_PENDING',
          string(raw.Message ?? raw.message) ??
            'Free model quota is unavailable because this account is blocked by risk controls.',
        );
      if ((raw.Success ?? raw.success) !== true || !Array.isArray(raw.Data ?? raw.data))
        throw benefitError('BENEFIT_INVALID_RESPONSE', 'Invalid template collection.');
      const seen = new Set<string>();
      for (const value of (raw.Data ?? raw.data) as unknown[]) {
        const row = object(value),
          code = string(row?.TemplateCode);
        if (!row || !code) {
          data.templateCompleteness = 'incomplete';
          data.diagnostics.push({
            code: 'TEMPLATE_CODE_MISSING',
            message: 'A template has no code.',
          });
          error ??= benefitError('BENEFIT_INVALID_RESPONSE', 'Some template codes are missing.');
          continue;
        }
        if (seen.has(code)) continue;
        seen.add(code);
        data.templates.push({
          templateCode: code,
          name: string(row.TemplateName),
          modelCode: null,
          status: row.Safemode === 'on' || row.Safemode === 'off' ? row.Safemode : null,
          rawStatus: row.Safemode ?? null,
          supportSafe: typeof row.SupportSafe === 'boolean' ? row.SupportSafe : null,
        });
      }
      const chunks: string[][] = [];
      for (let i = 0; i < data.templates.length; i += 40)
        chunks.push(data.templates.slice(i, i + 40).map((t) => t.templateCode));
      const observedOwners = new Map<string, Set<string>>();
      if (forModelWrite) data.observedTemplateOwners = observedOwners;
      const readShard = async (TemplateCodes: string[]) => {
        const scope = new Set(TemplateCodes);
        const observe = forModelWrite
          ? (rows: readonly Record<string, unknown>[]) =>
              recordInstanceOwners(observedOwners, scope, rows)
          : undefined;
        const read = () =>
          collectPages(
            (page) => {
              checkSignal(timer.signal);
              return abortable(
                this.api.callFlatApi<unknown>({
                  product: 'BssOpenAPI-V3',
                  action: 'DescribeFqInstance',
                  params: { TemplateCodes, PageSize: 80, PageNum: page },
                  signal: timer.signal,
                }),
                timer.signal,
              );
            },
            {
              pageSize: 80,
              checkBusinessCode: true,
              checkInstanceDetails: forModelWrite,
              observeInstancePage: observe,
            },
          );
        const first = await read();
        if (!forModelWrite || timer.signal.aborted || !canRetryInstanceRead(first.error))
          return first;
        return read();
      };
      for (let i = 0; i < chunks.length; i += 3) {
        checkSignal(timer.signal);
        const results = await Promise.allSettled(chunks.slice(i, i + 3).map(readShard));
        for (let j = 0; j < results.length; j++) {
          const result = results[j];
          if (result.status === 'rejected') {
            error ??= result.reason;
            data.collectionCompleteness = 'incomplete';
            data.instanceCompleteness = 'incomplete';
            data.diagnostics.push(diagnostic(result.reason));
            continue;
          }
          const collection = result.value,
            scope = new Set(chunks[i + j]);
          data.diagnostics.push(...collection.diagnostics);
          if (forModelWrite && collection.error instanceof MissingInstanceDetailsError) {
            data.instanceDetailsMissing = true;
          } else {
            error ??= collection.error;
          }
          if (collection.completeness === 'incomplete') {
            data.collectionCompleteness = 'incomplete';
            data.instanceCompleteness = 'incomplete';
          }
          for (const row of collection.rows) {
            const instance = parseBenefitInstance(row);
            if (!scope.has(instance.templateCode)) {
              error ??= benefitError(
                'BENEFIT_INSTANCE_SCOPE_MISMATCH',
                'An instance has a missing or out-of-scope template.',
              );
              data.collectionCompleteness = 'incomplete';
              data.instanceCompleteness = 'incomplete';
              data.diagnostics.push({
                code: 'INSTANCE_SCOPE_MISMATCH',
                message: 'An instance has a missing or out-of-scope template.',
              });
              continue;
            }
            data.instances.push(instance);
          }
        }
      }
      checkSignal(timer.signal);
      if (data.templates.length) {
        try {
          data.metadata = await abortable(this.metadataLoader(timer.signal), timer.signal);
          data.diagnostics.push(...(data.metadata.diagnostics ?? []));
          checkSignal(timer.signal);
        } catch (failure) {
          data.diagnostics.push({ ...diagnostic(failure), code: 'METADATA_UNAVAILABLE' });
          checkSignal(timer.signal);
        }
      }
      for (const template of data.templates) {
        const instances = data.instances.filter(
          (instance) => instance.templateCode === template.templateCode,
        );
        const names = [
          ...new Set(
            instances
              .map((instance) => instance.modelCode)
              .filter((name): name is string => name !== null),
          ),
        ];
        const candidates = Object.entries(data.metadata.mapping)
          .filter(([, code]) => code === template.templateCode)
          .map(([name]) => name);
        template.modelCode =
          names.length === 1
            ? names[0]
            : names.length === 0 && candidates.length === 1
              ? candidates[0]
              : null;
        if (template.modelCode === null)
          data.diagnostics.push({
            code: 'MODEL_UNRESOLVED',
            templateCode: template.templateCode,
            message: 'A template cannot be uniquely associated with a model.',
          });
        if (template.status === null)
          data.diagnostics.push({
            code: 'SAFEMODE_UNKNOWN',
            templateCode: template.templateCode,
            message: 'The current free quota only state is unknown.',
          });
        const category = data.metadata.categories.find((category) =>
          category.models.includes(template.templateCode),
        )?.type;
        for (const instance of instances) {
          instance.modelCode = template.modelCode;
          instance.quota = quotaForInstances([instance], category);
        }
      }
      checkSignal(timer.signal);
    } catch (failure) {
      if (failure instanceof CliError && failure.exitCode === 130) error = failure;
      else error ??= failure;
      data.collectionCompleteness = 'incomplete';
      data.instanceCompleteness = 'incomplete';
      if (!data.templates.length) data.templateCompleteness = 'incomplete';
      data.diagnostics.push(diagnostic(failure));
    } finally {
      timer.dispose();
    }
    if (data.templateCompleteness === 'incomplete') data.collectionCompleteness = 'incomplete';
    return { data, error };
  }

  /** Confirm that every requested code is absent from successful exact catalog queries. */
  async confirmModelAbsence(
    models: readonly string[],
    diagnostics: BenefitSnapshot['diagnostics'],
    signal?: AbortSignal,
  ): Promise<boolean> {
    const timer = requestBudget(signal);
    try {
      for (const model of new Set(models)) {
        checkSignal(timer.signal);
        const response = await abortable(
          queryExactModelSeries(this.api, model, timer.signal),
          timer.signal,
        );
        checkSignal(timer.signal);
        const payload = businessResponse(response);
        const code = string(payload.Code ?? payload.code);
        const message =
          string(payload.Message ?? payload.message) ?? 'The model catalog rejected the request.';
        if (code && isBusinessRejection(code, message)) throw benefitError(code, message);
        const groups = response.Data;
        if (
          [payload.Success, payload.success].some((flag) => flag !== undefined && flag !== true) ||
          !Array.isArray(groups) ||
          groups.some(
            (group) =>
              !Array.isArray(group?.Items) || group.Items.some((item) => !string(item?.Model)),
          )
        ) {
          throw benefitError(
            'MODEL_CATALOG_UNVERIFIED',
            'The model catalog returned an invalid model list.',
          );
        }
        if (flattenApiModels(groups).some((item) => item.Model === model)) return false;
      }
      checkSignal(timer.signal);
      return true;
    } catch (failure) {
      checkSignal(signal);
      if (failure instanceof CliError && failure.exitCode === 130) throw failure;
      diagnostics.push({ ...diagnostic(failure), code: 'MODEL_CATALOG_UNVERIFIED' });
      return false;
    } finally {
      timer.dispose();
    }
  }

  async list(options: QuotaOptions = {}): Promise<Operation<QuotaResult>> {
    if (options.status && !QUOTA_FILTERS.includes(options.status))
      throw invalidArgError('Invalid quota status.');
    const selected = options.models ?? (options.model === undefined ? undefined : [options.model]);
    if (selected?.some((code) => !code || /\s/.test(code)))
      throw invalidArgError('Model must be a non-empty code without whitespace.');
    const codes = selected && new Set(selected);
    const snapshot = await this.snapshot(options.signal),
      source = snapshot.data,
      now = Date.parse(source.observedAt);
    const orderedInstances = orderModelQuotaInstances(source);
    const grouped = new Map<string, typeof source.instances>();
    for (const instance of orderedInstances) {
      const instances = grouped.get(instance.templateCode) ?? [];
      instances.push(instance);
      grouped.set(instance.templateCode, instances);
    }
    const templates = new Map(
      source.templates.map((template) => [template.templateCode, template]),
    );
    const groups: QuotaGroup[] = [];
    for (const [templateCode, instances] of grouped) {
      const template = templates.get(templateCode);
      if (!template) continue;
      if (options.status && !matchesQuotaStatus(instances, options.status, now)) continue;
      const category = source.metadata.categories.find((category) =>
        category.models.includes(templateCode),
      )?.type;
      const quota = quotaForInstances(instances, category),
        flags = flagsForInstances(instances, now);
      const complete =
        template.modelCode !== null &&
        quota.total !== null &&
        instances.every(
          (instance) =>
            instance.instanceName !== null &&
            instance.status !== null &&
            instance.startTime !== null &&
            (instance.endTime !== null || instance.rawEndTime === null),
        );
      if (!complete)
        source.diagnostics.push({
          code: 'QUOTA_FIELD_UNKNOWN',
          templateCode,
          message: 'Some quota fields are missing, conflicting or invalid.',
        });
      groups.push({
        templateCode,
        modelCode: template.modelCode,
        instances,
        quota,
        warningFlags: { expiringSoon: flags.expiringSoon, lowBalance: flags.lowBalance },
        fieldCompleteness: complete ? 'complete' : 'incomplete',
      });
    }
    const items: QuotaGroup[] = [],
      unresolvedItems: QuotaGroup[] = [];
    for (const group of groups) {
      if (codes && group.modelCode === null) unresolvedItems.push(group);
      else if (!codes || (group.modelCode !== null && codes.has(group.modelCode)))
        items.push(group);
    }
    if (
      selected?.length &&
      source.collectionCompleteness === 'complete' &&
      !source.templates.some((t) => t.modelCode === null) &&
      !source.templates.some((t) => t.modelCode !== null && codes?.has(t.modelCode)) &&
      (await this.confirmModelAbsence(selected, source.diagnostics, options.signal))
    )
      throw modelNotFoundError(selected.join(', '));
    const flags = items.map((group) => flagsForInstances(group.instances, now));
    const count = (key: keyof ReturnType<typeof flagsForInstances>) =>
      flags.filter((group) => group[key]).length;
    const riskBlocked = string(object(snapshot.error)?.code)?.includes('USER_FREETIER_PENDING');
    const guidance: Guidance | null = riskBlocked
      ? {
          reason: 'risk_blocked',
          verificationState: 'unknown',
          autoDialogSupported: false,
          action:
            'Free-tier access is blocked by risk controls. Review payment information in the browser and recheck.',
          url: site.features.benefit.paymentUrl,
          recheckCommand: 'qwencloud benefit free-tier',
        }
      : null;
    const data: QuotaResult = {
      items,
      unresolvedItems,
      filters: {
        model: options.model ?? null,
        ...(options.models ? { models: options.models } : {}),
        status: options.status ?? null,
      },
      summary: {
        templateCount: items.length,
        instanceCount: items.reduce((sum, g) => sum + g.instances.length, 0),
        eligible: count('eligible'),
        expired: count('expired'),
        exhausted: count('exhausted'),
        expiringSoon: count('expiringSoon'),
        lowBalance: count('lowBalance'),
        unresolvedFilterGroups: unresolvedItems.length,
      },
      collectionCompleteness: source.collectionCompleteness,
      diagnostics: source.diagnostics,
      guidance,
      isAwaitingQuota:
        snapshot.error || source.templateCompleteness !== 'complete'
          ? null
          : source.templates.length === 0,
      paymentInfoComplete: null,
      observedAt: source.observedAt,
    };
    let error = snapshot.error;
    // Account guidance is independent of rows, filters and pagination; risk takes precedence.
    if (!error) {
      try {
        data.paymentInfoComplete = await this.paymentInfoComplete(options.signal);
        if (!data.paymentInfoComplete)
          data.guidance = {
            reason: 'payment_info_incomplete',
            verificationState: 'incomplete',
            autoDialogSupported: false,
            action: isUnfilteredEmptyQuota(data)
              ? `No free model quota available for this account. Complete your payment information to claim. Link: ${site.features.benefit.paymentUrl}`
              : 'Complete payment information in the browser and recheck.',
            url: site.features.benefit.paymentUrl,
            recheckCommand: 'qwencloud benefit free-tier',
          };
      } catch (failure) {
        data.diagnostics.push({
          ...diagnostic(failure),
          message: `Payment information could not be checked: ${failure instanceof Error ? failure.message : String(failure)}`,
        });
        if (options.signal?.aborted || (failure instanceof CliError && failure.exitCode === 130)) {
          error = failure;
          data.isAwaitingQuota = null;
        }
      }
    }
    return { data, error };
  }
}
