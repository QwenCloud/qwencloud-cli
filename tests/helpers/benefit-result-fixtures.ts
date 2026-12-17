import type {
  BenefitSnapshot,
  Coupon,
  CouponResult,
  QuotaGroup,
  QuotaInstance,
  QuotaResult,
  StatusResult,
  SwitchPlan,
  SwitchResult,
} from '../../src/types/benefit.js';
import { EMPTY_METADATA, OBSERVED_AT } from './benefit-fixtures.js';

export function quotaInstance(overrides: Partial<QuotaInstance> = {}): QuotaInstance {
  return {
    instanceName: 'trial-plus',
    templateCode: 'quota-plus-intl',
    modelCode: 'qwen-plus',
    status: 'eligible',
    rawStatus: 'valid',
    startTime: '2026-11-01T00:00:00.000Z',
    endTime: '2026-12-01T00:00:00.000Z',
    rawStartTime: '2026-11-01T00:00:00.000Z',
    rawEndTime: '2026-12-01T00:00:00.000Z',
    initCapacity: { baseValue: '100', baseUnit: 'Token', showValue: '100', showUnit: 'Token' },
    currCapacity: { baseValue: '20', baseUnit: 'Token', showValue: '20', showUnit: 'Token' },
    quota: { remaining: '20', total: '100', used: '80', unit: 'tokens' },
    raw: {},
    ...overrides,
  };
}

export function quotaGroup(overrides: Partial<QuotaGroup> = {}): QuotaGroup {
  return {
    modelCode: 'qwen-plus',
    templateCode: 'quota-plus-intl',
    quota: { remaining: '20', total: '100', used: '80', unit: 'tokens' },
    warningFlags: { expiringSoon: false, lowBalance: true },
    fieldCompleteness: 'complete',
    instances: [quotaInstance()],
    ...overrides,
  };
}

export function quotaResult(overrides: Partial<QuotaResult> = {}): QuotaResult {
  return {
    items: [quotaGroup()],
    unresolvedItems: [],
    summary: {
      templateCount: 1,
      instanceCount: 1,
      eligible: 1,
      expired: 0,
      exhausted: 0,
      expiringSoon: 0,
      lowBalance: 1,
      unresolvedFilterGroups: 0,
    },
    filters: { model: null, status: null },
    collectionCompleteness: 'complete',
    diagnostics: [],
    guidance: null,
    observedAt: OBSERVED_AT,
    ...overrides,
  };
}

export function statusResult(overrides: Partial<StatusResult> = {}): StatusResult {
  return {
    items: [
      {
        templateCode: 'quota-plus-intl',
        name: 'qwen-plus',
        modelCode: 'qwen-plus',
        status: 'off',
        rawStatus: 'off',
        supportSafe: true,
        canSwitch: true,
        switchReason: null,
      },
    ],
    summary: { models: 1, modelCount: 1, settingCount: 1, on: 0, off: 1, unknown: 0 },
    filters: { model: null },
    collectionCompleteness: 'complete',
    diagnostics: [],
    guidance: null,
    observedAt: OBSERVED_AT,
    ...overrides,
  };
}

export function parsedCoupon(overrides: Partial<Coupon> = {}): Coupon {
  return {
    couponNo: 'INTL-TRIAL-001',
    couponId: '10001',
    type: 'voucher',
    rawType: 'VOUCHER',
    status: 'active',
    rawStatus: 'AVAILABLE',
    amount: '10',
    rawAmount: '10',
    remainAmount: '0',
    rawRemainAmount: '0',
    currency: 'EUR',
    moneyLimit: '-',
    applicableOrderTypes: [],
    startTime: '2026-11-01T00:00:00.000Z',
    endTime: '2026-12-01T00:00:00.000Z',
    rawStartTime: '2026-11-01T00:00:00.000Z',
    rawEndTime: '2026-12-01T00:00:00.000Z',
    fieldCompleteness: 'complete',
    raw: {},
    ...overrides,
  };
}

export function couponResult(overrides: Partial<CouponResult> = {}): CouponResult {
  return {
    items: [parsedCoupon()],
    filters: { status: 'active', type: null },
    productCode: 'sfm',
    includeShare: false,
    totalCount: 1,
    summary: { observedCount: 1 },
    collectionCompleteness: 'complete',
    diagnostics: [],
    guidance: null,
    observedAt: OBSERVED_AT,
    ...overrides,
  };
}

export function switchPlan(overrides: Partial<SwitchPlan> = {}): SwitchPlan {
  const before: BenefitSnapshot = {
    templates: [
      {
        templateCode: 'quota-plus-intl',
        name: 'qwen-plus',
        modelCode: 'qwen-plus',
        status: 'off',
        rawStatus: 'off',
        supportSafe: true,
      },
    ],
    instances: [quotaInstance()],
    metadata: EMPTY_METADATA,
    collectionCompleteness: 'complete',
    templateCompleteness: 'complete',
    instanceCompleteness: 'complete',
    diagnostics: [],
    observedAt: OBSERVED_AT,
  };
  return {
    scope: 'model',
    requestedState: 'on',
    requestedModels: ['qwen-plus'],
    templateCodes: ['quota-plus-intl'],
    unresolvedModels: [],
    targets: [
      { modelCode: 'qwen-plus', templateCode: 'quota-plus-intl', from: 'off', error: null },
    ],
    before,
    ...overrides,
  };
}

export function switchResult(overrides: Partial<SwitchResult> = {}): SwitchResult {
  return {
    scope: 'model',
    requestedState: 'on',
    items: [
      {
        modelCode: 'qwen-plus',
        templateCode: 'quota-plus-intl',
        from: 'off',
        to: 'on',
        result: 'observed_target',
        submitted: true,
        switchReason: null,
        error: null,
      },
    ],
    summary: {
      requestedModels: 1,
      observedChanged: 1,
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
    diagnostics: [],
    beforeObservedAt: OBSERVED_AT,
    afterObservedAt: '2026-11-09T04:00:02.000Z',
    ...overrides,
  };
}
