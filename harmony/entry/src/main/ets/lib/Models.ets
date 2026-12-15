export interface ReplyRequest {messageId:string;}
export interface Appearance {
  theme?: string;
  mode: string; accent: string; reduceTransparency: boolean; reduceMotion: boolean; version: number;
}
export interface Person {
  backupUnread?:number;
  computerPending?:number;
  activityUnread?:number;
  messageUnread?:number;
  id: string; name: string; kind?: string; role: string; provider?: string; avatarUrl?: string | null;
  email?: string | null; language?: string; profileVersion?: number; account?: string;
}
export interface LastMessage { body: string; created: string; sender_id: string; }
export interface Channel {
  id: string; name: string; kind: string; members: string[]; owner_id?: string; dissolved?: number;
  unread?:number; canMessage?:boolean; roles?: Record<string, string>; last: LastMessage | null; cleared_through?: number;
}
export interface Notice {
  id: string; message_id: string; body: string; channel_id: string; sender_id: string; is_read: number; created: string;
}
export interface PlatformState {
  interactions?:LiveRequest[];
  approvalLinks?:ApprovalLink[];
  me: Person; members: Person[]; channels: Channel[]; notifications: Notice[]; appearance: Appearance; social?: SocialState;
}
export interface ApprovalLink {
  key:string;agentId:string;reminderId?:string;sourceMessageId?:string;approvalReason?:string;
}
export interface Mention { kind: string; memberId?: string; start: number; end: number; }
export interface Attachment { id: string; name: string; size: number; sha256: string; }
export interface Delivery { memberId: string; status: string; }
export interface MessageRead { memberId:string; readAt:number|null; }
export interface ReadMessagesBody {messageIds:string[];}
export interface Message {
  computerTarget?:ComputerTarget;computerTargets?:ComputerTarget[];
  id: string; seq: number; sender_id: string; channel_id: string; body: string; created: string;
  mentions: Mention[]; attachments: Attachment[]; deliveries: Delivery[];
  reads?: MessageRead[];
}
export interface Draft { body: string; mentions: Mention[]; attachments: Attachment[]; }
export interface PendingMessage { computerTarget?:TargetKey; discussionOnly?:boolean; channelId: string; userId: string; requestId: string; draft: Draft; }
export interface SendMessage { computerTarget?:TargetKey; discussionOnly?:boolean; body: string; mentions: Mention[]; attachments: string[]; requestId: string; }
export interface NativeSettings { origin: string; allowLan: boolean; installationId: string; }
export interface SessionSecret { origin: string; cookie: string; }
export interface Bootstrap { needsSetup: boolean; emailRequired: boolean; registration: string; setupTokenRequired?:boolean; }
export interface ErrorBody { error?: string; }
export interface LoginBody { name: string; password: string; }
export interface SignupBody { name: string; password: string; email: string; code: string; token?: string; setupToken?:string; }
export interface EmailBody { email: string; purpose: string; token?:string; setupToken?:string; }
export interface ResetBody { email: string; code: string; newPassword: string; }
export interface PasswordBody { currentPassword: string; newPassword: string; }
export interface ProfileBody { name: string; language: string; version: number; }
export interface ChannelBody { name: string; kind: string; members: string[]; }
export interface ChannelCreated { id: string; }
export interface DeviceBody { id: string; name: string; kind: string; platform: string; clientVersion:string; }
export interface ClientDevice { client_version?:string; id: string; name: string; platform: string; kind: string; last_seen: number; }
export interface RunnerDevice { id: string; name: string; platform: string; online: boolean; revoked: boolean; }
export interface NativeTask { id: string; title: string; goal: string; state: string; agent_id: string; version: number; purpose?: string; creator_id?:string; result?:string|null; verification?:NativeVerificationEvidence|null; }
export interface Memory { id: string; user_id: string; channel_id: string | null; title: string; content: string; version: number; deleted: number; updated: number; }
export interface MemoryList { userId: string; items: Memory[]; }
export interface MemoryBody { id: string; title: string; content: string; channelId: string | null; version: number; deleted: boolean; }
export interface Model { id: string; name: string; isDefault: boolean; }
export interface QuotaWindow { remainingPercent: number | null; resetsAt: string | null; }
export interface Quota { id: string; name: string; primary: QuotaWindow | null; secondary: QuotaWindow | null; }
export interface Snapshot { deviceName?:string; deviceId?:string; provider: string; status: string; plan: string | null; models: Model[]; quota: Quota[]; capturedAt: string; stale?: boolean; }
export interface ModelSelection { mode: string; model: string | null; version: number; }
export interface AgentProfile { agentId: string; provider: string; snapshots: Snapshot[]; selection: ModelSelection; }
export interface AvatarBody { base64: string; }
export interface AgentBody { name: string; role: string; provider: string; adapter: string; commandName: string; }
export interface Ok { ok?: boolean; }
export interface CacheEnvelope { scope: string; value: string; }
export interface ConfirmBody { confirm: string; }
export interface NativeHelp { id: string; question: string; checkpoint: string; acceptance: string; state: string; version: number; }
export interface NativeAgreementValue { handoffAgents: string[]; }
export interface NativeAgreement { canManage: boolean; value: NativeAgreementValue; }
export interface HelpDecision { version: number; action: string; reason: string; agentId?: string; }
export interface FriendRequest { id: string; sender_id: string; recipient_id: string; person: Person; state: string; }
export interface SocialState { account: string; friends: Person[]; incoming: FriendRequest[]; outgoing: FriendRequest[]; }
export interface FriendLookup { person: Person; friend: boolean; pending: FriendRequest | null; }
export interface FriendCode { content: string; expires: number; account: string; }
export interface FriendQuery { query: string; }
export interface FriendTarget { userId: string; }
export interface FriendAction { action: string; }
export interface ChannelMembersBody { add: string[]; remove: string[]; }
export interface Commander { id: string; name: string; allowed: boolean; version: number; isOwner: boolean; }
export interface CommandWorkspace { id: string; name: string; device_name: string; owner_id: string; canManage: boolean; members: Commander[]; }
export interface CommanderBody { memberId: string; allowed: boolean; version: number; }
export interface AdoptionLocation { device_name: string; workspace_name: string; }
export interface AdoptionCandidate { id:string; title:string; goal:string; state:string; version:number; agentId:string; fromPolicyVersion:number; location:AdoptionLocation|null; checkpoint:string; lastOutcome:string|null; eligible:boolean; reason:string|null; }
export interface AdoptionAgreement { goal:string; constraints:string; acceptance:string; }
export interface AdoptionHistory { id:string; task_id:string; from_policy_version:number; to_policy_version:number; reason:string; created:number; }
export interface AdoptionOverview { policyVersion:number; enabled:boolean; canManage:boolean; agreement:AdoptionAgreement|null; candidates:AdoptionCandidate[]; more:boolean; history:AdoptionHistory[]; }
export interface AdoptionBody { version:number; policyVersion:number; requestId:string; goal:string; checkpoint:string; reason:string; confirm:boolean; }
export interface VerificationCheck { id:string;name:string;kind:string; }
export interface NativeVerificationProfile { id:string;name:string;profileHash:string;revision:number;sources:string[];checks:VerificationCheck[];timeoutMs:number;maxBytes:number;maxFiles:number; }
export interface NativeVerificationWorkspace {workspaceId:string;workspaceName:string;deviceId:string;ownerId:string;canManage:boolean;version:number;enabled:boolean;autoAccept:boolean;profile:NativeVerificationProfile|null;}
export interface VerificationPermissionBody {version:number;profileHash:string;enabled:boolean;autoAccept:boolean;}
export interface VerificationCheckResult {id:string;kind:string;status:string;exitCode:number|null;}
export interface VerificationReceipt {subjectHash:string|null;fileCount:number;checks:VerificationCheckResult[];error:string|null;}
export interface NativeVerificationEvidence {id:string;state:string;profile:NativeVerificationProfile;autoAccept:boolean;deviceName:string;receipt:VerificationReceipt|null;}
export interface NativeTaskAction {version:number;action:string;}
export interface BackupDevice {id:string;name:string;platform:string;last_seen:number;}
export interface BackupDelivery {target:string;state:string;attempts:number;verified:number;error:string|null;}
export interface BackupJob {id:string;created:number;state:string;sha256:string|null;bytes:number;keyId:string|null;fileCount:number;sourceBytes:number;error:string|null;confirmed:number;deliveries:BackupDelivery[];}
export interface BackupNotice {id:string;jobId:string|null;code:string;created:number;isRead:number;}
export interface BackupState {configured:boolean;keyId:string|null;version:number;enabled:boolean;familyDeviceId:string|null;cloudConfigured:boolean;cloudEnabled:boolean;cloudExtraCostAllowed:boolean;nextDue:number;maxBytes:number;busy:boolean;devices:BackupDevice[];jobs:BackupJob[];notices:BackupNotice[];}
export interface BackupPolicyBody {version:number;enabled:boolean;familyDeviceId:string|null;cloudEnabled:boolean;cloudExtraCostAllowed:boolean;costConfirmation?:string;}
export interface BackupCreateBody {version:number;}
export interface BackupRestoreReceipt {revision:number;id:string;keyId:string|null;sha256:string|null;bytes:number;confirmed:number;}

