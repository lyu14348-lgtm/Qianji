import { api, getApiUser, getAccountEpoch } from "./api";
import { deliverDesktopReceipt } from "./desktop-receipt";
let pending = false;
const running = new Set<string>();
export async function syncDiscussions() {
  const desktop = window.threeBodyDesktop,
    owner = getApiUser();
  if (pending || running.size >= 3 || !owner || !desktop?.chat) return;
  const epoch = getAccountEpoch();
  const current = () => getApiUser() === owner && getAccountEpoch() === epoch;
  pending = true;
  let device: Awaited<ReturnType<typeof desktop.device>>;
  let job: DesktopDiscussion | null;
  try {
    device = await desktop.device();
    if (!current()) return;
    const result = await api<{ job: DesktopDiscussion | null }>(
      "/discussions/claim",
      "POST",
      { installationId: device.id },
      { signal: AbortSignal.timeout(15000) },
    );
    job = result.job;
    if (!job || !current()) return;
    running.add(job.id);
  } finally {
    pending = false;
  }
  void syncDiscussions().catch(() => {});
  const heartbeat = setInterval(() => {
    if (current())
      void api(`/discussions/${job.id}/heartbeat`, "POST", {
        leaseId: job.leaseId,
        installationId: device.id,
      }).catch(() => {});
  }, 30000);
  try {
    let acknowledged = false;
    const unsubscribe = desktop.onChatRead?.((notice) => {
      if (
        acknowledged ||
        !current() ||
        notice.id !== job.id ||
        notice.leaseId !== job.leaseId
      )
        return;
      acknowledged = true;
      void api(`/discussions/${job.id}/read`, "POST", {
        leaseId: job.leaseId,
        installationId: device.id,
      }).catch(() => {});
    });
    let answer;
    try {
      answer = await desktop
        .chat(job)
        .catch(() => ({ ok: false, read: false, body: "" }));
    } finally {
      unsubscribe?.();
    }
    const receipt = {
      ...answer,
      leaseId: job.leaseId,
      installationId: device.id,
    };
    await deliverDesktopReceipt(
      (signal) =>
        api(`/discussions/${job.id}/complete`, "POST", receipt, { signal }),
      current,
    );
  } finally {
    clearInterval(heartbeat);
    running.delete(job.id);
  }
}
export type DesktopDiscussion = {
  id: string;
  leaseId: string;
  agentId: string;
  name: string;
  role?: string;
  provider: string;
  model: string;
  channelId: string;
  sourceMessageId: string;
  context: unknown[];
  requesterId?: string;
  participants?: { id: string; name: string; kind: string }[];
  computerAccess?: {
    workspaceId: string;
    localId: string;
    ownerId: string;
    channelId: string;
    grantId: string;
    version: number;
    rights: { read: boolean; write: boolean; execute: boolean; mcp?: boolean };
    name: string;
    deviceName: string;
  };
};
