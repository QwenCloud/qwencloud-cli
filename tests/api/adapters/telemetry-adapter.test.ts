import { describe, it, expect } from 'vitest';
import {
  unwrapTelemetryResponse,
  TELEMETRY_APIS,
} from '../../../src/api/adapters/telemetry-adapter.js';

const api = 'zeldaEasy.bailian-telemetry.platform-model.getModelStatistic';
const payload = { usages: [{ key: 'total_tokens', value: 0 }] };

describe('Usage telemetry protocol', () => {
  it.each([
    { code: '200', data: { DataV2: { api, data: { data: payload } } } },
    { successResponse: true, data: { DataV2: { api, data: payload } } },
    { code: '200', successResponse: false, data: { data: payload } },
    { code: '200', data: { data: payload } },
    { successResponse: true, data: { data: { data: payload } } },
  ])('accepts frontend wrappers without requiring ret', (raw) => {
    expect(unwrapTelemetryResponse(raw, api)).toEqual(payload);
  });
  it('optional usage fields can be absent from a valid business payload', () => {
    expect(unwrapTelemetryResponse({ code: '200', data: { data: {} } }, api)).toEqual({});
  });
  it.each([
    { code: '200', data: { DataV2: { api, success: false, data: { data: payload } } } },
    { code: '200', data: { DataV2: { api, ret: ['FAIL_BIZ::failed'], data: { data: payload } } } },
    {},
    { code: '500', data: { data: payload } },
    { code: '200' },
    { code: '200', data: {} },
    { code: '200', data: { DataV2: {} } },
    { code: '200', data: { DataV2: { api: 'other', data: payload } } },
    { code: '200', data: { success: false, data: payload } },
    { code: '200', data: { DataV2: { data: { success: false, message: 'query failed' } } } },
  ])('rejects missing wrappers and explicit failures', (raw) => {
    expect(() => unwrapTelemetryResponse(raw, api)).toThrow();
  });
  it('the relaxed protocol is limited to the five Usage read APIs', () => {
    expect(TELEMETRY_APIS.size).toBe(5);
    expect(() =>
      unwrapTelemetryResponse({ code: '200', data: { data: payload } }, 'tokenplan.write'),
    ).toThrow();
  });
});
