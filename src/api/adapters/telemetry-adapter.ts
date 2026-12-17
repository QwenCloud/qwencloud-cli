import {
  GatewayShapeError,
  GatewayBusinessError,
  GatewayEnvelopeError,
} from '../request-adapter.js';
import { isSuccessRet, parseRetError } from './gateway-adapter.js';

const PREFIX = 'zeldaEasy.bailian-telemetry.platform-model.';
export const TELEMETRY_APIS = new Set(
  [
    'getModelUsageConfig',
    'getModelStatistic',
    'listModelStatisticData',
    'getModelMonitorDataWithOss',
    'listModelLogs',
  ].map((name) => PREFIX + name),
);

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new GatewayShapeError('Missing telemetry response envelope');
  return value as Record<string, unknown>;
}

/** Decode the telemetry response variants without changing other gateway consumers. */
export function unwrapTelemetryResponse(raw: unknown, api: string): unknown {
  if (!TELEMETRY_APIS.has(api)) throw new GatewayShapeError('Unsupported telemetry API');
  const outer = record(raw);
  if (outer.successResponse !== true && outer.code !== '200')
    throw new GatewayEnvelopeError(String(outer.code ?? ''), 'Telemetry gateway request failed');
  const gateway = record(outer.data);
  const check = (payload: Record<string, unknown>) => {
    if (payload.success === false)
      throw new GatewayBusinessError(
        String(payload.code ?? 'QueryFailed'),
        String(payload.message ?? 'Telemetry query failed'),
      );
  };
  check(gateway);
  const wrapped = gateway.DataV2 === undefined ? gateway : record(gateway.DataV2);
  check(wrapped);
  if (Array.isArray(wrapped.ret)) {
    const failure = wrapped.ret.find(
      (value) => typeof value === 'string' && value && !isSuccessRet(value),
    );
    if (typeof failure === 'string') {
      const parsed = parseRetError(failure);
      throw new GatewayBusinessError(
        parsed.code || 'QueryFailed',
        parsed.message || 'Telemetry query failed',
      );
    }
  }
  if (wrapped.api !== undefined && wrapped.api !== api)
    throw new GatewayShapeError('Telemetry response API mismatch');
  const payload = record(wrapped.data);
  check(payload);
  if (payload.data !== undefined) {
    const result = record(payload.data);
    check(result);
    return result;
  }
  return payload;
}
