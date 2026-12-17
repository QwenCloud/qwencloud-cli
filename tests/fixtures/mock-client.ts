import type {
  UsageConsumptionLogsOptions,
  UsageConsumptionLogsResponse,
  UsageConsumptionSummaryOptions,
  UsageConsumptionSummaryResponse,
  UsagePaygOptions,
  UsagePaygResponse,
  UsageConsumptionBreakdownOptions,
  UsageConsumptionBreakdownResponse,
} from '../../src/types/usage-consumption.js';
import type {
  ApiClient,
  ListModelsOptions,
  UsageSummaryOptions,
  UsageBreakdownOptions,
} from '../../src/api/client.js';
import type { ModelsListResponse, ModelDetail, Model } from '../../src/types/model.js';
import type { UsageSummaryResponse, UsageBreakdownResponse } from '../../src/types/usage.js';
import type { AuthStatus } from '../../src/types/auth.js';
import { mockModels as mockModelsRaw } from './mock-data/models.js';
import {
  mockUsageSummary as mockUsageSummaryRaw,
  mockBreakdownDaily as mockBreakdownDailyRaw,
  mockBreakdownMonthly as mockBreakdownMonthlyRaw,
  mockBreakdownQuarterly as mockBreakdownQuarterlyRaw,
  mockBreakdownCodingPlan as mockBreakdownCodingPlanRaw,
} from './mock-data/usage.js';
const mockModels = mockModelsRaw as any[];
const mockUsageSummary = mockUsageSummaryRaw as any;
const mockBreakdownDaily = mockBreakdownDailyRaw as any;
const mockBreakdownMonthly = mockBreakdownMonthlyRaw as any;
const mockBreakdownQuarterly = mockBreakdownQuarterlyRaw as any;
const mockBreakdownCodingPlan = mockBreakdownCodingPlanRaw as any;
import { mockAuthStatus } from './mock-data/auth.js';
import { makeMockApiClient } from '../helpers/api-client.js';

/** Mock API client for development and testing. */
export class MockApiClient implements ApiClient {
  private readonly fallback = makeMockApiClient();
  benefitQuotaService = this.fallback.benefitQuotaService;
  benefitSafemodeService = this.fallback.benefitSafemodeService;
  benefitCouponService = this.fallback.benefitCouponService;
  workspaceService = this.fallback.workspaceService;
  billingService = this.fallback.billingService;
  subscriptionService = this.fallback.subscriptionService;
  subscriptionTokenPlanService = this.fallback.subscriptionTokenPlanService;
  tokenPlanListService = this.fallback.tokenPlanListService;
  tokenPlanAddonsService = this.fallback.tokenPlanAddonsService;
  docsService = this.fallback.docsService;
  supportService = this.fallback.supportService;
  getUsageLogs = this.fallback.getUsageLogs;
  searchDocs = this.fallback.searchDocs;
  fetchDocContent = this.fallback.fetchDocContent;
  loadDocsIndex = this.fallback.loadDocsIndex;
  resolveDocPath = this.fallback.resolveDocPath;
  loginInit = this.fallback.loginInit;
  loginPoll = this.fallback.loginPoll;
  listWorkspaces = this.fallback.listWorkspaces;
  getWorkspaceLimit = this.fallback.getWorkspaceLimit;
  getUsageLimit = this.fallback.getUsageLimit;
  getConsumeBreakdown = this.fallback.getConsumeBreakdown;
  getConsumeBreakdownByPeriods = this.fallback.getConsumeBreakdownByPeriods;
  getSettleBillSummary = this.fallback.getSettleBillSummary;
  getPaymentMethods = this.fallback.getPaymentMethods;
  getBillingOverview = this.fallback.getBillingOverview;
  getBillingTotalDue = this.fallback.getBillingTotalDue;
  getBillingPaygBreakdown = this.fallback.getBillingPaygBreakdown;
  getSubscriptionStatus = this.fallback.getSubscriptionStatus;
  listSubscriptionOrders = this.fallback.listSubscriptionOrders;

  async listModels(options?: ListModelsOptions): Promise<ModelsListResponse> {
    let models = mockModels.map(toListModel);

    // Filter by input modality
    if (options?.input) {
      const input = options.input.toLowerCase();
      models = models.filter((m) => m.modality.input.includes(input as any));
    }

    // Filter by output modality
    if (options?.output) {
      const output = options.output.toLowerCase();
      models = models.filter((m) => m.modality.output.includes(output as any));
    }

    return { models, total: models.length };
  }

  async getModel(id: string): Promise<ModelDetail> {
    const model = mockModels.find((m) => m.id === id);
    if (!model) {
      throw new Error(`Model '${id}' not found.`);
    }
    return model;
  }

  async getModels(ids: string[]): Promise<(ModelDetail | null)[]> {
    return ids.map((id) => {
      const model = mockModels.find((m) => m.id === id);
      return model ?? null;
    });
  }

  async fetchQuotasForModels(models: Model[]): Promise<Model[]> {
    // Mock client: return models as-is (no real quota API)
    return models;
  }

