/** Combine independent workspace and personal consumption sources. */
import { RequestTimeoutError } from '../../api/base-client.js';
import type { ApiClient, CallEnvelopeApiOptions } from '../../api/api-client.js';
import type {
  UsageConsumptionSummaryOptions,
  UsageConsumptionSummaryResponse,
  UsageDownloadReader,
  IndividualUsageRange,
  ConsumptionSummarySource,
  UsageWorkspaceIdentity,
} from '../../types/usage-consumption.js';
import { API_TOKENPLAN_SOLO_SUBSCRIPTION } from '../../types/api-routes.js';
import { parseSoloSubscription } from '../../api/parsers/solo-subscription.js';
import { site } from '../../site.js';
import { benefitNote } from '../../utils/benefit-note.js';
import { parseUsageWorkspaceId, resolveIndividualUsageRange } from '../../utils/usage-query.js';
import { UsageTelemetryService } from './telemetry.js';
import { usageDownloadReader, readUsageSeries } from './series.js';
import { buildIndividualSeries, individualHistoryStep } from './individual.js';
import {
  consumptionWorkspaceScope,
  resolveUsageWorkspace,
  USAGE_REGION,
  UsageWorkspaceError,
  WORKSPACE_LIST_HINT,
} from './workspace.js';

const SUMMARY_TIMEOUT_MS = 30_000;
const MONITOR_API = 'zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss';

export class UsageConsumptionSummaryService {
  constructor(
    private readonly apiClient: Pick<ApiClient, 'callEnvelopeApi' | 'callCsDataApi'>,
    private readonly reader: UsageDownloadReader = usageDownloadReader,
  ) {}

  private source(
    range: UsageConsumptionSummaryOptions['range'],
    kind: ConsumptionSummarySource['scope']['kind'],
    identity?: UsageWorkspaceIdentity,
  ): ConsumptionSummarySource {
    return {
      period: { from: range.from, to: range.to, timezone: range.timezone },
      scope: {
        kind,
        region: USAGE_REGION,
        id: identity?.id ?? null,
        ...(identity?.name ? { name: identity.name } : {}),
        ...(identity?.source ? { source: identity.source } : {}),
      },
      as_of: null,
      data_status: 'unavailable',
      collection_status: 'unavailable',
      warnings: [],
    };
  }

