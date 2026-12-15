export type ProviderSnapshot = {
  provider: string;
  status: string;
  plan: string | null;
  models: { id: string; name: string; isDefault: boolean }[];
  quota: {
    id: string;
    name: string;
    primary: {
      remainingPercent: number | null;
      resetsAt: string | null;
    } | null;
    secondary: {
      remainingPercent: number | null;
      resetsAt: string | null;
    } | null;
  }[];
  capturedAt: string;
  stale?: boolean;
  deviceName?: string;
  version?: string;
  reason?: string;
  modelError?: string | null;
  quotaError?: string | null;
};
export type AgentProfile = {
  agentId: string;
  provider: string;
  snapshots: ProviderSnapshot[];
  selection: { mode: "auto" | "fixed"; model: string | null; version: number };
};
export type Device = {
  id: string;
  name: string;
  ownerId: string;
  platform: string;
  release: string;
  epoch: number;
  online: boolean;
  revoked: boolean;
  lastSeen: number;
  capabilities: {
    isolation: string;
    executionAllowed: boolean;
    discoveryOnly?: boolean;
  };
};
export type Task = {
  verification?: import("./VerificationPanel").VerificationEvidence | null;
  purpose?: string;
  id: string;
  title: string;
  goal: string;
  agent_id: string;
  state: string;
  version: number;
  creator_id: string;
  blocker: { code: string; message: string } | null;
  dependencies: string[];
  runs: {
    id: string;
    device_id: string;
    workspace_id: string;
    state: string;
    fence: number;
    lease_until: number;
    model?: string;
    provider?: string;
    device_name?: string;
  }[];
};
export type Workspace = {
  id: string;
  device_id: string;
  channel_id: string;
  name: string;
  path: string;
  device_name: string;
  enabled: number | null;
  version: number | null;
  policy: {
    allowedAgents: string[];
    preferredModels: string[];
    allowExtraCost: boolean;
  } | null;
};
