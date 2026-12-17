/** Workspace listing and per-account quota. */
import type { ApiClient } from '../api/api-client.js';
import type { Workspace, WorkspaceListResult, WorkspaceLimitResult } from '../types/workspace.js';
import { unixMsToLocalIso } from '../utils/timestamp.js';

interface WorkspaceListResponse {
  data?: Array<Record<string, unknown>>;
  items?: Partial<Workspace>[];
  totalCount?: number;
  total?: number;
}

interface WorkspaceLimitResponse {
  current?: number;
  max?: number;
  result?: number;
}

const LIST_API = 'zeldaEasy.bailian-dash-workspace.space.listWorkspaces4Agent';
const LIMIT_API = 'zeldaEasy.bailian-dash-workspace.space.getWorkspaceLimitNumber';

type WorkspaceSelection =
  | { workspace: Workspace }
  | { reason: 'missing' | 'ambiguous' | 'invalid' };

/** Incomplete directory data cannot safely identify a default or explicit workspace. */
export class WorkspaceListError extends Error {}

export class WorkspaceService {
  constructor(private readonly apiClient: Pick<ApiClient, 'callEnvelopeApi'>) {}

  async findForUsage(
    region: string,
    workspaceId: string | undefined,
    signal?: AbortSignal,
  ): Promise<WorkspaceSelection> {
    const first = await this.fetchListBase({ pageNo: 1, signal });
    const items = [...first.items];
    for (let pageNo = 2; items.length < first.total; pageNo++) {
      const next = await this.fetchListBase({ pageNo, signal });
      if (!next.items.length || next.total !== first.total)
        throw new WorkspaceListError('Workspace list changed while loading');
      items.push(...next.items);
    }
    const matches = items.filter(
      (item) => item.region === region && (workspaceId ? item.id === workspaceId : item.isDefault),
    );
    if (!matches.length) return { reason: 'missing' };
    if (matches.length !== 1) return { reason: 'ambiguous' };
    const workspace = matches[0];
    if (
      !workspace.id.trim() ||
      !Number.isSafeInteger(workspace.tenantId) ||
      workspace.tenantId <= 0
    )
      return { reason: 'invalid' };
    return { workspace };
  }

  async list(): Promise<WorkspaceListResult> {
    // The list endpoint does not expose the per-account quota; fan out to the
    // quota endpoint in parallel so the caller sees a real `limit` instead of
    // a placeholder zero.
    const [data, quota] = await Promise.all([
      this.apiClient.callEnvelopeApi<WorkspaceListResponse | null>({
        api: LIST_API,
        data: { pageNo: 1, pageSize: 200 },
      }),
      this.fetchQuota(),
    ]);
    // Response may have items from data.data (raw API) or data.items (normalized)
    const rawItems = data?.data ?? data?.items ?? [];
    const items = rawItems.map(normalizeWorkspaceItem);
    return {
      items,
      total: data?.totalCount ?? data?.total ?? items.length,
      limit: extractQuotaMax(quota),
    };
  }

  async limit(): Promise<WorkspaceLimitResult> {
    // The quota endpoint returns either a bare number or `{ max }`; it does
    // not expose the in-use count. Derive `current` from the workspace list
    // total in the same round-trip via Promise.all to avoid serial latency.
    const [data, listResult] = await Promise.all([this.fetchQuota(), this.fetchListBase()]);
    const max = extractQuotaMax(data);
    // Forward-compat: prefer `current` from the quota endpoint if a future
    // backend revision starts returning it; otherwise fall back to the
    // workspace list total.
    const current =
      typeof data !== 'number' && typeof data?.current === 'number'
        ? data.current
        : listResult.total;
    return { current, max };
  }

  private async fetchQuota(): Promise<WorkspaceLimitResponse | number | null> {
    return this.apiClient.callEnvelopeApi<WorkspaceLimitResponse | number | null>({
      api: LIMIT_API,
      data: {},
    });
  }

  private async fetchListBase(usagePage?: {
    pageNo: number;
    signal?: AbortSignal;
  }): Promise<{ items: Workspace[]; total: number }> {
    const data = await this.apiClient.callEnvelopeApi<WorkspaceListResponse | null>({
      api: LIST_API,
      data: { pageNo: usagePage?.pageNo ?? 1, pageSize: 200 },
      ...(usagePage?.signal ? { signal: usagePage.signal } : {}),
    });
    const rawItems = data?.data ?? data?.items ?? [];
    if (
      usagePage &&
      (!Array.isArray(rawItems) || rawItems.some((item) => !item || typeof item !== 'object'))
    )
      throw new WorkspaceListError('Invalid workspace list.');
    const items = rawItems.map(normalizeWorkspaceItem);
    return {
      items,
      total: data?.totalCount ?? data?.total ?? items.length,
    };
  }
}

function extractQuotaMax(data: WorkspaceLimitResponse | number | null): number {
  if (typeof data === 'number') return Number.isFinite(data) ? data : 0;
  return data?.max ?? data?.result ?? 0;
}

function normalizeWorkspaceItem(raw: Partial<Workspace> | Record<string, unknown>): Workspace {
  const rec = raw as Record<string, unknown>;
  return {
    id: toStr(rec.id ?? rec.workspaceId),
    name: toStr(rec.name ?? rec.workspaceName ?? rec.agentName),
    region: toStr(rec.region ?? rec.workspaceRegion),
    createdAt: toTimestampStr(rec.createdAt ?? rec.gmtCreate ?? rec.createTime),
    isDefault: Boolean(rec.isDefault ?? rec.defaultAgent ?? false),
    tenantId: toNumber(rec.tenantId),
  };
}

function toStr(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

/**
 * Coerce upstream createdAt-style fields to a printable string.
 * Numeric values are interpreted as Unix-ms timestamps and rendered via
 * the shared local-ISO formatter; strings pass through unchanged so
 * existing ISO8601 payloads stay intact.
 */
function toTimestampStr(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'number') return unixMsToLocalIso(v);
  if (typeof v === 'string') return v;
  return '';
}

function toNumber(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}
