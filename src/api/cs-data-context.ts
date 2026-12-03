import { API_ENDPOINT } from './request-adapter.js';
import { site } from '../site.js';
import type { CsDataContext } from '../types/auth.js';
import { CliError } from '../utils/errors.js';

/**
 * Bind the derived session to the active API route.
 * Custom endpoints require their own verified issuer and gateway mapping.
 */
export function defaultCsDataContext(region = site.defaults.region): CsDataContext {
  if (![site.defaults.region, 'cn-beijing'].includes(region)) {
    throw new CliError({
      code: 'CS_DATA_REGION_UNSUPPORTED',
      message: 'Unsupported cs-data region.',
      exitCode: 4,
    });
  }
  if (API_ENDPOINT !== site.apiEndpoint.replace(/\/+$/, '')) {
    throw new CliError({
      code: 'CS_DATA_ENDPOINT_UNSUPPORTED',
      message: 'cs-data access is unavailable for the configured API endpoint.',
      exitCode: 4,
    });
  }
  return {
    issuer: `${API_ENDPOINT}/data/v2/api.json`,
    gateway: `https://${region}-cs-data.qwencloud.com/cli/api.json`,
    environment: 'production',
    region,
    site: site.key,
  };
}
