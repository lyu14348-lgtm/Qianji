import { DirectAlerts } from "./DirectAlerts";
import { InterfaceUpdate } from "./InterfaceUpdate";
import { ChatImage } from "./ChatImage";
import { useChatScroll } from "./use-chat-scroll";
import { ComputerAccessPanel } from "./ComputerAccessPanel";
import { Avatar } from "./Avatar";
import { WorkSessions } from "./WorkSessions";
import { version as appVersion } from "../package.json";
import "./personal.css";
import { NotificationHistory } from "./NotificationHistory";
import { AuthScreen } from "./AuthScreen";
import {
  t as tr,
  useLanguage,
  setLanguage as changeLanguage,
  getLanguage,
} from "./i18n";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BackupPanel } from "./BackupPanel";
import {
  ChatsCircle,
  Bell,
  UserCircle,
  GearSix,
  UserPlus,
  NotePencil,
  MagnifyingGlass,
  ArrowLeft,
  DotsThree,
  PaperPlaneTilt,
  Smiley,
  Paperclip,
  X,
  UsersThree,
  BookOpen,
  Check,
  CheckCircle,
  File,
  DownloadSimple,
  CaretRight,
  Browsers,
  Monitor,
  Robot,
  Palette,
  Sun,
  Moon,
  Desktop,
  SignOut,
  ShieldCheck,
  WarningCircle,
  ArrowClockwise,
  LinkSimple,
  FolderSimple,
  CheckSquare,
  Info,
  Copy,
} from "@phosphor-icons/react";
import { api, ApiError, storage, setApiUser } from "./api";
import type {
  Appearance,
  Member,
  Mention,
  Attachment,
  Message,
  Channel,
  State,
  Draft,
  Pending,
} from "./types";
import "./style.css";
import { AgentPanel, DevicePanel, TaskPanel } from "./ControlPanels";
import {
  AccountPanel,
  AgentEditor,
  MemoryPanel,
  ChannelSettings,
  PasswordRecovery,
} from "./ProfilePanels";
import { EmojiPicker } from "./EmojiPicker";
import { syncLocalProviders } from "./provider-sync";
import { syncDiscussions } from "./discussion-sync";
import { useMessageReads } from "./message-reads";
import { MessageReceipts } from "./MessageReceipts";
import {
  ExecutionPicker,
  ExecutionReceipt,
  useExecutionTargets,
} from "./ExecutionTarget";
import { TaskRequestDetail, TaskRequests } from "./TaskInteractions";
import { registerClientDevice } from "./client-device";
import { WindowBar } from "./WindowBar";
import { ConnectionPanel } from "./ConnectionPanel";
import { FriendsPanel } from "./SocialPanels";
const initialAppearance: Appearance = {
  mode: "system",
  accent: "ocean",
  reduceTransparency: false,
  reduceMotion: false,
  version: 0,
};
const blank = (): Draft => ({ body: "", mentions: [], attachments: [] });
const formatTime = (date: string) =>
  new Date(date).toLocaleTimeString(
    getLanguage() === "en" ? "en-GB" : "zh-CN",
    {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Singapore",
    },
  );
const fileSize = (n: number) =>
  n < 1024
    ? n + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KB"
      : (n / 1048576).toFixed(1) + " MB";
