export {};
type LocalSessionRequest = {
  id: string;
  channelId: string;
  workspaceId: string;
  agentId: string;
  nativeKey: string;
  group: boolean;
  provider: string;
  threadId?: string;
  nativeThread?: string;
};
declare global {
  interface Window {
    threeBodyDesktop?: {
      deskShare?: (action: "status" | "stop") => Promise<{
        phase: "off" | "connecting" | "sharing" | "unavailable";
        expires?: number;
        canTap?: boolean;
        online?: boolean;
        guest?: boolean;
        viewerName?: string;
        reason?:
          "disconnected" | "expired" | "network" | "uncertain" | "protected";
      }>;
      accountVault?: (
        action: "list" | "add" | "open" | "remove" | "secure" | "revoke",
        input: {
          agentId: string;
          channelId: string;
          workspaceId: string;
          id?: string;
          alias?: string;
          site?: string;
        },
      ) => Promise<{
        items: {
          id: string;
          alias: string;
          site: string;
          stale: boolean;
          hasLogin?: boolean;
          delegated?: boolean;
        }[];
        canOpen: boolean;
        code?: string;
      }>;
      workThread?: {
        (
          action: "list",
          input: LocalSessionRequest,
        ): Promise<{ id: string; title: string; updatedAt: number }[]>;
        (
          action: "bind" | "unlink",
          input: LocalSessionRequest,
        ): Promise<{ nativeThread?: string; ok?: boolean }>;
      };
      unread?: (count: number) => Promise<void>;
      notifyDirect?: (channelId: string, language: string) => Promise<boolean>;
      dismissDirect?: (channelId?: string) => Promise<void>;
      onDirectOpen?: (callback: (channelId: string) => void) => () => void;
      chat?: (
        job: import("./discussion-sync").DesktopDiscussion,
      ) => Promise<{ ok: boolean; body: string; read: boolean }>;
      onChatRead?: (
        callback: (notice: { id: string; leaseId: string }) => void,
      ) => () => void;
      action: (
        action: "minimize" | "maximize" | "pin" | "hide" | "close" | "resident",
      ) => Promise<{ maximized: boolean; pinned: boolean; resident: boolean }>;
      state: () => Promise<{
        maximized: boolean;
        pinned: boolean;
        resident: boolean;
      }>;
      inspectProviders: () => Promise<{
        installationId: string;
        chatProviders?: string[];
        computerProtocol?: number;
        mcpProtocol?: number;
        snapshots: import("./control-types").ProviderSnapshot[];
      }>;
      pickDirectory?: (channelId: string) => Promise<{
        installationId: string;
        localId: string;
        path: string;
        name: string;
        channelId: string;
      } | null>;
      device: () => Promise<{
        id: string;
        name: string;
        platform: string;
        clientVersion?: string;
      }>;
      connection: () => Promise<{ url: string | null }>;
      saveConnection: (
        url: string,
      ) => Promise<{ saved: boolean; restartRequired: boolean }>;
    };
  }
}
