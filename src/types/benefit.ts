export type Completeness = 'complete' | 'incomplete';
export type SafeState = 'on' | 'off';
export const QUOTA_STATUSES = ['eligible', 'expired', 'exhausted'] as const;
export const QUOTA_FILTERS = [...QUOTA_STATUSES, 'expiring-soon', 'low-balance'] as const;
export type QuotaStatus = (typeof QUOTA_STATUSES)[number];
export type QuotaFilter = (typeof QUOTA_FILTERS)[number];
export type CouponStatus = 'active' | 'fully-redeemed' | 'expired' | 'voided';
export type CouponType = 'voucher' | 'full-reduction' | 'discount';
export interface Diagnostic {
  code: string;
  message: string;
  modelCode?: string;
  templateCode?: string;
  count?: number;
}
export interface Operation<T> {
  data: T;
  error: unknown | null;
}
export interface Guidance {
  reason: 'no_quota' | 'risk_blocked' | 'payment_info_incomplete';
  verificationState: 'unknown' | 'incomplete';
  autoDialogSupported: false;
  action: string;
  url: string;
  recheckCommand: string;
}
export interface Capacity {
  baseValue: string | null;
  baseUnit: string | null;
  showValue: string | null;
  showUnit: string | null;
}
export interface Quota {
  remaining: string | null;
  total: string | null;
  used: string | null;
  unit: string | null;
}
export interface BenefitTemplate {
  templateCode: string;
  name: string | null;
  modelCode: string | null;
  status: SafeState | null;
  rawStatus: unknown;
  supportSafe: boolean | null;
}
export interface QuotaInstance {
  instanceName: string | null;
  templateCode: string;
  modelCode: string | null;
  status: QuotaStatus | null;
  rawStatus: unknown;
  startTime: string | null;
  endTime: string | null;
  rawStartTime: unknown;
  rawEndTime: unknown;
  initCapacity: Capacity;
  currCapacity: Capacity;
  quota: Quota;
  raw: Record<string, unknown>;
}
export interface QuotaGroup {
  modelCode: string | null;
  templateCode: string;
  quota: Quota;
  warningFlags: { expiringSoon: boolean; lowBalance: boolean };
  fieldCompleteness: Completeness;
  instances: QuotaInstance[];
}
export interface QuotaResult {
  items: QuotaGroup[];
  unresolvedItems: QuotaGroup[];
  summary: {
    templateCount: number;
    instanceCount: number;
    eligible: number;
    expired: number;
    exhausted: number;
    expiringSoon: number;
    lowBalance: number;
    unresolvedFilterGroups: number;
  };
  filters: { model: string | null; models?: string[]; status: QuotaFilter | null };
  collectionCompleteness: Completeness;
  diagnostics: Diagnostic[];
  guidance: Guidance | null;
  isAwaitingQuota?: boolean | null;
  paymentInfoComplete?: boolean | null;
  observedAt: string;
}
export type SwitchReason =
  | 'unsupported'
  | 'support_unknown'
  | 'status_unknown'
  | 'templates_incomplete'
  | 'quota_incomplete'
  | 'no_valid_quota';
export interface SwitchEligibility {
  canSwitch: boolean | null;
  switchReason: SwitchReason | null;
}
export interface StatusResult {
  items: (BenefitTemplate & SwitchEligibility)[];
  summary: {
    /** Legacy count of setting rows. */
    models: number;
    /** Distinct known model codes in the full result. */
    modelCount: number;
    /** Settings in the full result before pagination. */
    settingCount: number;
    on: number;
    off: number;
    unknown: number;
  };
  filters: { model: string | null };
  collectionCompleteness: Completeness;
  diagnostics: Diagnostic[];
  guidance: null;
  observedAt: string;
}
export interface Coupon {
  couponNo: string | null;
  couponId: string | null;
  type: CouponType | null;
  rawType: unknown;
  status: CouponStatus | null;
  rawStatus: unknown;
  amount: string | null;
  rawAmount: unknown;
  remainAmount: string | null;
  rawRemainAmount: unknown;
  currency: string | null;
  moneyLimit: unknown;
  applicableOrderTypes: string[] | null;
  startTime: string | null;
  endTime: string | null;
  rawStartTime: unknown;
  rawEndTime: unknown;
  fieldCompleteness: Completeness;
  raw: Record<string, unknown>;
}
export interface CouponResult {
  items: Coupon[];
  filters: { status: CouponStatus; type: CouponType | null };
  productCode: 'sfm';
  includeShare: false;
  totalCount: number | null;
  summary: { observedCount: number };
  collectionCompleteness: Completeness;
  diagnostics: Diagnostic[];
  guidance: null;
  observedAt: string;
}
export interface BenefitMetadata {
  diagnostics?: Diagnostic[];
  mapping: Record<string, string>;
  sort: string[];
  categories: { models: string[]; type: string }[];
}
export type BenefitMetadataLoader = (signal?: AbortSignal) => Promise<BenefitMetadata>;
export interface BenefitSnapshot {
  templates: BenefitTemplate[];
  instances: QuotaInstance[];
  metadata: BenefitMetadata;
  collectionCompleteness: Completeness;
  templateCompleteness: Completeness;
  instanceCompleteness: Completeness;
  /** A successful instance collection was still missing rows after retry. */
  instanceDetailsMissing?: boolean;
  /** Instance owners observed on validated pages across attempts in a scoped write. */
  observedTemplateOwners?: Map<string, Set<string>>;
  diagnostics: Diagnostic[];
  observedAt: string;
}
export interface QuotaOptions {
  model?: string;
  models?: string[];
  status?: QuotaFilter;
  signal?: AbortSignal;
}
export interface CouponOptions {
  status?: CouponStatus;
  type?: CouponType;
  signal?: AbortSignal;
}
export interface SwitchInput {
  state: SafeState;
  model?: string;
  models?: string[];
  all?: boolean;
  signal?: AbortSignal;
}
export interface SwitchPlan {
  scope: 'model' | 'models' | 'all';
  requestedState: SafeState;
  requestedModels: string[];
  templateCodes: string[];
  unresolvedModels: string[];
  targets: SwitchTarget[];
  before: BenefitSnapshot;
  signal?: AbortSignal;
}
export interface SwitchTarget {
  modelCode: string | null;
  templateCode: string | null;
  from: SafeState | null;
  error: { code: string; message: string } | null;
  skipReason?: SwitchReason;
}
export interface SwitchItem extends SwitchTarget {
  to: SafeState | null;
  submitted: boolean;
  switchReason: SwitchReason | null;
  result: 'unchanged' | 'observed_target' | 'skipped' | 'accepted' | 'failed' | 'unverified';
}
export interface SwitchCounts {
  success: number | null;
  failed: number | null;
  ignore: number | null;
}
export interface SwitchResult {
  scope: SwitchPlan['scope'];
  requestedState: SafeState;
  items: SwitchItem[];
  summary: {
    requestedModels: number;
    observedChanged: number;
    unchanged: number;
    skipped: number;
    accepted: number;
    failed: number;
    unverified: number;
  };
  serverCounts: SwitchCounts | null;
  counts: SwitchCounts | null;
  resultCompleteness: Completeness;
  outcome: 'success' | 'partial_failure' | 'failed' | 'unverified';
  diagnostics: Diagnostic[];
  beforeObservedAt: string;
  afterObservedAt: string | null;
}
export interface CollectionResult {
  rows: Record<string, unknown>[];
  totalCount: number | null;
  diagnostics: Diagnostic[];
  completeness: Completeness;
  error: unknown | null;
}
