import type { ApiClient } from '../api/api-client.js';
import type {
  BenefitSnapshot,
  BenefitTemplate,
  Operation,
  StatusResult,
  SwitchEligibility,
  SwitchCounts,
  SwitchInput,
  SwitchItem,
  SwitchPlan,
  SwitchResult,
  SwitchTarget,
} from '../types/benefit.js';
import { site } from '../site.js';
import {
  CliError,
  authRequiredError,
  invalidArgError,
  isGatewayAuthenticationError,
  modelNotFoundError,
} from '../utils/errors.js';
import { BenefitQuotaService, orderModelQuotaInstances } from './benefit-quota-service.js';
import {
  abortable,
  benefitError,
  checkSignal,
  commodities,
  diagnostic,
  isBusinessRejection,
  object,
  requestBudget,
  string,
  uniqueSettingResults,
} from './benefit/common.js';

function resolveModelTemplates(
  model: string,
  snapshot: BenefitSnapshot,
): { templates: BenefitTemplate[]; unconfirmedCount: number } {
  const confirmedCodes = new Set(
    snapshot.instances
      .filter((instance) => string(object(instance.raw.Template)?.Name) === model)
      .map((instance) => instance.templateCode),
  );
  if (confirmedCodes.size > 0) {
    const templates = snapshot.templates.filter(
      (template) => confirmedCodes.has(template.templateCode) && template.modelCode === model,
    );
    return { templates, unconfirmedCount: confirmedCodes.size - templates.length };
  }
  const mapped = snapshot.metadata.mapping[model];
  const template = snapshot.templates.find((candidate) => candidate.templateCode === mapped);
  return { templates: template ? [template] : [], unconfirmedCount: 0 };
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function normalized(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : fallback;
}

function statusFailure(snapshot: Operation<BenefitSnapshot>): unknown | null {
  return snapshot.data.templateCompleteness !== 'complete' ||
    (snapshot.error instanceof CliError && snapshot.error.exitCode === 130)
    ? snapshot.error
    : null;
}

/** Assess changing the current switch to its opposite state without a write. */
function switchEligibility(
  template: BenefitTemplate,
  snapshot: BenefitSnapshot,
): SwitchEligibility {
  if (template.supportSafe === false) return { canSwitch: false, switchReason: 'unsupported' };
  if (template.supportSafe !== true) return { canSwitch: null, switchReason: 'support_unknown' };
  if (template.status === null) return { canSwitch: null, switchReason: 'status_unknown' };
  if (snapshot.templateCompleteness !== 'complete')
    return { canSwitch: null, switchReason: 'templates_incomplete' };
  if (template.status === 'on') return { canSwitch: true, switchReason: null };
  if (snapshot.instanceCompleteness !== 'complete')
    return { canSwitch: null, switchReason: 'quota_incomplete' };
  const validQuota = snapshot.instances.some(
    (instance) => instance.templateCode === template.templateCode && instance.rawStatus === 'valid',
  );
  return { canSwitch: validQuota, switchReason: validQuota ? null : 'no_valid_quota' };
}

export class BenefitSafemodeService {
  private readonly applied = new WeakSet<SwitchPlan>();
  constructor(
    private readonly api: ApiClient,
    private readonly quota: BenefitQuotaService,
    private readonly commodityCodes: string[] = site.features.benefit.commodityCodes,
  ) {}

  async status(
    options: { model?: string; signal?: AbortSignal } = {},
  ): Promise<Operation<StatusResult>> {
    if (options.model !== undefined && (!options.model || /\s/.test(options.model)))
      throw invalidArgError('Model must be a non-empty code without whitespace.');
    const snapshot = await this.quota.snapshot(options.signal),
      source = snapshot.data;
    const resolution = options.model ? resolveModelTemplates(options.model, source) : null;
    const matchingTemplates = resolution?.templates ?? source.templates;
    const diagnostics = [...source.diagnostics];
    if (options.model && resolution?.unconfirmedCount) {
      diagnostics.push({
        code: 'MODEL_ASSOCIATION_UNCONFIRMED',
        modelCode: options.model,
        count: resolution.unconfirmedCount,
        message: `Some settings for ${options.model} could not be associated with the model. Results may be incomplete.`,
      });
    }
    const templatesByCode = new Map(
      matchingTemplates.map((template) => [template.templateCode, template]),
    );
    const quotaTemplateCodes = new Set(
      orderModelQuotaInstances(source).map((instance) => instance.templateCode),
    );
    const items = [...quotaTemplateCodes].flatMap((code) => {
      const template = templatesByCode.get(code);
      return template ? [template] : [];
    });
    const error =
      snapshot.error ??
      (options.model &&
      !matchingTemplates.length &&
      source.collectionCompleteness === 'complete' &&
      !source.templates.some((t) => t.modelCode === null || t.modelCode === options.model) &&
      (await this.quota.confirmModelAbsence([options.model], diagnostics, options.signal))
        ? modelNotFoundError(options.model)
        : null);
    return {
      data: {
        items: items.map((template) => ({ ...template, ...switchEligibility(template, source) })),
        summary: {
          models: items.length,
          modelCount: new Set(
            items.flatMap(({ modelCode }) => (modelCode === null ? [] : [modelCode])),
          ).size,
          settingCount: items.length,
          on: items.filter((t) => t.status === 'on').length,
          off: items.filter((t) => t.status === 'off').length,
          unknown: items.filter((t) => t.status === null).length,
        },
        filters: { model: options.model ?? null },
        collectionCompleteness: source.collectionCompleteness,
        diagnostics,
        guidance: null,
        observedAt: source.observedAt,
      },
      error,
    };
  }

  async prepare(input: SwitchInput): Promise<SwitchPlan> {
    if (input.state !== 'on' && input.state !== 'off')
      throw invalidArgError('State must be on or off.');
    const modes =
      Number(input.model !== undefined) +
      Number(input.models !== undefined) +
      Number(input.all === true);
    if (modes !== 1) throw invalidArgError('Select exactly one of --model, --models or --all.');
    const models = input.model !== undefined ? [input.model] : (input.models ?? []);
    if (!input.all && (!models.length || models.some((model) => !model || /\s|,/.test(model))))
      throw invalidArgError('Model codes must be non-empty and contain no whitespace.');
    commodities(this.commodityCodes);
    const snapshot = await this.quota.snapshot(input.signal, !input.all);
    if (statusFailure(snapshot) || snapshot.data.templateCompleteness !== 'complete')
      throw (
        snapshot.error ??
        benefitError('BENEFIT_INCOMPLETE_SCOPE', 'Could not read all requested model settings.')
      );
    if (
      !input.all &&
      snapshot.data.instanceCompleteness !== 'complete' &&
      (snapshot.error || !snapshot.data.instanceDetailsMissing)
    ) {
      const error = snapshot.error;
      const normalized = isGatewayAuthenticationError(error) ? authRequiredError() : error;
      const shape = object(normalized);
      throw new CliError({
        ...(normalized instanceof CliError ? normalized : {}),
        code: string(shape?.code) ?? 'BENEFIT_INCOMPLETE_SCOPE',
        exitCode:
          normalized instanceof CliError ? normalized.exitCode : shape?.exitCode === 3 ? 3 : 1,
        message: [
          'Could not read all free quota instances. No settings were changed.',
          string(shape?.message),
        ]
          .filter(Boolean)
          .join(' '),
      });
    }
    const requestedModels = [...new Set(models)];
    const observedOwners = snapshot.data.observedTemplateOwners;
    const conflictedModels = new Set(
      [...(observedOwners?.values() ?? [])]
        .filter((owners) => owners.size > 1)
        .flatMap((owners) => [...owners]),
    );
    const conflictedSettings = new Set<string>();
    for (const [code, owners] of observedOwners ?? []) {
      if ([...owners].some((owner) => conflictedModels.has(owner))) conflictedSettings.add(code);
    }
    // Neither a partial instance list nor the display mapping can rule out hidden ownership.
    const scopeIncomplete = snapshot.data.instanceDetailsMissing === true;
    const unresolvedModels: string[] = [];
    const targets: SwitchTarget[] = input.all
      ? snapshot.data.templates.map((template) => ({
          modelCode: template.modelCode,
          templateCode: template.templateCode,
          from: template.status,
          error: null,
        }))
      : requestedModels.flatMap((model): SwitchTarget[] => {
          const { templates, unconfirmedCount } = resolveModelTemplates(model, snapshot.data);
          const conflict =
            conflictedModels.has(model) ||
            templates.some(({ templateCode }) => conflictedSettings.has(templateCode));
          if (scopeIncomplete) {
            snapshot.data.diagnostics.push({
              modelCode: model,
              code: 'MODEL_SWITCH_SCOPE_INCOMPLETE',
              message: `Could not verify all settings for ${model}. No settings for this model were submitted.`,
            });
            if (!conflict) {
              return [
                {
                  modelCode: model,
                  templateCode: null,
                  from: null,
                  error: null,
                  skipReason: 'quota_incomplete',
                },
              ];
            }
          }
          if (conflict || unconfirmedCount || !templates.length) {
            unresolvedModels.push(model);
            return [
              {
                modelCode: model,
                templateCode: null,
                from: null,
                error: { code: 'MODEL_UNRESOLVED', message: `Could not resolve model: ${model}.` },
              },
            ];
          }
          return templates.map((template): SwitchTarget => {
            const target = {
              modelCode: model,
              templateCode: template.templateCode,
              from: template.status,
              error: null,
            };
            if (target.from === input.state) return target;
            const { canSwitch, switchReason } = switchEligibility(template, snapshot.data);
            if (canSwitch === true) return target;
            if (input.models) return { ...target, skipReason: switchReason ?? 'status_unknown' };
            return {
              ...target,
              ...(switchReason ? { skipReason: switchReason } : {}),
              error: {
                code: 'BENEFIT_SWITCH_NOT_ALLOWED',
                message:
                  switchReason === 'no_valid_quota'
                    ? 'No valid free quota is available to enable this setting.'
                    : 'The model does not meet the requirements for this free quota only change.',
              },
            };
          });
        });
    const templateCodes = targets
      .filter(
        (target) =>
          !target.error && (input.all || (!target.skipReason && target.from !== input.state)),
      )
      .map((target) => target.templateCode)
      .filter((code): code is string => code !== null);
    return {
      scope: input.all ? 'all' : input.model !== undefined ? 'model' : 'models',
      requestedState: input.state,
      requestedModels,
      templateCodes: [...new Set(templateCodes)],
      unresolvedModels,
      targets,
      before: snapshot.data,
      signal: input.signal,
    };
  }

  async set(plan: SwitchPlan): Promise<Operation<SwitchResult>> {
    if (this.applied.has(plan))
      throw benefitError(
        'BENEFIT_PLAN_ALREADY_APPLIED',
        'This plan has already been applied. Read a new snapshot before retrying.',
      );
    this.applied.add(plan);
    checkSignal(plan.signal);
    const { before, requestedState, scope } = plan;
    const modelSettingCounts = new Map<string | null, number>();
    if (scope !== 'all') {
      for (const { modelCode } of plan.targets) {
        modelSettingCounts.set(modelCode, (modelSettingCounts.get(modelCode) ?? 0) + 1);
      }
    }
    const hasMultipleSettings = (modelCode: string | null) =>
      (modelSettingCounts.get(modelCode) ?? 0) > 1;
    // Aliases share a setting's verification requirements, even when only one name resolves all settings.
    const multiSettingCodes = new Set(
      plan.targets
        .filter(
          ({ modelCode, templateCode }) => templateCode !== null && hasMultipleSettings(modelCode),
        )
        .map(({ templateCode }) => templateCode),
    );
    const batch = scope !== 'model' || multiSettingCodes.size > 0;
    const shouldWrite = scope === 'all' || plan.templateCodes.length > 0;
    const items: SwitchItem[] = plan.targets.map((target) => ({
      ...target,
      to: target.from,
      submitted:
        shouldWrite &&
        (scope === 'all' ||
          (!target.error &&
            !target.skipReason &&
            target.templateCode !== null &&
            plan.templateCodes.includes(target.templateCode) &&
            target.from !== requestedState)),
      switchReason: target.skipReason ?? null,
      result: target.error ? 'failed' : 'unverified',
    }));
    const diagnostics = [...before.diagnostics];
    const localError = items.find((item) => item.error)?.error;
    let error: unknown | null = localError
      ? benefitError(localError.code, localError.message)
      : null;
    const data: SwitchResult = {
      scope,
      requestedState,
      items,
      summary: {
        requestedModels: scope === 'all' ? items.length : plan.requestedModels.length,
        observedChanged: 0,
        unchanged: 0,
        skipped: 0,
        accepted: 0,
        failed: 0,
        unverified: 0,
      },
      serverCounts: null,
      counts: null,
      resultCompleteness: 'complete',
      outcome: 'success',
      diagnostics,
      beforeObservedAt: before.observedAt,
      afterObservedAt: null,
    };
    let acceptance: 'accepted' | 'rejected' | 'unknown' = 'unknown',
      rejection: { code: string; message: string } | null = null;
    const failures = new Map<string, { code: string; message: string }>();
    let batchAttributionIncomplete = false;
    let writeFailure: unknown | null = null;
    if (shouldWrite) {
      const timer = requestBudget(plan.signal);
      try {
        checkSignal(timer.signal);
        const rawResponse = await abortable(
          this.api.callFlatApi<unknown>({
            product: 'freetier',
            action: batch ? 'BatchSwitchSafemode' : 'SwitchSafemode',
            params: !batch
              ? { templateCode: plan.templateCodes[0], safemode: requestedState }
              : {
                  Safemode: requestedState,
                  ...(scope === 'all'
                    ? { CommodityCodeList: commodities(this.commodityCodes) }
                    : { TemplateCodeList: plan.templateCodes }),
                },
            signal: timer.signal,
          }),
          timer.signal,
        );
        checkSignal(timer.signal);
        const raw = object(rawResponse);
        if (!raw)
          throw benefitError('BENEFIT_WRITE_UNVERIFIED', 'The write response must be an object.');
        // The legacy batch wrapper can omit Success, but an explicit null leaves acceptance unknown.
        const success =
          batch && Object.hasOwn(raw, 'Success') ? raw.Success : (raw.Success ?? raw.success);
        const payload = raw.Data ?? raw.data;
        const code = string(raw.Code ?? raw.code);
        const message = string(raw.Message ?? raw.message);
        const codeRejection =
          (batch || (success === undefined && payload === undefined)) &&
          isBusinessRejection(code, message);
        if (
          success === false ||
          (batch ? raw.success === false : payload === false) ||
          codeRejection
        ) {
          acceptance = 'rejected';
          rejection = {
            code: code ?? 'BENEFIT_SERVICE_REJECTED',
            message: message ?? 'The change was rejected by the service.',
          };
          error = benefitError(rejection.code, rejection.message);
        } else if (
          !batch
            ? success === true && payload === true
            : (success === true ||
                (!Object.hasOwn(raw, 'Success') && !Object.hasOwn(raw, 'success'))) &&
              (payload == null || Array.isArray(payload))
        )
          acceptance = 'accepted';
        if (batch) {
          if (acceptance !== 'rejected' && payload != null && !Array.isArray(payload))
            throw benefitError('BENEFIT_WRITE_UNVERIFIED', 'The batch failure list is invalid.');
          const rows = Array.isArray(payload) ? payload : [],
            other = object(raw.Other ?? raw.other) ?? {};
          const values = {
            success: other.success ?? other.Success,
            failed: other.failed ?? other.Failed,
            ignore: other.ignore ?? other.Ignore,
          };
          const serverCounts: SwitchCounts = {
            success: integer(values.success),
            failed: integer(values.failed),
            ignore: integer(values.ignore),
          };
          const failed = Math.max(normalized(values.failed, rows.length), rows.length);
          data.serverCounts = serverCounts;
          if (acceptance === 'accepted') {
            // Request-based estimates require an accepted batch receipt.
            const ignore = normalized(values.ignore, 0);
            const requestedCount =
              scope === 'all' ? this.commodityCodes.length : plan.templateCodes.length;
            data.counts = {
              success: normalized(values.success, Math.max(0, requestedCount - failed - ignore)),
              failed,
              ignore,
            };
            if (
              Object.values(serverCounts).some((count) => count === null) ||
              serverCounts.failed !== failed
            )
              diagnostics.push({
                code: 'COUNTS_NORMALIZED',
                message:
                  'Counts use compatibility normalization or request-based fallback; serverCounts retain unknown values.',
              });
          }
          let matchedFailureRows = 0;
          for (const value of rows) {
            const row = object(value) ?? {},
              templateCode = string(row.TemplateCode ?? row.templateCode);
            const failure = {
              code:
                string(row.ErrorCode ?? row.errorCode ?? row.Code) ?? 'BENEFIT_SERVICE_REJECTED',
              message:
                string(row.ErrorMessage ?? row.errorMessage ?? row.Message) ??
                'The change was rejected by the service.',
            };
            if (templateCode && plan.templateCodes.includes(templateCode)) {
              matchedFailureRows++;
              failures.set(templateCode, failure);
            } else {
              items.push({
                modelCode: null,
                templateCode,
                from: null,
                to: null,
                submitted: false,
                switchReason: null,
                error: failure,
                result: 'failed',
              });
              diagnostics.push({
                code: 'UNASSOCIATED_FAILURE',
                message: failure.message,
                ...(templateCode ? { templateCode } : {}),
              });
              batchAttributionIncomplete = true;
              data.resultCompleteness = 'incomplete';
            }
          }
          // Multiple rows for one submitted template cover only one failure in a selected batch.
          const coveredFailures =
            scope !== 'all' ? rows.length - matchedFailureRows + failures.size : rows.length;
          const missingFailureDetails = (serverCounts.failed ?? 0) - coveredFailures;
          if (missingFailureDetails > 0) {
            diagnostics.push({
              code: 'BATCH_FAILURE_DETAILS_INCOMPLETE',
              message: 'The service reported failed changes without returning all failure details.',
              count: missingFailureDetails,
            });
            batchAttributionIncomplete = true;
            data.resultCompleteness = 'incomplete';
          }
          if ((failed > 0 || rows.length) && acceptance !== 'rejected')
            error = benefitError(
              'BENEFIT_PARTIAL_FAILURE',
              'The service reported failed changes. Inspect the failure list and count.',
            );
        }
        if (acceptance === 'unknown')
          throw benefitError(
            'BENEFIT_WRITE_UNVERIFIED',
            'The write response could not be verified.',
          );
      } catch (failure) {
        writeFailure = failure;
        acceptance = acceptance === 'rejected' ? 'rejected' : 'unknown';
        if (acceptance !== 'rejected') error = failure;
        diagnostics.push(diagnostic(failure));
        diagnostics.push({ ...diagnostic(failure), code: 'WRITE_UNVERIFIED' });
        data.resultCompleteness = 'incomplete';
      } finally {
        timer.dispose();
      }
      // Never repeat a write. Observation is a separate, fresh read even after an ambiguous response.
      const after = await this.quota.snapshot(plan.signal);
      data.afterObservedAt = after.data.observedAt;
      diagnostics.push(...after.data.diagnostics);
      if (
        statusFailure(after) &&
        ((!writeFailure && acceptance !== 'rejected') ||
          (after.error instanceof CliError && after.error.exitCode === 130))
      )
        error = after.error;
      if (statusFailure(after) || after.data.templateCompleteness !== 'complete')
        data.resultCompleteness = 'incomplete';
      for (const item of items) {
        if (!item.submitted) continue;
        const template = after.data.templates.find((t) => t.templateCode === item.templateCode);
        item.to = template?.status ?? null;
        if (template) item.switchReason = switchEligibility(template, after.data).switchReason;
      }
    }
    for (const item of items) {
      if (item.submitted)
        item.error ??= item.templateCode
          ? (failures.get(item.templateCode) ?? rejection)
          : rejection;
      if (item.error) item.result = 'failed';
      else if (!item.submitted && item.skipReason) item.result = 'skipped';
      else if (!item.submitted) {
        item.to = item.from;
        item.result = 'unchanged';
      } else if (acceptance === 'unknown') item.result = 'unverified';
      else if (item.to === requestedState)
        item.result = item.from === requestedState ? 'unchanged' : 'observed_target';
      else item.result = batchAttributionIncomplete ? 'unverified' : 'accepted';
    }
    for (const item of uniqueSettingResults(items, scope)) {
      if (item.result === 'observed_target' && item.from !== null && item.from !== item.to)
        data.summary.observedChanged++;
      if (item.result !== 'observed_target') data.summary[item.result]++;
    }
    const hasMissingDetails = plan.before.instanceDetailsMissing === true;
    const skippedForMissingDetails = (item: SwitchItem) =>
      hasMissingDetails && item.result === 'skipped' && item.skipReason === 'quota_incomplete';
    if (hasMissingDetails) data.resultCompleteness = 'incomplete';
    const eligibilityUnknown = items.some(
      (item) =>
        item.result === 'skipped' &&
        item.skipReason !== 'unsupported' &&
        item.skipReason !== 'no_valid_quota' &&
        !skippedForMissingDetails(item),
    );
    if (eligibilityUnknown) {
      error ??= benefitError(
        'BENEFIT_INCOMPLETE_SCOPE',
        'Some model switch eligibility could not be verified. Those models were not submitted.',
      );
      data.resultCompleteness = 'incomplete';
    }
    // An accepted write with no readback must not be masked by another model already at target.
    const missingReadback = (item: SwitchItem) =>
      scope === 'models' && item.submitted && item.result === 'accepted' && item.to === null;
    const hasMissingReadback = items.some(missingReadback);
    const incompleteChange =
      hasMissingReadback ||
      items.some(
        ({ templateCode, result }) =>
          multiSettingCodes.has(templateCode) && (result === 'accepted' || result === 'unverified'),
      );
    if (hasMissingReadback) data.resultCompleteness = 'incomplete';
    if (incompleteChange)
      error ??= benefitError(
        'BENEFIT_WRITE_UNVERIFIED',
        'Some requested settings could not be confirmed at the target state.',
      );
    if (
      acceptance === 'rejected' ||
      data.summary.failed ||
      (data.counts?.failed ?? data.serverCounts?.failed ?? 0) > 0
    ) {
      const partial =
        (scope === 'all' && acceptance === 'accepted' && (data.serverCounts?.success ?? 0) > 0) ||
        items.some(
          (item) =>
            item.result === 'observed_target' ||
            item.result === 'unchanged' ||
            (item.result === 'accepted' &&
              !missingReadback(item) &&
              !multiSettingCodes.has(item.templateCode)),
        );
      data.outcome = partial ? 'partial_failure' : 'failed';
    } else if ((incompleteChange || eligibilityUnknown) && data.summary.observedChanged > 0) {
      data.outcome = 'partial_failure';
    } else if (data.summary.unverified || error) data.outcome = 'unverified';
    return { data, error };
  }
}
