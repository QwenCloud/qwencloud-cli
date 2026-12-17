export const USAGE_WORKSPACE_LIST_API =
  'zeldaEasy.bailian-dash-workspace.space.listWorkspaces4Agent';
export const USAGE_WORKSPACE_TENANT = 567;

export const usageWorkspaceList = {
  data: [
    {
      workspaceId: 'ws-other-region',
      workspaceRegion: 'us-east-1',
      defaultAgent: true,
      tenantId: 123,
    },
    {
      workspaceId: 'ws-custom',
      workspaceRegion: 'ap-southeast-1',
      defaultAgent: false,
      tenantId: 345,
    },
    {
      workspaceId: 'ws-default',
      workspaceRegion: 'ap-southeast-1',
      defaultAgent: true,
      tenantId: '567',
    },
  ],
};
