/** Resolve Usage workspace selection while preserving request failures. */
import type { ApiClient } from '../../api/api-client.js';
import { site } from '../../site.js';
import type { ConsumptionResult } from '../../types/usage-consumption.js';
import type { Workspace } from '../../types/workspace.js';
import { CliError } from '../../utils/errors.js';
import { parseUsageWorkspaceId } from '../../utils/usage-query.js';
import { WorkspaceListError, WorkspaceService } from '../workspace-service.js';

export const USAGE_REGION = site.defaults.region;

export type ResolvedUsageWorkspace = Workspace & { source: 'default' | 'explicit' };

const DEFAULT_WORKSPACE_REASONS = {
  missing: 'No workspace is marked as default.',
  ambiguous: 'More than one workspace is marked as default.',
  invalid: 'The default workspace has incomplete routing information.',
};

export const WORKSPACE_LIST_HINT =
  'Could not load the workspace list. Check your connection and sign-in, then retry.';

export class UsageWorkspaceError extends CliError {
  constructor(
    code: 'WORKSPACE_LIST_FAILED' | 'DEFAULT_WORKSPACE_UNAVAILABLE' | 'WORKSPACE_UNAVAILABLE',
    message: string,
    readonly missingWorkspaceId?: string,
  ) {
    super({ code, message, exitCode: 1 });
  }
}

function unavailableWorkspace(missingWorkspaceId?: string): UsageWorkspaceError {
  return new UsageWorkspaceError(
    'WORKSPACE_UNAVAILABLE',
    'The requested workspace is invalid or inaccessible in the current region.',
    missingWorkspaceId,
  );
}

export function rethrowWorkspaceAccessError(error: unknown): never {
  if (error instanceof Error) {
    const { code, status } = error as Error & { code?: unknown; status?: unknown };
    if (
      status === 403 ||
      /^HTTP 403:/.test(error.message) ||
      (typeof code === 'string' &&
        (code === '403' ||
          /forbidden|access[._-]?denied|not[._-]?authorized|no[._-]?permission|permission[._-]?denied/i.test(
            code,
          )))
    )
      throw unavailableWorkspace();
  }
  throw error;
}

export function consumptionWorkspaceScope(
  workspace: ResolvedUsageWorkspace,
): ConsumptionResult['scope'] {
  return {
    type: 'workspace',
    id: workspace.id,
    ...(workspace.name.trim() ? { name: workspace.name } : {}),
    source: workspace.source,
  };
}

export async function resolveUsageWorkspace(
  apiClient: Pick<ApiClient, 'callEnvelopeApi'>,
  workspaceId?: string,
  signal?: AbortSignal,
): Promise<ResolvedUsageWorkspace> {
  signal?.throwIfAborted();
  const id = parseUsageWorkspaceId(workspaceId);
  let selection;
  try {
    selection = await new WorkspaceService(apiClient).findForUsage(USAGE_REGION, id, signal);
  } catch (error) {
    signal?.throwIfAborted();
    // The command error handler owns authentication, network and HTTP classification.
    if (error instanceof WorkspaceListError)
      throw new UsageWorkspaceError('WORKSPACE_LIST_FAILED', WORKSPACE_LIST_HINT);
    throw error;
  }
  signal?.throwIfAborted();
  if ('workspace' in selection)
    return { ...selection.workspace, source: id ? 'explicit' : 'default' };
  if (id) throw unavailableWorkspace(selection.reason === 'missing' ? id : undefined);
  throw new UsageWorkspaceError(
    'DEFAULT_WORKSPACE_UNAVAILABLE',
    `Could not determine the default workspace for ${USAGE_REGION}. ${DEFAULT_WORKSPACE_REASONS[selection.reason]} Specify --workspace <workspace-id>.`,
  );
}