const appearanceKey = "tb:appearance";
function IconButton({
  title,
  children,
  onClick,
  className = "",
}: React.PropsWithChildren<{
  title: string;
  onClick?: () => void;
  className?: string;
}>) {
  return (
    <button
      className={"icon-button " + className}
      title={title}
      aria-label={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
function MessageBody({ message }: { message: Message }) {
  const tokens = [...message.mentions].sort((a, b) => a.start - b.start);
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const [i, t] of tokens.entries()) {
    parts.push(message.body.slice(cursor, t.start));
    parts.push(<mark key={i}>{message.body.slice(t.start, t.end)}</mark>);
    cursor = t.end;
  }
  parts.push(message.body.slice(cursor));
  return <div className="message-text">{parts}</div>;
}
export default function App() {
  const language = useLanguage();
  const [appearance, setAppearance] = useState<Appearance>(() =>
    storage.get(appearanceKey, initialAppearance),
  );
  const [systemDark, setSystemDark] = useState(
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [auth, setAuth] = useState<
    "loading" | "setup" | "login" | "invite" | "ready"
  >("loading");
  useEffect(() => {
    if (auth !== "ready") return;
    void registerClientDevice().catch(() => {});
    const timer = setInterval(
      () => void registerClientDevice().catch(() => {}),
      30000,
    );
    return () => clearInterval(timer);
  }, [auth]);
  const [state, setState] = useState<State | null>(null);
  const messageUnread = auth === "ready" ? state?.me.messageUnread || 0 : 0;
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    const count = messageUnread > 99 ? "99+" : messageUnread;
    document.title = (count ? "(" + count + ") " : "") + tr("千机 · Qianji");
  }, [language, messageUnread]);
  const [page, setPage] = useState<"messages" | "notifications" | "me">(
    "messages",
  );
  useEffect(() => {
    if (auth !== "ready" || !window.threeBodyDesktop?.chat) return;
    const tick = () => void syncDiscussions().catch(() => {});
    tick();
    const timer = setInterval(tick, 2000);
    return () => clearInterval(timer);
  }, [auth]);
  useEffect(() => {
    if (auth !== "ready") return;
    let active = true;
    const sync = () => {
      if (active) void syncLocalProviders().catch(() => {});
    };
    sync();
    const timer = setInterval(sync, 120000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [auth]);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [mobileChat, setMobileChat] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [messageEpoch, setMessageEpoch] = useState(0);
  const [query, setQuery] = useState("");
  const [chatQuery, setChatQuery] = useState("");
  const [showChatSearch, setShowChatSearch] = useState(false);
  const [sheet, setSheet] = useState<
    | null
    | "group"
    | "create"
    | "appearance"
    | "agents"
    | "devices"
    | "access"
    | "request"
    | "software"
    | "files"
    | "tasks"
    | "invite"
    | "account"
    | "memory"
    | "advanced"
    | "connection"
    | "friends"
    | "backups"
  >(null);
  const [toast, setToast] = useState("");
  const [sheetTrail, setSheetTrail] = useState<(typeof sheet)[]>([]);
  const [requestId, setRequestId] = useState("");
  const requests = (state?.interactions || []).filter(
    (item) => item.expires > Date.now(),
  );
  const selectedRequest = requests.find((r) => r.id === requestId);
  useEffect(() => {
    if (sheet === "request" && !selectedRequest) {
      setSheet(null);
      setRequestId("");
    }
  }, [sheet, selectedRequest]);
  const [online, setOnline] = useState(false);
  const [clientVersion, setClientVersion] = useState("");
  useEffect(() => {
    if (!window.threeBodyDesktop?.device) return;
    let active = true;
    void window.threeBodyDesktop
      .device()
      .then(({ clientVersion }) => {
        if (active && clientVersion) setClientVersion(clientVersion);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const [refreshError, setRefreshError] = useState("");
  const [draft, setDraft] = useState<Draft>(blank);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [composerError, setComposerError] = useState("");
  const [picker, setPicker] = useState<{
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState(0);
  const [emoji, setEmoji] = useState(false);
  const [caret, setCaret] = useState(0);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<number | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const [compactChat, setCompactChat] = useState(
    () => matchMedia("(max-width: 760px)").matches,
  );
  useLayoutEffect(() => {
    const mq = matchMedia("(max-width: 760px)");
    const update = () => setCompactChat(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const chatVisible =
    auth === "ready" && page === "messages" && (!compactChat || mobileChat);
  useMessageReads(
    logRef,
    messages,
    channelId,
    state?.me.id,
    chatVisible && !sheet,
    refresh,
  );
  const composing = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [listWidth, setListWidth] = useState(() =>
    storage.get("tb:list-width", 310),
  );
  const [formBusy, setFormBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<"group" | "direct">("group");
  const [newMembers, setNewMembers] = useState<string[]>([]);
  const [generatedInvite, setGeneratedInvite] = useState("");
  const appearanceBusy = useRef(false);
  const [appearanceSaving, setAppearanceSaving] = useState(false);
  const channel = state?.channels.find((c) => c.id === channelId);
  const groupMembers =
    state?.members
      .filter((m) => channel?.members.includes(m.id))
      .map((m) =>
        m.kind === "agent"
          ? { ...m, role: channel?.roles?.[m.id] ?? m.role }
          : m,
      ) || [];
  const agentChat =
    !!channel &&
    !channel.dissolved &&
    groupMembers.some((m) => m.kind === "agent");
  const [workAgent, setWorkAgent] = useState("");
  const [reviewWorkspace, setReviewWorkspace] = useState("");
  function openWork(agent: string, review = "") {
    setWorkAgent(agent);
    setReviewWorkspace(review);
  }
  useEffect(() => {
    openWork("");
  }, [channelId, state?.me.id, page]);
  const execution = useExecutionTargets(
    state?.me.id,
    agentChat ? channel?.id : undefined,
    chatVisible && !sheet,
    messageEpoch,
    channel?.kind === "direct",
  );
  const candidates = [
    ...(channel?.kind === "group"
      ? [
          {
            id: "all",
            name: tr("所有人"),
            kind: "all",
            role: tr("提醒本群所有成员"),
          },
        ]
      : []),
    ...groupMembers,
  ].filter(
    (m) =>
      m.name.toLowerCase().includes((picker?.query || "").toLowerCase()) ||
      (m.id === "all" &&
        ["all", "everyone", "所有人"].some((alias) =>
          alias.includes((picker?.query || "").toLowerCase()),
        )),
  );
  const unread =
    requests.length +
    (state?.me.activityUnread !== undefined
      ? state.me.activityUnread
      : (state?.me.backupUnread || 0) +
        (state?.me.computerPending || 0) +
        (state?.notifications.filter((n) => !n.is_read).length || 0) +
        (state?.social?.incoming.length || 0));
  const desktopUnread = state && auth === "ready" ?
    unread + (state.me.messageUnread ?? state.channels.reduce((sum,c)=>sum+(c.unread||0),0)) : 0;
  useEffect(() => {
    void window.threeBodyDesktop?.unread?.(desktopUnread).catch(() => {});
  }, [desktopUnread]);
  const draftKey =
    state && channelId ? `tb:draft:${state.me.id}:${channelId}` : null;
  const pendingKey =
    state && channelId ? `tb:pending:${state.me.id}:${channelId}` : null;
  const showToast = (text: string) => setToast(text);
  function applyAppearance(a: Appearance) {
    setAppearance(a);
    try {
      storage.put(appearanceKey, a);
    } catch {
      /* in-memory fallback; server remains authoritative */
    }
  }
  useLayoutEffect(() => {
    const el = document.documentElement;
    el.dataset.mode =
      appearance.mode === "system"
        ? systemDark
          ? "dark"
          : "light"
        : appearance.mode;
    el.dataset.accent = appearance.accent;
    el.dataset.theme = appearance.theme || "classic";
    el.dataset.transparency = appearance.reduceTransparency
      ? "reduced"
      : "normal";
    el.dataset.motion = appearance.reduceMotion ? "reduced" : "normal";
  }, [appearance, systemDark]);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const listener = () => setSystemDark(mq.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(t);
  }, [toast]);
  useLayoutEffect(() => {
    if (!sheet) return;
    const prior = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>("[role=dialog]");
    const siblings = Array.from(
      document.querySelector(".app-shell")?.children || [],
    ).filter(
      (el) =>
        !el.classList.contains("modal-backdrop") &&
        !el.classList.contains("toast") &&
        !el.classList.contains("direct-alert"),
    ) as HTMLElement[];
    siblings.forEach((el) => {
      el.inert = true;
    });
    const selector =
      'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]';
    dialog?.querySelector<HTMLElement>(selector)?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        backSheet();
      }
      if (event.key !== "Tab" || !dialog) return;
      const nodes = Array.from(
        dialog.querySelectorAll<HTMLElement>(selector),
      ).filter((el) => el.offsetParent !== null);
      if (!nodes.length) return;
      const first = nodes[0],
        last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      siblings.forEach((el) => {
        el.inert = false;
      });
      if (prior?.isConnected) prior.focus();
    };
  }, [sheet, sheetTrail]);
  useLayoutEffect(() => {
    if (pendingSelection.current === null || !textRef.current) return;
    const pos = pendingSelection.current;
    pendingSelection.current = null;
    textRef.current.focus();
    textRef.current.setSelectionRange(pos, pos);
    setCaret(pos);
  }, [draft.body, sheet]);
  const refreshRevision = useRef(0);
  async function refresh() {
    const stamp = ++refreshRevision.current;
    let s: State;
    try {
      s = await api<State>("/state");
    } catch (error) {
      if (
        stamp === refreshRevision.current &&
        error instanceof ApiError &&
        error.status === 401
      ) {
        setApiUser(null);
        setState(null);
        setAuth("login");
        setSheet(null);
        setRequestId("");
        setSheetTrail([]);
        setToast("");
        setDraft(blank());
        setPending(null);
        setMessages([]);
        setChannelId(null);
      }
      throw error;
    }
    if (stamp !== refreshRevision.current) return s;
    setApiUser(s.me.id);
    setState(s);
    if (s.me.language) changeLanguage(s.me.language);
    applyAppearance(s.appearance);
    setChannelId((old) =>
      s.channels.some((c) => c.id === old) ? old : s.channels[0]?.id || null,
    );
    setRefreshError("");
    setMessageEpoch((e) => e + 1);
    return s;
  }
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const b = await api<{
          needsSetup: boolean;
          emailRequired: boolean;
          setupTokenRequired?: boolean;
        }>("/bootstrap");
        if (!live) return;
        if (b.needsSetup) {
          setAuth("setup");
          return;
        }
        try {
          await refresh();
          if (live) setAuth("ready");
        } catch {
          if (live) setAuth("login");
        }
      } catch (e) {
        setRefreshError(String(e));
        setAuth("login");
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (auth !== "ready") return;
    const events = new EventSource("/api/events");
    const checkSession = () => void refresh().catch(() => {});
    window.addEventListener("three-body:check-session", checkSession);
    events.addEventListener("ready", () => setOnline(true));
    events.addEventListener("changed", () => {
      refresh().catch((e) => setRefreshError(e.message));
    });
    events.onerror = () => {
      setOnline(false);
      setRefreshError(tr("连接中断，正在重新连接"));
    };
    events.onopen = () => {
      refresh().catch((e) => setRefreshError(e.message));
    };
    return () => {
      events.close();
      window.removeEventListener("three-body:check-session", checkSession);
      setOnline(false);
    };
  }, [auth]);
  useEffect(() => {
    if (!channelId || auth !== "ready") return;
    let active = true;
    api<Message[]>(`/channels/${channelId}/messages`)
      .then((m) => {
        if (active) setMessages(m);
      })
      .catch((e) => {
        if (active) setComposerError(e.message);
      });
    return () => {
      active = false;
    };
  }, [channelId, messageEpoch, auth]);
  useEffect(() => {
    setMessages([]);
    setDraft(draftKey ? storage.get(draftKey, blank()) : blank());
    setPending(
      pendingKey ? storage.get<Pending | null>(pendingKey, null) : null,
    );
    setComposerError("");
    setPicker(null);
    setEmoji(false);
    setChatQuery("");
    setShowChatSearch(false);
  }, [draftKey, pendingKey]);
  useChatScroll(logRef, messages, channelId, chatVisible, state?.me.id);
  useEffect(() => {
    if (textRef.current) {
      textRef.current.style.height = "auto";
      textRef.current.style.height =
        Math.min(180, textRef.current.scrollHeight) + "px";
    }
  }, [draft.body]);
  function saveDraft(next: Draft) {
    setDraft(next);
    if (draftKey)
      try {
        storage.put(draftKey, next);
      } catch {
        setComposerError(tr("本机草稿保存失败，请检查浏览器存储空间"));
      }
  }
  function detectPicker(value: string, pos: number) {
    if (channel?.kind !== "group") {
      setPicker(null);
      return;
    }
    const before = value.slice(0, pos);
    const match = /@([^\s@]*)$/.exec(before);
    if (match) {
      setPicker({
        start: pos - match[1].length - 1,
        end: pos,
        query: match[1],
      });
      setSelectedCandidate(0);
      setEmoji(false);
    } else setPicker(null);
  }
  function changeText(value: string, pos: number) {
    const old = draft.body;
    let prefix = 0;
    while (
      prefix < old.length &&
      prefix < value.length &&
      old[prefix] === value[prefix]
    )
      prefix++;
    let tail = 0;
    while (
      tail < old.length - prefix &&
      tail < value.length - prefix &&
      old[old.length - 1 - tail] === value[value.length - 1 - tail]
    )
      tail++;
    const oldEnd = old.length - tail;
    const delta = value.length - old.length;
    const mentions = draft.mentions.flatMap((m) =>
      m.end <= prefix
        ? [m]
        : m.start >= oldEnd
          ? [{ ...m, start: m.start + delta, end: m.end + delta }]
          : [],
    );
    saveDraft({ ...draft, body: value, mentions });
    setCaret(pos);
    detectPicker(value, pos);
  }
  function insertMention(candidate: { id: string; name: string }) {
    if (!channel || pending) return;
    const start = picker?.start ?? textRef.current?.selectionStart ?? caret;
    const end = picker?.end ?? textRef.current?.selectionEnd ?? caret;
    const token = "@" + candidate.name;
    const added = token + " ";
    const body = draft.body.slice(0, start) + added + draft.body.slice(end);
    const delta = added.length - (end - start);
    const mentions = draft.mentions.flatMap((m) =>
      m.end <= start
        ? [m]
        : m.start >= end
          ? [{ ...m, start: m.start + delta, end: m.end + delta }]
          : [],
    );
    mentions.push({
      kind: candidate.id === "all" ? "all" : "member",
      ...(candidate.id === "all" ? {} : { memberId: candidate.id }),
      start,
      end: start + token.length,
    });
    pendingSelection.current = start + added.length;
    saveDraft({ ...draft, body, mentions });
    setPicker(null);
    setEmoji(false);
  }
  function avatarMention(member: Member | undefined) {
    if (!member || channel?.kind !== "group") return;
    setPicker(null);
    const pos = textRef.current?.selectionStart ?? draft.body.length;
    const start = pos;
    const prefix = pos > 0 && !/\s/.test(draft.body[pos - 1]) ? " " : "";
    const text = prefix + "@" + member.name + " ";
    const mentions = draft.mentions
      .filter((m) => !(m.start < pos && m.end > pos))
      .map((m) =>
        m.start >= pos
          ? { ...m, start: m.start + text.length, end: m.end + text.length }
          : m,
      );
    mentions.push({
      kind: "member",
      memberId: member.id,
      start: start + prefix.length,
      end: start + prefix.length + member.name.length + 1,
    });
    pendingSelection.current = pos + text.length;
    saveDraft({
      ...draft,
      body: draft.body.slice(0, pos) + text + draft.body.slice(pos),
      mentions,
    });
  }
  function openExecutionPicker(guided = false) {
    setPicker(null);
    setEmoji(false);
    execution.openPicker(guided);
  }
  async function deliver(item: Pending) {
    if (
      (item.computerTarget || item.discussionOnly) &&
      (execution.error || execution.loading)
    ) {
      setComposerError(tr("请先核对执行电脑和授权，再发送这条消息。"));
      execution.reload();
      return;
    }
    setBusy(true);
    setComposerError("");
    try {
      await api(`/channels/${item.channelId}/messages`, "POST", {
        body: item.body,
        mentions: item.mentions,
        attachments: item.attachments.map((a) => a.id),
        requestId: item.requestId,
        ...(item.computerTarget ? { computerTarget: item.computerTarget } : {}),
        ...(item.discussionOnly ? { discussionOnly: true } : {}),
      });
      if (pendingKey) storage.remove(pendingKey);
      setPending(null);
      saveDraft(blank());
      await refresh().catch((e) =>
        setRefreshError(tr("消息已接收，刷新暂时失败：") + e.message),
      );
    } catch (e) {
      if (
        e instanceof ApiError &&
        [400, 403, 404, 409, 413].includes(e.status)
      ) {
        if (pendingKey) storage.remove(pendingKey);
        setPending(null);
        if (e.status === 409) {
          execution.reload();
          if (agentChat && channel?.kind === "direct" && !item.discussionOnly)
            openExecutionPicker(true);
        }
        setComposerError(e.message + tr("；草稿已保留，请修改后发送"));
      } else
        setComposerError((e as Error).message + tr("；消息保留在本机待发送"));
    } finally {
      setBusy(false);
    }
  }
  async function send() {
    if (
      !state ||
      !channel ||
      busy ||
      uploading ||
      (!draft.body.trim() && !draft.attachments.length)
    )
      return;
    if (pending) {
      await deliver(pending);
      return;
    }
    const directAgent = agentChat && channel.kind === "direct";
    if (
      agentChat &&
      (execution.stale ||
        (directAgent &&
          !execution.target &&
          !execution.discussionOnly &&
          execution.targets.length > 1))
    ) {
      openExecutionPicker(true);
      return;
    }
    if (
      (directAgent || execution.target || execution.discussionOnly) &&
      (execution.error || execution.loading)
    ) {
      openExecutionPicker(true);
      if (execution.error) execution.reload();
      return;
    }
    const item = {
      ...draft,
      requestId: crypto.randomUUID(),
      channelId: channel.id,
      userId: state.me.id,
      ...(agentChat && execution.sendTarget
        ? { computerTarget: execution.sendTarget }
        : {}),
      ...(agentChat && execution.discussionOnly
        ? { discussionOnly: true }
        : {}),
    };
    try {
      storage.put(pendingKey!, item);
    } catch {
      setComposerError(tr("无法保存待发送消息，已停止提交"));
      return;
    }
    setPending(item);
    await deliver(item);
  }
  async function filesSelected(files: FileList | null) {
    if (!files || !channel || pending) return;
    const target = channel.id;
    setUploading(true);
    setPicker(null);
    setEmoji(false);
    try {
      const added: Attachment[] = [];
      if (draft.attachments.length + files.length > 10)
        throw new Error(tr("每条消息最多10个附件"));
      for (const file of Array.from(files)) {
        if (file.size > 10 * 1024 * 1024)
          throw new Error(tr("单个文件最大10 MB"));
        const r = await fetch(`/api/channels/${target}/files`, {
          method: "POST",
          headers: {
            "X-TB-Request": "1",
            "X-File-Name": encodeURIComponent(file.name),
            "Content-Type": "application/octet-stream",
          },
          body: file,
        });
        const a = await r.json();
        if (!r.ok) throw new Error(a.error);
        added.push(a);
      }
      if (channelId === target)
        saveDraft({
          ...draftRef.current,
          attachments: [...draftRef.current.attachments, ...added],
        });
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = "";
    }
  }
  async function saveAppearance(next: Appearance) {
    if (appearanceBusy.current) {
      showToast(tr("正在保存上一项外观设置，请稍候"));
      return;
    }
    appearanceBusy.current = true;
    setAppearanceSaving(true);
    const prior = appearance;
    applyAppearance(next);
    try {
      const saved = await api<Appearance>("/preferences", "PUT", next);
      applyAppearance(saved);
      showToast(tr("外观已保存"));
    } catch (e) {
      applyAppearance(prior);
      showToast((e as Error).message);
      await refresh().catch(() => {});
    } finally {
      appearanceBusy.current = false;
      setAppearanceSaving(false);
    }
  }
  function openConversation(id: string) {
    if (busy || uploading) {
      showToast(tr("请等待当前提交完成"));
      return;
    }
    setChannelId(id);
    setMobileChat(true);
    setPage("messages");
    setSheet(null);
  }
  function resize(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId);
    const x = e.clientX;
    const width = listWidth;
    const move = (event: PointerEvent) =>
      setListWidth(Math.max(250, Math.min(440, width + event.clientX - x)));
    const end = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", end);
  }
  useEffect(() => {
    storage.put("tb:list-width", listWidth);
  }, [listWidth]);
  async function createChannel(e: React.FormEvent) {
    e.preventDefault();
    setFormBusy(true);
    try {
      const result = await api<{
        id: string;
      }>("/channels", "POST", {
        name:
          newKind === "direct"
            ? state?.members.find((m) => m.id === newMembers[0])?.name ||
              "Direct message"
            : newName,
        kind: newKind,
        members: newMembers,
      });
      await refresh();
      openConversation(result.id);
      setNewName("");
      setNewMembers([]);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setFormBusy(false);
    }
  }
  async function startPrivate(member: Member) {
    if (
      !state ||
      member.id === state.me.id ||
      member.kind === "system" ||
      formBusy
    )
      return;
    setFormBusy(true);
    try {
      const result = await api<{ id: string }>("/channels", "POST", {
        name: member.name,
        kind: "direct",
        members: [member.id],
      });
      await refresh();
      openConversation(result.id);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setFormBusy(false);
    }
  }
  async function logout() {
    if (busy || uploading) {
      showToast(tr("请等待当前提交完成后退出"));
      return;
    }
    await api("/logout", "POST");
    refreshRevision.current++;
    setApiUser(null);
    setState(null);
    setAuth("login");
    setSheet(null);
    setRequestId("");
    setSheetTrail([]);
    setToast("");
    setDraft(blank());
    setPending(null);
    setMessages([]);
    setChannelId(null);
    applyAppearance(initialAppearance);
  }
  useEffect(() => {
    if (import.meta.env.MODE !== "android") return;
    function back(event: Event) {
      if (event.defaultPrevented) return;
      const modal = Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(-1);
      if (modal) {
        if (modal.dispatchEvent(new Event("cancel", { cancelable: true }))) modal.close();
      } else if (document.querySelector<HTMLButtonElement>(".auth-back")) {
        document.querySelector<HTMLButtonElement>(".auth-back")?.click();
      } else if (sheet) backSheet();
      else if (mobileChat) setMobileChat(false);
      else if (page !== "messages") setPage("messages");
      else return;
      event.preventDefault();
    }
    window.addEventListener("qianji-back",back);
    return () => window.removeEventListener("qianji-back",back);
  }, [sheet, sheetTrail, mobileChat, page]);
  function backSheet() {
    setSheet(sheetTrail[sheetTrail.length - 1] || null);
    setSheetTrail((old) => old.slice(0, -1));
  }
  function showSheet(value: typeof sheet) {
    if (value && sheet && value !== sheet)
      setSheetTrail((old) => [...old, sheet]);
    else if (!sheet) setSheetTrail([]);
    setSheet(value);
    setGeneratedInvite("");
  }
  function openRequest(id: string) {
    setRequestId(id);
    showSheet("request");
  }
  const sortedChannels = [...(state?.channels || [])]
    .filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) =>
      (b.last?.created || b.created).localeCompare(
        a.last?.created || a.created,
      ),
    );
  if (auth !== "ready" || !state)
    return (
      <AuthScreen
        loading={auth === "loading"}
        onAuthenticated={async (notice) => {
          await refresh();
          setAuth("ready");
          if (notice) showToast(notice);
        }}
      />
    );
  return (
    <div
      className={`app-shell glass ${window.threeBodyDesktop ? "desktop-native" : ""} ${mobileChat && page === "messages" ? "chat-open" : ""}`}
      style={{ "--list-width": listWidth + "px" } as React.CSSProperties}
    >
      <WindowBar />
      {clientVersion && (
        <InterfaceUpdate
          paused={!!(sheet || workAgent || uploading || pending || busy || formBusy || appearanceSaving || draft.body || draft.attachments.length)}
        />
      )}
      <aside className="rail">
        <div className="brand">
          <img className="brand-logo" src="/brand-64.png?v=qianji" alt="" />
          <strong>{tr("千机")}</strong>
          {language !== "en" && <small>Qianji</small>}
        </div>
        <nav>
          {(
            [
              ["messages", ChatsCircle, tr("消息")],
              ["notifications", Bell, tr("通知")],
              ["me", UserCircle, tr("我")],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              aria-label={label}
              className={`nav-item ${page === id ? "active" : ""}`}
              aria-current={page === id ? "page" : undefined}
              onClick={() => {
                setPage(id);
                setMobileChat(false);
                setSheet(null);
              }}
            >
              <span>
                <Icon size={25} weight="light" />
                {id === "notifications" && unread > 0 && (
                  <b className="badge">{unread > 99 ? "99+" : unread}</b>
                )}
                {id === "messages" && !!state.me.messageUnread && (
                  <b className="badge">
                    {state.me.messageUnread > 99
                      ? "99+"
                      : state.me.messageUnread}
                  </b>
                )}
              </span>
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <button
          className="profile-link"
          onClick={() => {
            setPage("me");
            setSheet(null);
          }}
        >
          <Avatar member={state.me} />
          <span>{state.me.name}</span>
          <GearSix size={19} />
        </button>
      </aside>
      {page === "messages" ? (
        <>
          <aside className="conversation-pane">
            <header>
              <h1 className="mobile-title">{tr("消息")}</h1>
              <label className="search-field">
                <MagnifyingGlass size={20} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={language === "en" ? "Search" : tr("搜索会话")}
                  aria-label={tr("搜索会话")}
                />
              </label>
              <div className="message-shortcuts">
                <IconButton
                  title={tr("添加好友")}
                  onClick={() => showSheet("friends")}
                >
                  <UserPlus size={22} />
                </IconButton>
                <IconButton
                  title={tr("新建会话")}
                  onClick={() => showSheet("create")}
                >
                  <NotePencil size={22} />
                </IconButton>
              </div>
            </header>
            <div className="conversation-list">
              <TaskRequests
                requests={requests.filter(
                  (r) => !chatVisible || r.channelId !== channelId,
                )}
                onOpen={openRequest}
              />
              {!!state.social?.incoming.length && !query && (
                <button
                  className="friend-request-shortcut"
                  onClick={() => showSheet("friends")}
                >
                  <UserPlus size={20} />
                  <span>{tr("好友申请")}</span>
                  <small>
                    {state.social.incoming.length} {tr("待处理")}
                  </small>
                  <CaretRight size={15} />
                </button>
              )}
              {sortedChannels.map((c) => {
                const counterpart = state.members.find(
                  (m) => c.members.includes(m.id) && m.id !== state.me.id,
                );
                return (
                  <button
                    key={c.id}
                    className={
                      "conversation " +
                      (c.id === channelId && chatVisible ? "selected" : "")
                    }
                    onClick={() => openConversation(c.id)}
                  >
                    <Avatar group={c.kind === "group"} member={counterpart} />
                    <span className="conversation-copy">
                      <span className="conversation-line">
                        <strong>{c.name}</strong>
                        {!!c.unread && (
                          <b className="conversation-unread">
                            {c.unread > 99 ? "99+" : c.unread}
                          </b>
                        )}
                        <time>{c.last ? formatTime(c.last.created) : ""}</time>
                      </span>
                      <span className="conversation-preview">
                        {c.last?.body || tr("从第一句话，开始一起协作")}
                      </span>
                    </span>
                  </button>
                );
              })}
              {!sortedChannels.length && (
                <div className="empty compact">
                  <MagnifyingGlass size={30} />
                  <p>{tr("没有找到会话")}</p>
                </div>
              )}
            </div>
            <div className="connection-note">
              <span className={online ? "status-dot online" : "status-dot"} />
              {online ? tr("已连接") : tr("正在连接…")}
            </div>
          </aside>
          <div
            className="resize-handle"
            role="separator"
            aria-label={tr("调整会话列表宽度")}
            aria-orientation="vertical"
            aria-valuenow={listWidth}
            tabIndex={0}
            onPointerDown={resize}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                setListWidth((w) =>
                  Math.min(
                    440,
                    Math.max(250, w + (e.key === "ArrowRight" ? 10 : -10)),
                  ),
                );
              }
            }}
          />
          <main className="chat-pane">
            {channel ? (
              <>
                <header className="chat-header">
                  <IconButton
                    title={tr("返回消息列表")}
                    className="back-button"
                    onClick={() => setMobileChat(false)}
                  >
                    <ArrowLeft size={22} />
                  </IconButton>
                  <button
                    className="chat-identity"
                    onClick={() =>
                      agentChat && channel.kind === "direct"
                        ? openWork(
                            groupMembers.find((m) => m.kind === "agent")!.id,
                          )
                        : showSheet("group")
                    }
                  >
                    <Avatar
                      group={channel.kind === "group"}
                      member={groupMembers.find((m) => m.id !== state.me.id)}
                    />
                    <span>
                      <h1>{channel.name}</h1>
                      <small>
                        {channel.kind === "group"
                          ? tr("{0}位成员", { "0": channel.members.length })
                          : tr("私信")}
                      </small>
                    </span>
                  </button>
                  <div className="header-actions">
                    {agentChat && (
                      <IconButton
                        title={tr("工作会话")}
                        onClick={() =>
                          openWork(
                            execution.target?.agentId ||
                              groupMembers.find((m) => m.kind === "agent")!.id,
                          )
                        }
                      >
                        <ChatsCircle size={22} />
                      </IconButton>
                    )}
                    <IconButton
                      title={tr("搜索聊天内容")}
                      onClick={() => setShowChatSearch((v) => !v)}
                    >
                      <MagnifyingGlass size={22} />
                    </IconButton>
                    <IconButton
                      title={tr("会话信息")}
                      onClick={() => showSheet("group")}
                    >
                      <DotsThree size={25} />
                    </IconButton>
                  </div>
                </header>
                {workAgent && agentChat && (
                  <WorkSessions
                    key={channel.id + workAgent}
                    channelId={channel.id}
                    members={groupMembers}
                    targets={execution.targets}
                    agentId={workAgent}
                    initialTab={reviewWorkspace ? "access" : "sessions"}
                    workspaceId={
                      reviewWorkspace
                        ? reviewWorkspace
                        : execution.discussionOnly
                          ? ""
                          : execution.target?.agentId === workAgent
                            ? execution.target.workspaceId
                            : execution.targets.filter(
                                  (t) => t.agentId === workAgent,
                                ).length === 1
                              ? execution.targets.find(
                                  (t) => t.agentId === workAgent,
                                )!.workspaceId
                              : ""
                    }
                    onClose={() => openWork("")}
                    onChanged={execution.reload}
                    onReview={() => {
                      openWork("");
                      setMobileChat(false);
                      setPage("notifications");
                    }}
                    onUse={(member, target) => {
                      if (
                        !execution.choose(
                          target
                            ? [
                                target.agentId,
                                target.workspaceId,
                                target.grantVersion,
                              ].join(":")
                            : "chat",
                        )
                      ) {
                        execution.reload();
                        openWork("");
                        openExecutionPicker(true);
                        return;
                      }
                      openWork("");
                      setComposerError("");
                      if (
                        channel.kind === "group" &&
                        !draft.mentions.some((m) => m.memberId === member.id)
                      )
                        avatarMention(member);
                      requestAnimationFrame(() => textRef.current?.focus());
                    }}
                  />
                )}
                <TaskRequests
                  requests={requests.filter((r) => r.channelId === channel.id)}
                  onOpen={openRequest}
                />
                {showChatSearch && (
                  <div className="chat-search">
                    <MagnifyingGlass />
                    <input
                      aria-label={tr("搜索当前聊天")}
                      autoFocus
                      placeholder={tr("搜索当前已加载消息")}
                      value={chatQuery}
                      onChange={(e) => setChatQuery(e.target.value)}
                    />
                    <IconButton
                      title={tr("关闭搜索")}
                      onClick={() => {
                        setShowChatSearch(false);
                        setChatQuery("");
                      }}
                    >
                      <X />
                    </IconButton>
                  </div>
                )}
                {refreshError && (
                  <div className="connection-banner" role="status">
                    <WarningCircle />
                    {refreshError}
                    <button
                      onClick={() =>
                        refresh().catch((e) => showToast(e.message))
                      }
                    >
                      {tr("重试")}
                    </button>
                  </div>
                )}
                <div
                  className="message-log"
                  ref={logRef}
                  role="log"
                  aria-label={tr("聊天消息")}
                >
                  {messages.length > 0 && (
                    <div className="date-divider">
                      <span>
                        {new Date().toLocaleDateString(
                          getLanguage() === "en" ? "en-GB" : "zh-CN",
                          {
                            timeZone: "Asia/Singapore",
                            year: "numeric",
                            month: "long",
                            day: "numeric",
                          },
                        )}{" "}
                        {tr("\u00B7 新加坡")}
                      </span>
                    </div>
                  )}
                  {messages.length >= 100 && (
                    <button
                      className="load-more"
                      onClick={async () => {
                        try {
                          const prior = await api<Message[]>(
                            `/channels/${channel.id}/messages?before=${messages[0].seq}`,
                          );
                          setMessages((m) => [...prior, ...m]);
                          if (!prior.length) showToast(tr("已经是最早的消息"));
                        } catch (e) {
                          showToast((e as Error).message);
                        }
                      }}
                    >
                      {tr("查看更早消息")}
                    </button>
                  )}
                  {messages.length === 0 ? (
                    <div className="empty conversation-welcome">
                      {channel.kind === "direct" ? (
                        <>
                          <Avatar
                            member={groupMembers.find(
                              (m) => m.id !== state.me.id,
                            )}
                            size="large"
                            onClick={
                              agentChat
                                ? () =>
                                    openWork(
                                      groupMembers.find(
                                        (m) => m.kind === "agent",
                                      )!.id,
                                    )
                                : undefined
                            }
                          />
                          <h2>{channel.name}</h2>
                        </>
                      ) : (
                        <>
                          <span className="welcome-emblem">
                            <UsersThree size={38} weight="light" />
                          </span>
                          <h2>{tr("一起，把想法变成作品")}</h2>
                        </>
                      )}
                      {channel.kind === "group" ? (
                        <p>
                          {tr("在群里聊需求、分工和进展。")}
                          <br />
                          {tr("直接发消息参与讨论，输入 @ 指定成员。")}
                        </p>
                      ) : (
                        <p>
                          {agentChat
                            ? tr("说说你想做什么，或点头像继续上次的对话。")
                            : tr("发私信")}
                        </p>
                      )}
                      {channel.kind === "group" && (
                        <div className="member-preview">
                          {groupMembers.map((m) => (
                            <div key={m.id}>
                              <Avatar
                                member={m}
                                onClick={() =>
                                  m.kind === "agent" && agentChat
                                    ? openWork(m.id)
                                    : avatarMention(m)
                                }
                              />
                              <small>{m.name}</small>
                            </div>
                          ))}
                        </div>
                      )}
                      {channel.kind === "group" && agentChat && (
                        <span className="quiet-note">
                          {tr("需要执行任务时，请先选择电脑和文件夹。")}
                        </span>
                      )}
                    </div>
                  ) : (
                    messages
                      .filter(
                        (m) =>
                          !chatQuery ||
                          m.body
                            .toLowerCase()
                            .includes(chatQuery.toLowerCase()),
                      )
                      .map((m) => {
                        const sender = state.members.find(
                          (u) => u.id === m.sender_id,
                        );
                        const mine = m.sender_id === state.me.id;
                        return (
                          <article
                            className={"message " + (mine ? "mine" : "")}
                            key={m.id}
                            id={"message-" + m.id}
                            data-message-id={m.id}
                          >
                            <Avatar
                              member={sender}
                              onClick={
                                sender?.kind === "agent" && agentChat
                                  ? () => openWork(sender.id)
                                  : channel.kind === "group"
                                    ? () => avatarMention(sender)
                                    : undefined
                              }
                            />
                            <div className="message-content">
                              <div className="message-meta">
                                <strong>{sender?.name || tr("成员")}</strong>
                                <time>{formatTime(m.created)}</time>
                              </div>
                              <div className="message-bubble">
                                <MessageBody message={m} />
                                {m.attachments.map((a) => (
                                  <React.Fragment key={a.id}>
                                    <ChatImage file={a} userId={state.me.id} />
                                    <a
                                      className="file-card"
                                      href={`/api/files/${a.id}`}
                                      download={a.name}
                                    >
                                      <span className="file-icon">
                                        <File size={25} />
                                      </span>
                                      <span>
                                        <strong>{a.name}</strong>
                                        <small>
                                          {fileSize(a.size)}
                                          {sender?.kind === "agent"
                                            ? tr(" · 下载成果文件")
                                            : tr("\u00B7 已保存原文件")}
                                        </small>
                                      </span>
                                      <DownloadSimple size={20} />
                                    </a>
                                  </React.Fragment>
                                ))}
                              </div>
                              {mine && <ExecutionReceipt message={m} />}
                              <div className="message-receipt">
                                {mine &&
                                  !m.reads?.length &&
                                  !m.deliveries.some(
                                    (d) => d.status !== "platform_received",
                                  ) && (
                                    <span>
                                      <Check size={12} />
                                      {tr("已发送")}
                                    </span>
                                  )}
                                <MessageReceipts
                                  message={m}
                                  members={state.members}
                                  requests={requests.filter(
                                    (r) =>
                                      r.sourceMessageId === m.id &&
                                      r.channelId === channel.id,
                                  )}
                                  onOpenRequest={openRequest}
                                  onApprovals={() => {
                                    setMobileChat(false);
                                    setPage("notifications");
                                  }}
                                  onRequestReplies={
                                    channel?.kind === "group" &&
                                    !channel.dissolved &&
                                    m.sender_id === state.me.id &&
                                    m.mentions.length === 0 &&
                                    groupMembers.some(
                                      (person) => person.kind === "agent",
                                    ) &&
                                    !m.deliveries.some((d) =>
                                      state.members.some(
                                        (person) =>
                                          person.id === d.memberId &&
                                          person.kind === "agent",
                                      ),
                                    )
                                      ? async () => {
                                          await api(
                                            "/discussions/request-replies",
                                            "POST",
                                            { messageId: m.id },
                                          );
                                          await refresh();
                                        }
                                      : undefined
                                  }
                                />
                              </div>
                            </div>
                          </article>
                        );
                      })
                  )}
                </div>
                {channel?.canMessage === false ? (
                  <p className="direct-disabled">
                    {tr("重新添加好友后即可继续私信")}
                  </p>
                ) : (
                  <section
                    className={
                      "composer-section " + (picker ? "picker-open" : "")
                    }
                  >
                    {pending && (
                      <div className="outbox-status">
                        <ArrowClockwise size={16} />{" "}
                        {busy
                          ? tr("正在发送，请稍候…")
                          : tr("有一条消息待确认")}
                        {!busy && (
                          <button onClick={() => deliver(pending)}>
                            {tr("重试同一条消息")}
                          </button>
                        )}
                      </div>
                    )}
                    {composerError && (
                      <div className="composer-error" role="alert">
                        {composerError}
                      </div>
                    )}
                    {agentChat && (
                      <ExecutionPicker
                        execution={execution}
                        members={groupMembers}
                        mentions={draft.mentions}
                        disabled={!!pending || busy}
                        onOpen={() => openExecutionPicker()}
                        onChoose={() => {
                          setComposerError("");
                          if (window.matchMedia("(min-width: 761px)").matches)
                            requestAnimationFrame(() =>
                              textRef.current?.focus(),
                            );
                        }}
                        onManage={() => showSheet("access")}
                        onApproval={(target) => {
                          setEmoji(false);
                          setPicker(null);
                          openWork(target.agentId, target.workspaceId);
                        }}
                      />
                    )}
                    <div className="composer glass">
                      {picker && (
                        <div
                          className="mention-picker glass"
                          role="listbox"
                          aria-label={tr("选择提及成员")}
                        >
                          <div className="picker-label">
                            {tr("提醒谁参与讨论？")}
                          </div>
                          {candidates.map((m, i) => (
                            <button
                              id={"candidate-" + i}
                              className={
                                selectedCandidate === i ? "highlight" : ""
                              }
                              role="option"
                              aria-selected={selectedCandidate === i}
                              key={m.id}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertMention(m)}
                            >
                              {m.id === "all" ? (
                                <span className="avatar group small">
                                  <UsersThree size={21} />
                                </span>
                              ) : (
                                <Avatar member={m as Member} size="small" />
                              )}
                              <strong>
                                {m.id === "all" ? tr("@所有人") : m.name}
                              </strong>
                              <small>
                                {m.kind === "human"
                                  ? tr("人类")
                                  : m.kind === "agent"
                                    ? tr("智能体")
                                    : m.role}
                              </small>
                            </button>
                          ))}
                          {!candidates.length && (
                            <p>{tr("没有匹配的本群成员")}</p>
                          )}
                          <footer>
                            {tr(
                              "\u2191\u2193 选择 \u00B7 Enter 确认 \u00B7 Esc 关闭",
                            )}
                          </footer>
                        </div>
                      )}
                      {emoji && (
                        <EmojiPicker
                          onPick={(item) => {
                            const pos =
                              textRef.current?.selectionStart ??
                              draft.body.length;
                            changeText(
                              draft.body.slice(0, pos) +
                                item +
                                draft.body.slice(pos),
                              pos + item.length,
                            );
                            setEmoji(false);
                            textRef.current?.focus();
                          }}
                        />
                      )}
                      <textarea
                        aria-label={tr("消息输入框")}
                        placeholder={
                          channel.kind === "group"
                            ? tr("聊聊想法，或 @ 指定成员…")
                            : tr("发送私信…")
                        }
                        ref={textRef}
                        value={draft.body}
                        disabled={
                          !!pending || uploading || !!channel?.dissolved
                        }
                        rows={1}
                        maxLength={16000}
                        onChange={(e) =>
                          changeText(e.target.value, e.target.selectionStart)
                        }
                        onSelect={(e) =>
                          setCaret(e.currentTarget.selectionStart)
                        }
                        onCompositionStart={() => {
                          composing.current = true;
                        }}
                        onCompositionEnd={() => {
                          composing.current = false;
                        }}
                        onKeyDown={(e) => {
                          if (
                            composing.current ||
                            e.nativeEvent.isComposing ||
                            e.keyCode === 229
                          )
                            return;
                          if (picker) {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              setPicker(null);
                              return;
                            }
                            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                              e.preventDefault();
                              setSelectedCandidate(
                                (i) =>
                                  (i +
                                    (e.key === "ArrowDown" ? 1 : -1) +
                                    candidates.length) %
                                  Math.max(1, candidates.length),
                              );
                              return;
                            }
                            if (e.key === "Enter") {
                              e.preventDefault();
                              if (candidates[selectedCandidate])
                                insertMention(candidates[selectedCandidate]);
                              return;
                            }
                          }
                          if (
                            e.key === "Enter" &&
                            !e.shiftKey &&
                            window.matchMedia("(min-width: 761px)").matches
                          ) {
                            e.preventDefault();
                            void send();
                          }
                        }}
                      />
                      {draft.attachments.length > 0 && (
                        <div className="draft-files">
                          {draft.attachments.map((a) => (
                            <span key={a.id}>
                              <File size={17} />
                              {a.name}
                              <button
                                disabled={!!pending}
                                aria-label={tr("移除") + a.name}
                                onClick={() =>
                                  saveDraft({
                                    ...draft,
                                    attachments: draft.attachments.filter(
                                      (f) => f.id !== a.id,
                                    ),
                                  })
                                }
                              >
                                <X size={14} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <footer className="composer-tools">
                        <div>
                          <IconButton
                            title={tr("表情")}
                            onClick={() => {
                              if (!pending) {
                                setEmoji((v) => !v);
                                setPicker(null);
                              }
                            }}
                          >
                            <Smiley size={24} weight="light" />
                          </IconButton>
                          <IconButton
                            title={tr("上传文件")}
                            onClick={() => {
                              if (!pending && !uploading)
                                uploadRef.current?.click();
                            }}
                          >
                            <Paperclip size={24} weight="light" />
                          </IconButton>
                          <input
                            type="file"
                            ref={uploadRef}
                            hidden
                            multiple
                            onChange={(e) => filesSelected(e.target.files)}
                          />
                        </div>
                        <span className="input-hint">
                          {uploading
                            ? tr("正在上传文件\u2026")
                            : picker
                              ? tr("Enter 选择成员")
                              : tr("Enter 发送 \u00B7 Shift + Enter 换行")}
                        </span>
                        <button
                          className="send-button primary"
                          aria-label={tr("发送消息")}
                          disabled={
                            busy ||
                            uploading ||
                            (!draft.body.trim() && !draft.attachments.length)
                          }
                          onClick={() => void send()}
                        >
                          <PaperPlaneTilt size={20} weight="fill" />
                          <span>{busy ? tr("发送中") : tr("发送")}</span>
                        </button>
                      </footer>
                    </div>
                    {channel.kind === "group" && (
                      <small className="composer-footnote">
                        {tr("群成员可见")}
                      </small>
                    )}
                  </section>
                )}
              </>
            ) : (
              <div className="empty">
                <ChatsCircle size={52} />
                <h2>{tr("选择一个会话")}</h2>
              </div>
            )}
          </main>
        </>
      ) : page === "notifications" ? (
        <main className="standalone" key="notification-main">
          <TaskRequests requests={requests} onOpen={openRequest} />
          <NotificationHistory
            unreadCount={state.me.activityUnread}
            friendships={state.social}
            onConversation={openConversation}
            onSettings={showSheet}
            onChanged={refresh}
          />
        </main>
      ) : (
        <main className="standalone personal">
          <div className="settings-content">
            <header className="personal-header">
              <h1>{tr("我")}</h1>
              {import.meta.env.MODE === "android" && <a href="/change-server">{language==="en"?"Server":"服务器连接"}</a>}
            </header>
            <button
              className="profile-card glass"
              onClick={() => showSheet("account")}
            >
              <Avatar member={state.me} size="large" />
              <span className="profile-identity">
                <strong>{state.me.name}</strong>
                <span>
                  {state.me.role === "owner"
                    ? tr("空间所有者")
                    : tr("空间成员")}
                </span>
              </span>
              <span className="profile-edit">{tr("编辑资料")}</span>
              <CaretRight size={16} />
            </button>
            <div className="personal-sections">
              {(
                [
                  [
                    tr("智能体与权限"),
                    [
                      [
                        "software",
                        Browsers,
                        tr("浏览器与软件"),
                        tr("选择能操作浏览器和软件的智能体"),
                      ],
                      [
                        "devices",
                        Monitor,
                        tr("电脑与文件夹"),
                        tr("登录设备、文件读写与运行命令"),
                      ],
                      ["agents", Robot, tr("智能体"), tr("会员、模型与额度")],
                    ],
                  ],
                  [
                    tr("个人设置"),
                    [
                      [
                        "account",
                        ShieldCheck,
                        tr("账号与安全"),
                        tr("平台账号与登录状态"),
                      ],
                      [
                        "appearance",
                        Palette,
                        tr("外观"),
                        tr("主题颜色、明暗模式"),
                      ],
                      [
                        "friends",
                        UsersThree,
                        tr("好友"),
                        tr("添加好友、处理申请与私信"),
                      ],
                    ],
                  ],
                  [
                    tr("项目与协作"),
                    [
                      ["files", FolderSimple, tr("文件"), tr("群里分享的文件")],
                      [
                        "memory",
                        BookOpen,
                        tr("长期记忆"),
                        tr("跨设备查看和编辑重要信息"),
                      ],
                      [
                        "invite",
                        UsersThree,
                        tr("邀请成员"),
                        tr("仅受邀成员可以加入"),
                      ],
                    ],
                  ],
                  [
                    tr("数据管理"),
                    [
                      [
                        "advanced",
                        LinkSimple,
                        tr("数据同步"),
                        tr("消息、文件与记忆自动同步"),
                      ],
                      [
                        "backups",
                        ShieldCheck,
                        tr("备份与恢复"),
                        tr("加密备份与异地副本"),
                      ],
                    ],
                  ],
                ] as const
              ).map(([title, items]) => (
                <section key={title}>
                  <h2>{title}</h2>
                  <div className="settings-group">
                    {items.map(([key, Icon, label, desc]) =>
                      ["invite", "backups"].includes(key) &&
                      state.me.role !== "owner" ? null : (
                        <button
                          className="settings-row"
                          data-setting={key}
                          key={key}
                          onClick={() => showSheet(key)}
                        >
                          <span className="setting-symbol">
                            <Icon size={21} weight="duotone" />
                          </span>
                          <span>
                            <strong>{label}</strong>
                            <small>{desc}</small>
                          </span>
                          <CaretRight size={16} />
                        </button>
                      ),
                    )}
                  </div>
                </section>
              ))}
            </div>
            <button
              className="logout text-button"
              onClick={() => logout().catch((e) => showToast(e.message))}
            >
              <SignOut size={18} />
              {tr("退出登录")}
            </button>
            <p className="version-label">
              {tr("千机 · Qianji")}
              <br />
              {tr("版本 {0} · 邀请内测", { 0: clientVersion || appVersion })}
              {clientVersion && clientVersion !== appVersion && (
                <>
                  <br />
                  {tr("界面版本 {0}", { 0: appVersion })}
                </>
              )}
            </p>
          </div>
        </main>
      )}
      <nav className="mobile-nav">
        {(
          [
            ["messages", ChatsCircle, tr("消息")],
            ["notifications", Bell, tr("通知")],
            ["me", UserCircle, tr("我")],
          ] as const
        ).map(([id, Icon, label]) => (
          <button
            key={id}
            aria-label={label}
            className={page === id ? "active" : ""}
            onClick={() => {
              setPage(id);
              setMobileChat(false);
              setSheet(null);
            }}
          >
            <span>
              <Icon size={25} />
              {id === "notifications" && unread > 0 && (
                <b className="badge">{unread > 99 ? "99+" : unread}</b>
              )}
              {id === "messages" && !!state.me.messageUnread && (
                <b className="badge">
                  {state.me.messageUnread > 99 ? "99+" : state.me.messageUnread}
                </b>
              )}
            </span>
            <small>{label}</small>
          </button>
        ))}
      </nav>
      {sheet && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSheet(null);
          }}
        >
          <section
            className="detail-sheet glass"
            data-sheet={sheet}
            role="dialog"
            aria-modal="true"
            aria-label={sheet === "appearance" ? tr("外观设置") : tr("详情")}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                backSheet();
              }
            }}
          >
            <header>
              {sheetTrail.length > 0 && (
                <IconButton title={tr("返回上一级")} onClick={backSheet}>
                  <ArrowLeft size={21} />
                </IconButton>
              )}
              <h2>
                {
                  {
                    group: channel?.name || tr("会话信息"),
                    create: tr("发起新会话"),
                    appearance: tr("外观"),
                    agents: tr("智能体"),
                    devices: tr("电脑与文件夹"),
                    access: tr("会话电脑权限"),
                    request: tr("等待你处理"),
                    software: tr("浏览器与软件"),
                    files: tr("群文件"),
                    tasks: tr("项目任务"),
                    invite: tr("邀请成员"),
                    account: tr("账号与安全"),
                    memory: tr("长期记忆"),
                    advanced: tr("数据同步"),
                    connection: tr("数据同步"),
                    friends: tr("好友"),
                    backups: tr("备份与恢复"),
                  }[sheet]
                }
              </h2>
              <IconButton
                title={tr("关闭详情")}
                onClick={() => showSheet(null)}
              >
                <X size={21} />
              </IconButton>
            </header>
            <div className="sheet-body" key={sheet}>
              {sheet === "appearance" ? (
                <>
                  <h3>{tr("界面主题")}</h3>
                  <div className="theme-gallery">
                    {([
                      ["classic", tr("经典"), "ocean"],
                      ["apricot", tr("奶油杏"), "amber"],
                      ["grove", tr("松林"), "jade"],
                      ["wisteria", tr("紫藤"), "violet"],
                      ["bay", tr("海湾"), "lagoon"],
                      ["peony", tr("蔷薇"), "rose"],
                    ] as const).map(([theme,label,accent]) => {
                      const chosen = theme === (appearance.theme || "classic");
                      return <button key={theme} type="button" disabled={appearanceSaving}
                        aria-pressed={chosen} onClick={()=>saveAppearance({...appearance,theme,accent})}>
                        <span aria-hidden className="theme-sample" data-theme={theme}>
                          <i/><i/><i/><i/>
                        </span>
                        <span>{label}{chosen && <CheckCircle size={15} weight="fill" />}</span>
                      </button>
                    })}
                  </div>
                  <h3>{tr("明暗模式")}</h3>
                  <div className="mode-options">
                    {(
                      [
                        ["light", Sun, tr("浅色")],
                        ["dark", Moon, tr("深色")],
                        ["system", Desktop, tr("跟随系统")],
                      ] as const
                    ).map(([mode, Icon, label]) => (
                      <button
                        key={mode}
                        disabled={appearanceSaving}
                        aria-pressed={appearance.mode === mode}
                        onClick={() => saveAppearance({ ...appearance, mode })}
                        className={appearance.mode === mode ? "chosen" : ""}
                      >
                        <Icon size={25} weight="light" />
                        {label}
                        {appearance.mode === mode && (
                          <CheckCircle size={16} weight="fill" />
                        )}
                      </button>
                    ))}
                  </div>
                  <h3>{tr("强调色")}</h3>
                  <div className="color-options">
                    {(
                      [
                        ["ocean", tr("海蓝")],
                        ["violet", tr("鸢紫")],
                        ["jade", tr("松绿")],
                        ["rose", tr("玫瑰")],
                        ["amber", tr("琥珀")],
                        ["lagoon", tr("湖青")],
                        ["iris", tr("靛蓝")],
                        ["slate", tr("岩灰")],
                      ] as const
                    ).map(([accent, label]) => (
                      <button
                        key={accent}
                        aria-label={label}
                        disabled={appearanceSaving}
                        aria-pressed={appearance.accent === accent}
                        onClick={() =>
                          saveAppearance({ ...appearance, accent })
                        }
                        className={appearance.accent === accent ? "chosen" : ""}
                      >
                        <span className={"color-swatch " + accent}>
                          {appearance.accent === accent && <Check size={22} />}
                        </span>
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="appearance-preview">
                    <Avatar member={state.me} />
                    <span>
                      <strong>{tr("一起，把想法变成作品")}</strong>
                      <p>
                        <mark>{tr("@所有人")}</mark>
                        {tr("我们从这里开始。")}
                      </p>
                    </span>
                  </div>
                  <h3>{tr("舒适度")}</h3>
                  {(
                    [
                      [
                        "reduceTransparency",
                        tr("减少透明度"),
                        tr("使用更清晰、稳定的背景"),
                      ],
                      [
                        "reduceMotion",
                        tr("减少动态效果"),
                        tr("减少切换与滚动动画"),
                      ],
                    ] as const
                  ).map(([key, label, desc]) => (
                    <label className="toggle-row" key={key}>
                      <span>
                        <strong>{label}</strong>
                        <small>{desc}</small>
                      </span>
                      <input
                        type="checkbox"
                        disabled={appearanceSaving}
                        checked={appearance[key]}
                        onChange={(e) =>
                          saveAppearance({
                            ...appearance,
                            [key]: e.target.checked,
                          })
                        }
                      />
                    </label>
                  ))}
                  <p className="quiet-note">
                    {tr("偏好保存在你的平台账号中，其他窗口会同步。")}
                  </p>
                </>
              ) : sheet === "group" ? (
                <>
                  <div className="group-summary">
                    <Avatar group={channel?.kind === "group"} size="large" />
                    <h2>{channel?.name}</h2>
                    <p>
                      {channel?.members.length}
                      {tr("位成员 \u00B7")}{" "}
                      {channel?.kind === "group" ? tr("项目群") : tr("私信")}
                    </p>
                  </div>
                  <h3>{tr("成员")}</h3>
                  <div className="group-member-grid">
                    {groupMembers.map((m) => (
                      <div key={m.id} className="group-member-actions">
                        <button
                          onClick={() => {
                            setSheet(null);
                            if (m.kind === "agent" && agentChat) openWork(m.id);
                            else avatarMention(m);
                          }}
                        >
                          <Avatar member={m} />
                          <strong>{m.name}</strong>
                          <small>
                            {m.kind === "agent"
                              ? tr("智能体")
                              : m.kind === "system"
                                ? tr("系统")
                                : m.id === state.me.id
                                  ? tr("我")
                                  : tr("成员")}
                          </small>
                        </button>
                        {m.id !== state.me.id && m.kind !== "system" && (
                          <button
                            type="button"
                            className="text-button"
                            disabled={formBusy}
                            aria-label={tr("发私信") + " " + m.name}
                            onClick={() => void startPrivate(m)}
                          >
                            {tr("发私信")}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="settings-group">
                    {(
                      [
                        ["tasks", CheckSquare, tr("项目任务")],
                        ["files", FolderSimple, tr("群文件")],
                        ["agents", Robot, tr("智能体与模型")],
                        ["devices", Monitor, tr("执行设备")],
                        ["software", Browsers, tr("浏览器与软件")],
                      ] as const
                    )
                      .filter(
                        ([key]) =>
                          key !== "software" || channel?.kind === "group",
                      )
                      .map(([key, Icon, label]) => (
                        <button
                          key={key}
                          className="settings-row"
                          onClick={() => showSheet(key)}
                        >
                          <Icon size={23} />
                          <strong>{label}</strong>
                          <CaretRight />
                        </button>
                      ))}
                  </div>
                  {channel && (
                    <ChannelSettings
                      channel={channel}
                      me={state.me}
                      members={groupMembers}
                      available={state.members}
                      updated={refresh}
                      close={() => setSheet(null)}
                    />
                  )}
                </>
              ) : sheet === "create" ? (
                <form onSubmit={createChannel}>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => showSheet("friends")}
                  >
                    {tr("添加好友 / 好友申请")}
                  </button>
                  <div className="segmented">
                    {(["group", "direct"] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        className={newKind === k ? "active" : ""}
                        onClick={() => {
                          setNewKind(k);
                          setNewMembers([]);
                        }}
                      >
                        {k === "group" ? tr("项目群") : tr("私信")}
                      </button>
                    ))}
                  </div>
                  {newKind === "group" && (
                    <label>
                      {tr("会话名称")}
                      <input
                        required
                        maxLength={60}
                        placeholder={
                          newKind === "group"
                            ? tr("例如：客服产品项目群")
                            : tr("例如：与林晓的对话")
                        }
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                      />
                    </label>
                  )}
                  <h3>{tr("选择成员")}</h3>
                  <div className="member-select">
                    {state.members
                      .filter(
                        (m) =>
                          m.id !== state.me.id && m.kind !== "system" && true,
                      )
                      .map((m) => (
                        <label key={m.id}>
                          <Avatar member={m} />
                          <span>
                            {m.name}
                            <small>
                              {m.kind === "agent" ? tr("智能体") : tr("人类")}
                            </small>
                          </span>
                          <input
                            type="checkbox"
                            checked={newMembers.includes(m.id)}
                            onChange={(e) =>
                              setNewMembers(
                                e.target.checked
                                  ? newKind === "direct"
                                    ? [m.id]
                                    : [...newMembers, m.id]
                                  : newMembers.filter((id) => id !== m.id),
                              )
                            }
                          />
                        </label>
                      ))}
                  </div>
                  <button
                    className="primary full"
                    disabled={
                      formBusy ||
                      (newKind === "direct" && newMembers.length !== 1)
                    }
                  >
                    {tr("创建会话")}
                  </button>
                </form>
              ) : sheet === "agents" ? (
                <>
                  <AgentEditor updated={refresh} />
                  <AgentPanel
                    userId={state.me.id}
                    updated={refresh}
                    members={state.members}
                    isOwner={state.me.role === "owner"}
                    onDirect={startPrivate}
                  />
                </>
              ) : sheet === "files" ? (
                <>
                  <p className="subtle">
                    {channel?.name}
                    {tr("中已发送的文件")}
                  </p>
                  {messages
                    .flatMap((m) => m.attachments)
                    .map((a) => (
                      <a
                        key={a.id}
                        className="file-card"
                        href={"/api/files/" + a.id}
                        download={a.name}
                      >
                        <File size={26} />
                        <span>
                          <strong>{a.name}</strong>
                          <small>{fileSize(a.size)}</small>
                        </span>
                        <DownloadSimple />
                      </a>
                    ))}
                  {!messages.some((m) => m.attachments.length) && (
                    <div className="empty compact">
                      <FolderSimple size={40} />
                      <p>{tr("还没有分享文件")}</p>
                      <small>{tr("在聊天输入框中点击回形针上传")}</small>
                    </div>
                  )}
                  <p className="quiet-note">
                    {tr("显示当前已加载消息中的附件。")}
                  </p>
                </>
              ) : sheet === "invite" ? (
                <>
                  <div className="info-box">
                    <UsersThree size={25} />
                    <p>{tr("口令仅限一人使用，24 小时后失效。")}</p>
                  </div>
                  <p className="subtle">
                    {tr("新成员将加入你当前有权访问的项目群。")}
                  </p>
                  <button
                    className="primary full"
                    onClick={async () => {
                      try {
                        const r = await api<{
                          token: string;
                        }>("/invites", "POST", {
                          channels: state.channels
                            .filter((c) => c.kind === "group")
                            .map((c) => c.id),
                        });
                        setGeneratedInvite(r.token);
                      } catch (e) {
                        showToast((e as Error).message);
                      }
                    }}
                  >
                    {tr("生成一次性邀请口令")}
                  </button>
                  {generatedInvite && (
                    <div className="invite-code">
                      <code>{generatedInvite}</code>
                      <button
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(
                              generatedInvite,
                            );
                            showToast(tr("邀请口令已复制"));
                          } catch {
                            showToast(tr("复制失败，请手动选取口令"));
                          }
                        }}
                      >
                        <Copy size={19} />
                        {tr("复制")}
                      </button>
                    </div>
                  )}
                  <p className="quiet-note">
                    {tr(
                      "请私下将口令发给受邀人。加入项目群不会自动获得电脑权限。",
                    )}
                  </p>
                </>
              ) : sheet === "friends" ? (
                <FriendsPanel
                  key={state.me.id}
                  userId={state.me.id}
                  updated={refresh}
                  onDirect={async (id) => {
                    const person = state.members.find(
                      (member) => member.id === id,
                    );
                    const result = await api<{ id: string }>(
                      "/channels",
                      "POST",
                      {
                        kind: "direct",
                        name: person?.name || tr("私信"),
                        members: [id],
                      },
                    );
                    await refresh();
                    openConversation(result.id);
                    setSheet(null);
                  }}
                />
              ) : sheet === "backups" ? (
                <BackupPanel />
              ) : sheet === "account" ? (
                <AccountPanel me={state.me} updated={refresh} />
              ) : sheet === "memory" ? (
                <MemoryPanel
                  key={state.me.id}
                  userId={state.me.id}
                  channels={state.channels}
                />
              ) : sheet === "advanced" ? (
                <ConnectionPanel />
              ) : sheet === "connection" ? (
                <ConnectionPanel />
              ) : sheet === "request" && selectedRequest ? (
                <TaskRequestDetail
                  key={selectedRequest.id}
                  request={selectedRequest}
                  owner={state.me.name}
                  requester={
                    state.members.find(
                      (m) =>
                        m.id ===
                        messages.find(
                          (item) =>
                            item.id === selectedRequest.sourceMessageId &&
                            item.channel_id === selectedRequest.channelId,
                        )?.sender_id,
                    )?.name
                  }
                  channel={state.channels.find(
                    (c) => c.id === selectedRequest.channelId,
                  )}
                  onFinished={(note) => {
                    setSheet((old) => (old === "request" ? null : old));
                    setRequestId("");
                    showToast(note);
                    void refresh().catch((e) => setRefreshError(e.message));
                  }}
                />
              ) : sheet === "access" && agentChat && channel ? (
                <ComputerAccessPanel
                  key={channel.id}
                  channelId={channel.id}
                  direct={channel.kind === "direct"}
                  directAgentId={
                    channel.kind === "direct"
                      ? groupMembers.find((m) => m.kind === "agent")?.id
                      : undefined
                  }
                  conversations={state.channels}
                />
              ) : sheet === "software" ? (
                <ComputerAccessPanel
                  software
                  channelId={
                    sheetTrail.includes("group") && channel?.kind === "group"
                      ? channel.id
                      : undefined
                  }
                />
              ) : sheet === "devices" ? (
                <DevicePanel members={state.members} />
              ) : sheet === "tasks" && channel ? (
                <TaskPanel
                  channelId={channel.id}
                  members={groupMembers}
                  userId={state.me.id}
                  isOwner={state.me.role === "owner"}
                />
              ) : null}
            </div>
          </section>
        </div>
      )}
      <DirectAlerts
        state={state}
        viewing={chatVisible && !sheet ? channelId : null}
        covered={!!sheet}
        open={openConversation}
      />
      {toast && (
        <div className="toast glass" role="status">
          <CheckCircle size={19} />
          {toast}
        </div>
      )}
    </div>
  );
}
