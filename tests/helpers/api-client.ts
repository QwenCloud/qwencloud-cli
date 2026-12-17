/**
 * Mock ApiClient factory for command-layer tests.
 *
 * All methods default to an "everything is fine, but empty" response so each
 * test only has to override the bits it cares about. Callers typically do:
 *
 *   const client = makeMockApiClient({
 *     listModels: async () => ({ models: [{ id: 'qwen3.6-plus', ... }], total: 1 }),
 *   });
 */
import type { BenefitQuotaService } from '../../src/services/benefit-quota-service.js';
import type { BenefitSafemodeService } from '../../src/services/benefit-safemode-service.js';
import type { BenefitCouponService } from '../../src/services/benefit-coupon-service.js';
import type { ApiClient } from '../../src/api/client.js';
import type { Model } from '../../src/types/model.js';
import type { WorkspaceService } from '../../src/services/workspace-service.js';
import type { BillingService } from '../../src/services/billing-service.js';
import type { SubscriptionService } from '../../src/services/subscription-service.js';
import type { SubscriptionTokenPlanService } from '../../src/services/subscription-tokenplan-service.js';
import type { TokenPlanListService } from '../../src/services/tokenplan-list-service.js';
import type { TokenPlanAddonsService } from '../../src/services/tokenplan-addons-service.js';
import type { DocsService, DocsSearchOptions } from '../../src/services/docs-service.js';
import type { SupportService } from '../../src/services/support-service.js';
import type { DocContentResult } from '../../src/types/docs.js';