  async searchModels(keyword: string): Promise<ModelsListResponse> {
    const kw = keyword.toLowerCase();
    const matched = mockModels.filter((m: any) => {
      // Search across id, description, tags, modality values
      if (m.id.toLowerCase().includes(kw)) return true;
      if (m.description.toLowerCase().includes(kw)) return true;
      if (m.tags.some((t: any) => t.toLowerCase().includes(kw))) return true;
      if (m.modality.input.some((v: any) => v.toLowerCase().includes(kw))) return true;
      if (m.modality.output.some((v: any) => v.toLowerCase().includes(kw))) return true;
      return false;
    });

    const models = matched.map(toListModel);
    return { models, total: models.length };
  }

  async getUsagePayg(options: UsagePaygOptions): Promise<UsagePaygResponse> {
    const period = {
      from: options.range.from,
      to: options.range.to,
      timezone: options.range.timezone,
    };
    const scope = { type: 'workspace' as const, id: 'ws-default' };
    const meta = {
      as_of: null,
      data_status: 'empty' as const,
      collection_status: 'complete' as const,
      warnings: [],
    };
    return {
      period,
      filters: {
        models: options.models ?? [],
        sortField: options.sortField ?? 'callCount',
        sortOrder: options.sortOrder ?? 'desc',
      },
      models: [],
      total: { period, scope, usage: [], raw_usage: [], meta },
      totalCount: 0,
      page: options.page ?? 1,
      pageSize: options.pageSize ?? 10,
      maxResults: options.pageSize ?? 10,
      hasMore: false,
      meta,
    };
  }
  async getUsageConsumptionBreakdown(
    options: UsageConsumptionBreakdownOptions,
  ): Promise<UsageConsumptionBreakdownResponse> {
    const data = await this.getUsagePayg({ range: options.range });
    return {
      period: data.period,
      scope: data.total.scope,
      model_id: options.model,
      granularity: options.granularity ?? 'day',
      stepSeconds:
        options.granularity === 'minute' ? 60 : options.granularity === 'hour' ? 3600 : 86400,
      rows: [],
      total: data.total,
      meta: data.meta,
    };
  }

  async getUsageConsumptionSummary(
    options: UsageConsumptionSummaryOptions,
  ): Promise<UsageConsumptionSummaryResponse> {
    const data = await this.getUsagePayg({ range: options.range });
    return {
      period: data.period,
      pay_as_you_go: {
        ...data.total.meta,
        period: data.period,
        scope: { kind: 'workspace', region: 'ap-southeast-1', id: 'ws-default' },
        usage: data.total.usage,
        raw_usage: data.total.raw_usage,
      },
      token_plan_usage: {
        ...data.meta,
        period: data.period,
        scope: { kind: 'individual', region: 'ap-southeast-1', id: null },
        granularity: 'day',
        stepSeconds: 86400,
        rows: [],
      },
      meta: data.meta,
      note: 'For free quota use qwencloud benefit free-tier.',
    };
  }

  async getUsageConsumptionLogs(
    options: UsageConsumptionLogsOptions,
  ): Promise<UsageConsumptionLogsResponse> {
    const data = await this.getUsagePayg({ range: options.range });
    return {
      period: data.period,
      scope: { kind: 'workspace', region: 'ap-southeast-1', id: 'ws-default' },
      filters: {
        models: options.models ?? [],
        statusCodeTypes: [],
        requestId: options.requestId ?? null,
      },
      totalCount: 0,
      page: options.page ?? 1,
      pageSize: options.pageSize ?? 10,
      hasMore: false,
      items: [],
      meta: data.meta,
    };
  }

  async getUsageSummary(_options?: UsageSummaryOptions): Promise<UsageSummaryResponse> {
    // Adjust period based on options if provided, otherwise return default mock
    const summary = { ...mockUsageSummary };
    if (_options?.from || _options?.to) {
      summary.period = {
        from: _options.from ?? mockUsageSummary.period.from,
        to: _options.to ?? mockUsageSummary.period.to,
      };
    }
    return summary;
  }

  async getUsageBreakdown(options: UsageBreakdownOptions): Promise<UsageBreakdownResponse> {
    const granularity = options.granularity ?? 'day';

    // Return Coding Plan breakdown for known Coding Plan models
    const codingPlanModels = mockUsageSummary.coding_plan.included_models ?? [];
    if (codingPlanModels.includes(options.model)) {
      return { ...mockBreakdownCodingPlan, model_id: options.model, granularity };
    }

    // Select appropriate breakdown based on granularity
    switch (granularity) {
      case 'quarter':
        return { ...mockBreakdownQuarterly, model_id: options.model };
      case 'month':
        return { ...mockBreakdownMonthly, model_id: options.model };
      case 'day':
      default:
        return { ...mockBreakdownDaily, model_id: options.model };
    }
  }

  async getAuthStatus(): Promise<AuthStatus> {
    return { ...mockAuthStatus, server_verified: true };
  }

  async revokeSession(): Promise<boolean> {
    return true;
  }

  async ping(): Promise<{ latency: number; reachable: boolean; hostname: string }> {
    return { latency: 42, reachable: true, hostname: 'mock.qwencloud.com' };
  }

  async checkVersion(): Promise<{ current: string; latest: string; update_available: boolean }> {
    return { current: '1.0.0', latest: '1.0.0', update_available: false };
  }
}

/** Strip detail fields to produce a Model list item */
function toListModel(detail: ModelDetail): Model {
  return {
    id: detail.id,
    modality: detail.modality,
    can_try: detail.can_try,
    free_tier: detail.free_tier,
  };
}