  private async individual(
    range: IndividualUsageRange,
    signal?: AbortSignal,
  ): Promise<UsageConsumptionSummaryResponse['token_plan_usage']> {
    const subscription = await this.apiClient
      .callCsDataApi({
        api: API_TOKENPLAN_SOLO_SUBSCRIPTION,
        data: { commodityCode: site.features.tokenPlanCommodityCodes.soloBuy },
        parse: parseSoloSubscription,
        ...(signal ? { signal } : {}),
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        return undefined;
      });
    signal?.throwIfAborted();
    const source = {
      ...this.source(range, 'individual', { id: subscription?.subscription?.instanceCode ?? null }),
      granularity: range.granularity,
      stepSeconds: range.stepSeconds,
      collection_status: 'complete' as const,
    };
    if (subscription?.status === 'none')
      return { ...source, data_status: 'not_subscribed', rows: [] };
    const step = individualHistoryStep(range);
    const monitor = await this.apiClient.callEnvelopeApi({
      api: MONITOR_API,
      data: {
        productMode: 'TokenPlanPersonal',
        startTime: range.startTime,
        endTime: range.endTime,
        step,
        metricFilters: [{ aggMethod: 'sum', metricName: 'model_usage' }],
      },
      responseMode: 'telemetry',
      ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    const series = await readUsageSeries(monitor, this.reader, signal);
    return { ...source, ...buildIndividualSeries(series, range, step) };
  }

  private async collectSources(
    options: UsageConsumptionSummaryOptions,
    personalRange: IndividualUsageRange,
  ) {
    const workspaceId = parseUsageWorkspaceId(options.workspaceId);
    const controller = new AbortController();
    const paygController = new AbortController();
    const { signal } = controller;
    const stop = (reason: unknown) => {
      controller.abort(reason);
      paygController.abort(reason);
    };
    const cancel = () => stop(options.signal?.reason);
    options.signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => {
      stop(new RequestTimeoutError(SUMMARY_TIMEOUT_MS, 'usage summary'));
    }, SUMMARY_TIMEOUT_MS);
    const stopped = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    try {
      let paygScope: UsageWorkspaceIdentity | undefined;
      // Bound each read separately so the optional mapping can fall back without
      // discarding completed statistics. Keep its cache local to this deadline.
      const telemetry = new UsageTelemetryService({
        callEnvelopeApi: <T>(input: CallEnvelopeApiOptions) =>
          Promise.race([this.apiClient.callEnvelopeApi<T>(input), stopped]),
      });
      const workspaceUsage = Promise.race([
        resolveUsageWorkspace(this.apiClient, workspaceId, signal),
        stopped,
      ]).then((workspace) => {
        signal.throwIfAborted();
        paygScope = consumptionWorkspaceScope(workspace);
        return telemetry.getPaygTotal(options.range, undefined, paygController.signal, workspace);
      });
      const [payg, personal] = await Promise.allSettled([
        workspaceUsage.catch((error: unknown) => {
          // A failed statistic makes only its parallel mapping request redundant.
          paygController.abort();
          throw error;
        }),
        Promise.race([this.individual(personalRange, signal), stopped]),
      ]);
      return { payg, personal, paygScope };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
    }
  }

  /** Query both sources within a shared deadline and retain any completed result. */
  async getSummary(
    options: UsageConsumptionSummaryOptions,
  ): Promise<UsageConsumptionSummaryResponse> {
    const personalRange = resolveIndividualUsageRange(options.range, options.calendarRange);
    options.signal?.throwIfAborted();
    const { payg, personal, paygScope } = await this.collectSources(options, personalRange);
    options.signal?.throwIfAborted();
    for (const item of [payg, personal])
      if (
        item.status === 'rejected' &&
        item.reason instanceof Error &&
        item.reason.name === 'AbortError'
      )
        throw item.reason;
    if (payg.status === 'rejected' && personal.status === 'rejected') throw payg.reason;
    const workspaceError =
      payg.status === 'rejected' && payg.reason instanceof UsageWorkspaceError
        ? payg.reason
        : undefined;
    const paygSource: UsageConsumptionSummaryResponse['pay_as_you_go'] =
      payg.status === 'fulfilled'
        ? {
            ...this.source(options.range, 'workspace', payg.value.scope),
            usage: payg.value.usage,
            raw_usage: payg.value.raw_usage,
            ...(payg.value.request_count === undefined
              ? {}
              : { request_count: payg.value.request_count }),
            ...payg.value.meta,
          }
        : {
            ...this.source(options.range, 'workspace', workspaceError ? undefined : paygScope),
            usage: [],
            raw_usage: [],
            ...(workspaceError?.missingWorkspaceId
              ? { missingWorkspaceId: workspaceError.missingWorkspaceId }
              : {}),
            // A failed lookup has no scope yet. Avoid blaming the directory for later failures.
            warnings: [
              payg.reason instanceof RequestTimeoutError
                ? 'PAYG consumption query timed out.'
                : paygScope && !workspaceError
                  ? 'PAYG consumption query failed.'
                  : 'PAYG: ' + (workspaceError?.message ?? WORKSPACE_LIST_HINT),
            ],
          };
    const personalSource: UsageConsumptionSummaryResponse['token_plan_usage'] =
      personal.status === 'fulfilled'
        ? personal.value
        : {
            ...this.source(personalRange, 'individual'),
            granularity: personalRange.granularity,
            stepSeconds: personalRange.stepSeconds,
            rows: [],
            warnings: [
              personal.reason instanceof RequestTimeoutError
                ? 'Personal Token Plan consumption query timed out.'
                : 'Personal Token Plan consumption query failed.',
            ],
          };
    const failed = payg.status === 'rejected' || personal.status === 'rejected';
    const empty =
      paygSource.data_status === 'empty' &&
      (personalSource.data_status === 'empty' || personalSource.data_status === 'not_subscribed');
    return {
      period: paygSource.period,
      pay_as_you_go: paygSource,
      token_plan_usage: personalSource,
      meta: {
        as_of: null,
        data_status:
          failed || paygSource.data_status === 'partial' || personalSource.data_status === 'partial'
            ? 'partial'
            : empty
              ? 'empty'
              : 'complete',
        collection_status: failed ? 'partial' : 'complete',
        warnings: [...paygSource.warnings, ...personalSource.warnings],
      },
      note: benefitNote(),
    };
  }
}