export function makeMockApiClient(overrides: Partial<ApiClient> = {}): ApiClient {
  const emptyWorkspaces = { items: [], total: 0, limit: 0 };
  const emptyWorkspaceLimit = { current: 0, max: 0 };

  const workspaceServiceStub = {
    list: async () => emptyWorkspaces,
    limit: async () => emptyWorkspaceLimit,
  } as unknown as WorkspaceService;
  const billingServiceStub = {} as unknown as BillingService;
  const subscriptionServiceStub = {} as unknown as SubscriptionService;
  const subscriptionTokenPlanServiceStub = {} as unknown as SubscriptionTokenPlanService;
  const tokenPlanListServiceStub = {} as unknown as TokenPlanListService;
  const docsServiceStub = {} as unknown as DocsService;
  const supportServiceStub = {} as unknown as SupportService;

  const emptyUsageLimit = {
    threshold: '0',
    receivers: [] as string[],
    notify: false,
    currency: 'USD',
  };
  const emptyConsumeBreakdown = { rows: [], truncated: 0, currency: 'USD' };
  const emptySettleBillSummary = {
    cycles: [],
    total: {
      pretaxAmount: '0',
      paymentAmount: '0',
      cashAmount: '0',
      voucherAmount: '0',
      couponAmount: '0',
      promotionAmount: '0',
    },
    currency: 'USD',
  };
  const emptySubscriptionStatus = { sections: [], diagnostics: [] };
  const emptySubscriptionOrders = {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize: 10,
    diagnostics: [],
    currency: 'USD',
  };

  const defaults: ApiClient = {
    benefitQuotaService: {} as unknown as BenefitQuotaService,
    benefitSafemodeService: {} as unknown as BenefitSafemodeService,
    benefitCouponService: {} as unknown as BenefitCouponService,
    listModels: async () => ({ models: [], total: 0 }),
    getModel: async (id: string) => {
      throw new Error(`Model '${id}' not found`);
    },
    getModels: async () => [],
    searchModels: async () => ({ models: [], total: 0 }),
    fetchQuotasForModels: async (models) => models,

    getUsagePayg: async (opts) => ({
      period: { from: opts.range.from, to: opts.range.to, timezone: opts.range.timezone },
      filters: {
        models: opts.models ?? [],
        sortField: opts.sortField ?? 'callCount',
        sortOrder: opts.sortOrder ?? 'desc',
      },
      models: [],
      total: {
        period: { from: opts.range.from, to: opts.range.to, timezone: opts.range.timezone },
        scope: { type: 'workspace', id: 'ws-default' },
        usage: [],
        raw_usage: [],
        meta: { as_of: null, data_status: 'empty', collection_status: 'complete', warnings: [] },
      },
      totalCount: 0,
      page: opts.page ?? 1,
      pageSize: opts.pageSize ?? 20,
      maxResults: opts.pageSize ?? 20,
      hasMore: false,
      meta: { as_of: null, data_status: 'empty', collection_status: 'complete', warnings: [] },
    }),
    getUsageConsumptionBreakdown: async (options) => {
      const period = {
        from: options.range.from,
        to: options.range.to,
        timezone: options.range.timezone,
      };
      const meta = {
        as_of: null,
        data_status: 'empty' as const,
        collection_status: 'complete' as const,
        warnings: [],
      };
      const scope = { type: 'workspace' as const, id: 'ws-default' };
      return {
        period,
        scope,
        model_id: options.model,
        granularity: options.granularity ?? 'day',
        stepSeconds:
          options.granularity === 'minute' ? 60 : options.granularity === 'hour' ? 3600 : 86400,
        rows: [],
        total: { period, scope, usage: [], raw_usage: [], meta },
        meta,
      };
    },
    getUsageConsumptionSummary: async (options) => {
      const period = {
        from: options.range.from,
        to: options.range.to,
        timezone: options.range.timezone,
      };
      const meta = {
        as_of: null,
        data_status: 'empty' as const,
        collection_status: 'complete' as const,
        warnings: [],
      };
      return {
        period,
        pay_as_you_go: {
          ...meta,
          period,
          scope: { kind: 'workspace', region: 'ap-southeast-1', id: 'ws-default' },
          usage: [],
          raw_usage: [],
        },
        token_plan_usage: {
          ...meta,
          period,
          scope: { kind: 'individual', region: 'ap-southeast-1', id: null },
          granularity: 'day',
          stepSeconds: 86400,
          rows: [],
        },
        meta,
        note: 'For free quota use qwencloud benefit free-tier.',
      };
    },
    getUsageSummary: async () => ({
      period: { from: '2026-04-01', to: '2026-04-20' },
      free_tier: [],
      coding_plan: { subscribed: false },
      token_plan: { subscribed: false },
      pay_as_you_go: { models: [], total: { cost: 0, currency: 'USD' } },
    }),
    getUsageBreakdown: async (opts) => ({
      model_id: opts.model,
      period: { from: '2026-04-01', to: '2026-04-20' },
      granularity: opts.granularity ?? 'day',
      rows: [],
      total: { cost: 0, currency: 'USD' },
    }),
    getUsageConsumptionLogs: async (options) => ({
      period: { from: options.range.from, to: options.range.to, timezone: options.range.timezone },
      scope: { kind: 'workspace', region: 'ap-southeast-1', id: 'ws-default' },
      filters: {
        models: options.models ?? [],
        statusCodeTypes: [],
        requestId: options.requestId ?? null,
      },
      totalCount: 0,
      page: options.page ?? 1,
      pageSize: options.pageSize ?? 20,
      hasMore: false,
      items: [],
      meta: { as_of: null, data_status: 'empty', collection_status: 'complete', warnings: [] },
    }),
    getUsageLogs: async (opts) => ({
      totalCount: 0,
      page: opts.page ?? 1,
      pageSize: opts.pageSize ?? 20,
      period: { from: opts.from ?? '', to: opts.to ?? '' },
      items: [],
    }),

    searchDocs: async (opts: DocsSearchOptions) => ({
      totalCount: 0,
      page: opts.page ?? 1,
      pageSize: opts.limit ?? 20,
      items: [],
      rawItems: [],
    }),

    fetchDocContent: async (url: string): Promise<DocContentResult> => ({
      url,
      resolvedMarkdownUrl: url.endsWith('.md') ? url : url + '.md',
      content: null,
      error: 'Not mocked',
      anchor: null,
    }),

    loadDocsIndex: async () => [],
    resolveDocPath: () => ({ type: 'not_found' }) as never,

    getAuthStatus: async () => ({ authenticated: true, server_verified: true }),
    loginInit: async () => ({
      token: 't',
      verification_url: '',
      expires_in: 600,
      interval: 5,
      auth_mode: 'pkce',
    }),
    loginPoll: async () => ({ status: 'authorization_pending' }),
    revokeSession: async () => true,

    workspaceService: workspaceServiceStub,
    billingService: billingServiceStub,
    subscriptionService: subscriptionServiceStub,
    subscriptionTokenPlanService: subscriptionTokenPlanServiceStub,
    tokenPlanListService: tokenPlanListServiceStub,
    tokenPlanAddonsService: {} as unknown as TokenPlanAddonsService,
    docsService: docsServiceStub,
    supportService: supportServiceStub,

    listWorkspaces: async () => emptyWorkspaces,
    getWorkspaceLimit: async () => emptyWorkspaceLimit,

    getPaymentMethods: async () => ({ items: [], diagnostics: [] }),
    getUsageLimit: async () => emptyUsageLimit as never,
    getConsumeBreakdown: async () => emptyConsumeBreakdown as never,
    getConsumeBreakdownByPeriods: async () =>
      ({
        slices: [],
        groupBy: 'model',
        dateRange: { from: '', to: '' },
        granularity: 'day',
        chargeType: 'all',
        currency: 'USD',
      }) as never,
    getSettleBillSummary: async () => emptySettleBillSummary as never,
    getSubscriptionStatus: async () => emptySubscriptionStatus as never,
    listSubscriptionOrders: async () => emptySubscriptionOrders as never,
    getBillingOverview: async (opts) => ({ period: { from: opts.from, to: opts.to }, cycles: [] }),
    getBillingTotalDue: async () => ({ balances: [] }),
    getBillingPaygBreakdown: async (opts) => ({
      period: { from: opts.from ?? '', to: opts.to ?? '' },
      items: [],
      ...(opts.granularity === 'month' ? { totals: [] } : {}),
      collectionCompleteness: opts.granularity === 'day' ? 'page' : 'complete',
      pagination: {
        page: opts.page ?? 1,
        pageSize: opts.pageSize ?? 20,
        totalCount: 0,
        hasMore: false,
      },
    }),

    ping: async () => ({ latency: 1, reachable: true, hostname: 'test' }),
    checkVersion: async () => ({ current: '1.0.0', latest: '1.0.0', update_available: false }),
  };
  return { ...defaults, ...overrides };
}

/** Convenience: minimal Model with sensible defaults. */
export function makeModel(overrides: Partial<Model> & { id: string }): Model {
  return {
    modality: { input: ['text'], output: ['text'] },
    can_try: true,
    free_tier: { mode: null, quota: null },
    ...overrides,
  } as Model;
}
