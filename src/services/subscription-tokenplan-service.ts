/** Token Plan team edition subscription status orchestration. */
import type { ApiClient } from '../api/api-client.js';
import type {
  ListTokenPlanSeatsParams,
  TokenPlanSeatsResult,
  TokenPlanStatusResult,
  TokenPlanStatusOptions,
} from '../types/tokenplan-subscription.js';
import { createCsDataBudget, checkCsDataSignal } from '../auth/cs-data-session.js';
import { invalidArgError } from '../utils/errors.js';

const STATUS_SOFT_TIMEOUT_MS = 35_000;
const PRODUCT_LABEL = 'Token Plan Team Edition';

import { readIndividualSubscription, readTeamSubscription } from './subscription-readers.js';
import { projectTokenPlanStatus, projectTeamEditionOutput } from './subscription-status-compat.js';
import {
  fetchTokenPlanSeatDetails,
  loadTokenPlanSeats,
  resolveTokenPlanSeatAssignments,
} from './tokenplan-seat-details.js';

export class SubscriptionTokenPlanService {
  constructor(private readonly apiClient: ApiClient) {}

  async getTokenPlanStatus(options: TokenPlanStatusOptions = {}): Promise<TokenPlanStatusResult> {
    const edition = options.edition ?? 'all';
    if (!['individual', 'team', 'all'].includes(edition))
      throw invalidArgError('Invalid Token Plan edition. Use individual, team, or all.');
    const budget = createCsDataBudget(options.signal, STATUS_SOFT_TIMEOUT_MS);
    const empty: TokenPlanStatusResult = {
      product: PRODUCT_LABEL,
      period: null,
      autoRenew: null,
      renewable: null,
      seatSummary: null,
      diagnostics: [],
    };
    try {
      checkCsDataSignal(budget.signal);
      const [individualRead, teamRead, seatDetails] = await Promise.all([
        edition === 'team' ? undefined : readIndividualSubscription(this.apiClient, budget.signal),
        edition === 'individual' ? undefined : readTeamSubscription(this.apiClient, budget.signal),
        edition === 'individual'
          ? undefined
          : fetchTokenPlanSeatDetails(this.apiClient, budget.signal),
      ]);
      const individual = individualRead?.data;
      const team = teamRead
        ? {
            ...projectTokenPlanStatus(
              new Map<string, unknown>([
                ['GetSeatSubscriptionSummary', teamRead.compatibility.seat],
                ['GetSubscriptionSummary', teamRead.compatibility.summary],
                ['CheckTokenPlanAutoRenewal', teamRead.compatibility.autoRenew],
                ['CheckInstancesRenewable', teamRead.compatibility.renewable],
              ]),
              teamRead.requestDiagnostics,
            ),
            renewable: teamRead.data.renewable ?? null,
            team: projectTeamEditionOutput(teamRead.data).team,
          }
        : undefined;
      if (team?.team && seatDetails) {
        team.team.seatDetails = resolveTokenPlanSeatAssignments(seatDetails, team.team);
      }
      if (options.signal) checkCsDataSignal(options.signal);
      return {
        ...(team ?? empty),
        ...(individual ? { individual } : {}),
        diagnostics: [
          ...(team?.diagnostics ?? []),
          ...(individual?.diagnostics ?? []),
          ...(team?.team.seatDetails?.diagnostics ?? []),
        ],
      };
    } finally {
      budget.dispose();
    }
  }

  async listTokenPlanSeats(params: ListTokenPlanSeatsParams = {}): Promise<TokenPlanSeatsResult> {
    return loadTokenPlanSeats(this.apiClient, params);
  }
}