export interface RegistrationVerify {email:string;code:string;}
export interface RegistrationProof {registrationToken:string;}
export interface RegistrationBody {email:string;password:string;registrationToken:string;language:string;}

export interface PlatformHealth {ok:boolean;version:string;mode:string;}

export interface TargetKey {agentId:string;workspaceId:string;grantVersion:number;}
export interface TargetRights {read:boolean;write:boolean;execute:boolean;mcp:boolean;autoApprove?:boolean;}
export interface ComputerTarget extends TargetKey {
  agentName:string;deviceName:string;workspaceName:string;projectName:string;channelId:string;
  online:boolean;rights:TargetRights;
  isOwner?:boolean;autoApprove?:boolean;approvalVersion?:number;
  handoffs?:AgentHandoff[];
}
export interface AgentHandoff {
  fromAgentId:string;fromAgentName:string;fromGrantVersion:number;version:number;
  enabled:boolean;autoApprove:boolean;canAutoApprove:boolean;
}
export interface HandoffChange extends TargetKey {
  channelId:string;fromAgentId:string;fromGrantVersion:number;version:number;enabled:boolean;
  autoApprove:boolean;confirmHandoff:boolean;confirmAutoApprove:boolean;
}
export interface WorkSession {
  id:string;title:string;updated:number;notes:string;summary:string;turns:number;compactCount:number;native:boolean;
  linked?:boolean;stale?:boolean;
}
export interface WorkSessions {
  currentId:string;sessions:WorkSession[];sharedNotes:string;personalNotes:string;
  provider?:string;installationId?:string;
  canEditPersonal:boolean;canEditShared:boolean;group:boolean;revision:number;
}
export interface WorkScope {channelId:string;agentId:string;workspaceId:string;}
export interface WorkChange extends WorkScope {
  revision:number;action:string;id?:string;title?:string;notes?:string;sharedNotes?:string;personalNotes?:string;
}
export interface ChatApprovalChange extends TargetKey {
  channelId:string;approvalVersion:number;enabled:boolean;confirmAutoApprove:boolean;
}
export interface TargetList {targets:ComputerTarget[];}
export interface LiveRequest {
  requesterName?:string;ownerName?:string;
  id:string;jobId:string;sourceMessageId:string;channelId:string;agentName:string;deviceName:string;
  workspaceName:string;kind:string;prompt:string;expires:number;image?:string;target?:string;
}
export interface LiveReply {decision:string; value?:string;}
