import type { BillingQueryDiagnostic } from './billing-query.js';

export type BillingPaygGranularity = 'month' | 'day';
export type BillingPaygValue = string | number | boolean | null;
export type BillingPaygFilter = string | readonly string[];
export type BillingPaygDiagnostic = BillingQueryDiagnostic;

export interface BillingFilterOptions {
  items: Array<{ code: string; name: string; description?: string }>;
}

export const BILLING_FILTER_DIMENSIONS = {
  service: 'COMMODITY_CODE',
  model: 'BASE_MODEL',
  'api-key': 'API_KEY_ID',
  'production-step': 'MAAS_TYPE',
  'fee-type': 'LINE_ITEM_CATEGORY',
} as const;
export type BillingFilterSelector = keyof typeof BILLING_FILTER_DIMENSIONS;
export type BillingFilterDimension = (typeof BILLING_FILTER_DIMENSIONS)[BillingFilterSelector];

export const BILLING_PAYG_SERVICE_ALIASES = new Map([
  ['sfm_cmaas_public_intl', 'Confidential Inference cmaas'],
  ['sfm_training_public_intl', 'Model Training'],
  ['sfm_inferenceHH_public_intl', 'Happy Series Model'],
  ['sfm_inferenceOmni_public_intl', 'Qwen Full Modal Model'],
  ['sfm_inferenceQwenAudio_public_intl', 'Audio Model'],
  ['sfm_inferenceFunAudio_public_intl', 'Fun Speech Model'],
  ['sfm_inferenceWan_public_intl', 'Wan Model'],
  ['sfm_inferenceDomain_public_intl', 'Domain-Specific Model'],
  ['sfm_inferenceVector_public_intl', 'Embedding Model'],
  ['sfm_inferenceThirdParty_public_intl', 'Thirdparty Model'],
  ['sfm_inferenceglobal_public_intl', 'Foundation Model Inference'],
]);

/** Human labels accompany in-memory bill records without changing their JSON fields. */
export const BILLING_PAYG_SERVICE_NAMES = new WeakMap<BillingPaygDayItem, string>();

export interface BillingPaygOptions {
  granularity: BillingPaygGranularity;
  from?: string;
  to?: string;
  service?: BillingPaygFilter;
  model?: BillingPaygFilter;
  apiKeyId?: BillingPaygFilter;
  workspaceId?: string;
  feeType?: BillingPaygFilter;
  productionStep?: BillingPaygFilter;
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}

export interface NormalizedBillingPaygOptions extends BillingPaygOptions {
  from: string;
  to: string;
  page: number;
  pageSize: number;
}

export interface BillingPaygMonthItem {
  billingMonth: string | null;
  model: string | null;
  pretaxPayableAmount: string | null;
  taxAmount: string | null;
  payableAmount: string | null;
  currency: string | null;
}

export interface BillingPaygDayItem extends BillingPaygMonthItem {
  billItemId: string;
  billDate: string | null;
  serviceName?: string | null;
  serviceDisplayName?: string | null;
  usageType?: string | null;
  tokenType: BillingPaygValue;
  tokenTypeName?: string;
  usageQuantity: string | number | null;
  usageUnit: string | null;
  workspaceName: string | null;
  workspaceDisplayName?: string | null;
  apiKeyDescription: string | null;
  apiKeyId: string | null;
  /** Returned category remains independent of the requested filter option code. */
  feeType: string | null;
  /** Console label; null means the returned name is unavailable. */
  feeTypeName?: string | null;
  contextLength: BillingPaygValue;
  thinkingEnable: BillingPaygValue;
  inferenceType: BillingPaygValue;
  jobName: string | null;
  productionSteps: string | null;
  productionStepCode?: string;
  region: string | null;
  listPrice: string | null;
  subscriptionDeduction: string | null;
  discountAmount: string | null;
  couponAmount: string | null;
}

export interface BillingPaygBreakdown {
  period: { from: string; to: string };
  items: Array<BillingPaygMonthItem | BillingPaygDayItem>;
  pagination: { page: number; pageSize: number; totalCount: number; hasMore: boolean };
  region?: string | null;
  collectionCompleteness: 'complete' | 'page';
  diagnostics?: BillingPaygDiagnostic[];
}
