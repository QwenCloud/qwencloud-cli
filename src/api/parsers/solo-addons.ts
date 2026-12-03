import { GatewayShapeError } from '../request-adapter.js';
import { API_TOKENPLAN_SOLO_ADDONS } from '../../types/api-routes.js';
import { site } from '../../site.js';
import type { ParsedAddonPage, TokenPlanAddon } from '../../types/tokenplan-addons.js';
import {
  addonCredits,
  addonFieldDiagnostic,
  addonFingerprint,
  addonId,
  addonInteger,
  addonRecord,
  addonTimestamp,
  assertAddonCommodity,
} from './addons-shared.js';

export function parseSoloAddons(value: unknown): ParsedAddonPage {
  const envelope = addonRecord(value);
  if (envelope.code !== 'SUCCESS' || envelope.success !== true) {
    throw new GatewayShapeError('Personal add-on query did not confirm success');
  }
  assertAddonCommodity(envelope, site.features.tokenPlanCommodityCodes.soloAddon);
  const data = addonRecord(envelope.data);
  assertAddonCommodity(data, site.features.tokenPlanCommodityCodes.soloAddon);
  if (!Array.isArray(data.items)) throw new GatewayShapeError('Missing personal add-on items');
  const diagnostics: ParsedAddonPage['diagnostics'] = [];
  const items = data.items.map((raw): TokenPlanAddon => {
    const item = addonRecord(raw);
    assertAddonCommodity(item, site.features.tokenPlanCommodityCodes.soloAddon);
    const credits = addonCredits(item.totalCredits, item.remainingCredits);
    let startAt = addonTimestamp(item.startTime);
    let endAt = addonTimestamp(item.endTime);
    if (startAt && endAt && Number(item.startTime) > Number(item.endTime)) startAt = endAt = null;
    const status = item.status === 'ACTIVE' ? 'active' : 'unknown';
    if (
      status === 'unknown' ||
      !startAt ||
      !endAt ||
      credits.totalCredits === null ||
      credits.remainingCredits === null
    ) {
      diagnostics.push(addonFieldDiagnostic(API_TOKENPLAN_SOLO_ADDONS, 'UNVERIFIED_ADDON_FIELDS'));
    }
    return { addonId: addonId(item.orderId), status, startAt, endAt, ...credits };
  });
  const page = addonInteger(data.pageNum, 1);
  const pageSize = addonInteger(data.pageSize, 1);
  const totalCount = addonInteger(data.total, 0);
  if (pageSize > 100 || items.length > pageSize || items.length > totalCount)
    throw new GatewayShapeError('Invalid personal add-on count');
  return {
    items,
    fingerprints: data.items.map(addonFingerprint),
    page,
    pageSize,
    totalCount,
    diagnostics,
  };
}
