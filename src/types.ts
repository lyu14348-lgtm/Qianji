export type Appearance = {
  theme?: "classic" | "apricot" | "grove" | "wisteria" | "bay" | "peony";
  mode: "light" | "dark" | "system";
  accent: "ocean" | "violet" | "jade" | "rose" | "amber" | "lagoon" | "iris" | "slate";
  reduceTransparency: boolean;
  reduceMotion: boolean;
  version: number;
};
export type Member = {
  id: string;
  name: string;
  kind: "human" | "agent" | "system";
  role: string;
  provider?: string;
  status?: string;
  model?: string | null;
  quota?: number | null;
  avatarUrl?: string | null;
  owner_id?: string | null;
  adapter?: string;
  commandName?: string;
};
export type Mention = {
  kind: "member" | "all";
  memberId?: string;
  start: number;
  end: number;
};
export type Attachment = {
  id: string;
  name: string;
  size: number;
  sha256: string;
};
export type ComputerTarget = {
  agentId: string;
  workspaceId: string;
  grantVersion: number;
};
export type ExecutionTarget = ComputerTarget & {
  handoffs?: {
    fromAgentId: string;
    fromAgentName: string;
    fromGrantVersion: number;
    version: number;
    enabled: boolean;
    autoApprove: boolean;
    canAutoApprove: boolean;
  }[];
  autoApprove?: boolean;
  approvalVersion?: number;
  isOwner?: boolean;
  agentName: string;
  workspaceName: string;
  deviceName: string;
  projectName: string;
  channelId: string;
  online: boolean;
  rights: {
    read: boolean;
    write: boolean;
    execute: boolean;
    mcp: boolean;
    autoApprove?: boolean;
  };
};
export type TaskInteraction = {
  ownerName?: string;
  requesterName?: string;
  id: string;
  jobId: string;
  sourceMessageId: string;
  channelId: string;
  agentName: string;
  deviceName: string;
  workspaceName: string;
  kind: "question" | "confirm" | "qr" | "phone" | "code" | "file";
  prompt: string;
  expires: number;
};
export type Message = {
  id: string;
  seq: number;
  channel_id: string;
  sender_id: string;
  senderKind?: "human" | "agent" | "system";
  body: string;
  created: string;
  mentions: Mention[];
  attachments: Attachment[];
  computerTarget?: ExecutionTarget;
  computerTargets?: ExecutionTarget[];
  deliveries: { memberId: string; status: string }[];
  reads: { memberId: string; readAt: number | null }[];
};
export type Channel = {
  unread?: number;
  canMessage?: boolean;
  id: string;
  name: string;
  kind: "group" | "direct";
  created: string;
  members: string[];
  roles?: Record<string, string>;
  owner_id?: string;
  dissolved?: number;
  last: {
    id?: string;
    seq?: number;
    body: string;
    created: string;
    sender_id: string;
  } | null;
};
export type Notification = {
  id: string;
  message_id: string;
  body: string;
  channel_id: string;
  sender_id: string;
  is_read: number;
  created: string;
};
export type State = {
  interactions?: TaskInteraction[];
  social?: import("./SocialPanels").SocialState;
  me: {
    messageUnread?: number;
    backupUnread?: number;
    computerPending?: number;
    activityUnread?: number;
    id: string;
    account?: string;
    name: string;
    role: string;
    avatarUrl?: string | null;
    email?: string | null;
    emailVerified?: boolean;
    language?: "zh-CN" | "en";
    profileVersion?: number;
  };
  members: Member[];
  channels: Channel[];
  notifications: Notification[];
  appearance: Appearance;
};
export type Draft = {
  body: string;
  mentions: Mention[];
  attachments: Attachment[];
};
export type Pending = Draft & {
  discussionOnly?: boolean;
  computerTarget?: ComputerTarget;
  requestId: string;
  channelId: string;
  userId: string;
};
