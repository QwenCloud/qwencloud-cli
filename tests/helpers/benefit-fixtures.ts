import { vi } from 'vitest';
import type { ApiClient } from '../../src/api/api-client.js';
import type { BenefitMetadata } from '../../src/types/benefit.js';

export const MODEL_COMMODITIES = [
  'sfm_inferenceglobal_public_intl',
  'sfm_inferenceOmni_public_intl',
  'sfm_inferenceQwenAudio_public_intl',
  'sfm_inferenceFunAudio_public_intl',
  'sfm_inferenceWan_public_intl',
  'sfm_inferenceDomain_public_intl',
  'sfm_inferenceVector_public_intl',
  'sfm_inferenceThirdParty_public_intl',
  'sfm_inferenceHH_public_intl',
];

export const OBSERVED_AT = '2026-11-09T04:00:00.000Z';
export const EMPTY_METADATA: BenefitMetadata = { mapping: {}, sort: [], categories: [] };

export interface FlatRequest {
  product: string;
  action: string;
  params?: Record<string, unknown>;
  authOptional?: boolean;
  signal?: AbortSignal;
  gatewayPath?: '/data/custom.json';
}

export function makeBenefitApi(
  respond: (request: FlatRequest) => unknown | Promise<unknown>,
  paymentProgress: (request: FlatRequest) => unknown | Promise<unknown> = () => ({
    Success: true,
    ProgressDto: { Progress: 'ALL_COMPLETED' },
  }),
) {
  const requests: FlatRequest[] = [];
  const callFlatApi = vi.fn(
    async (
      options: FlatRequest | string,
      action?: string,
      params?: Record<string, unknown>,
    ): Promise<unknown> => {
      const request =
        typeof options === 'string' ? { product: options, action: action ?? '', params } : options;
      requests.push(request);
      if (
        request.product === 'occa-maas-account' &&
        request.action === 'FindAccountCompleteProgress'
      )
        return paymentProgress(request);
      return respond(request);
    },
  );
  return { apiClient: { callFlatApi } as unknown as ApiClient, callFlatApi, requests };
}

export function template(
  templateCode = 'quota-plus-intl',
  modelCode = 'qwen-plus',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    TemplateCode: templateCode,
    TemplateName: modelCode,
    SupportSafe: true,
    Safemode: 'off',
    ...overrides,
  };
}

export function instance(
  templateCode = 'quota-plus-intl',
  modelCode = 'qwen-plus',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    InstanceName: 'trial-plus',
    Template: { Code: templateCode, Name: modelCode },
    Status: 'valid',
    StartTime: '2026-11-01T00:00:00.000Z',
    EndTime: '2026-12-01T00:00:00.000Z',
    InitCapacity: { BaseValue: '100', BaseUnit: 'Token', ShowValue: '100', ShowUnit: 'Token' },
    CurrCapacity: { BaseValue: '20', BaseUnit: 'Token', ShowValue: '20', ShowUnit: 'Token' },
    ...overrides,
  };
}

export function coupon(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    CouponNo: 'INTL-TRIAL-001',
    CouponId: '10001',
    CouponType: 'VOUCHER',
    Status: 'AVAILABLE',
    Amount: '10.00',
    RemainAmount: '10.00',
    Currency: 'USD',
    MoneyLimit: '-',
    YhOrderTypes: [],
    StartTime: '2026-11-01T00:00:00.000Z',
    EndTime: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

export function page(
  data: Record<string, unknown>[],
  currentPage = 1,
  totalCount = data.length,
): Record<string, unknown> {
  return { Data: data, CurrentPage: currentPage, TotalCount: totalCount };
}
