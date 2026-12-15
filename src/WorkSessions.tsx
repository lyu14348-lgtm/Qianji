import { useEffect, useLayoutEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import {
  X,
  Plus,
  CheckCircle,
  ArrowClockwise, CaretLeft,
  ChatsCircle,
  Notebook,
  ShieldCheck,
  Desktop,
  Briefcase,
  FolderOpen,
  LockKey,
  MonitorPlay,
  LinkSimple,
  WarningCircle,
} from "@phosphor-icons/react";
import { api, ApiError } from "./api";
import { AccountVault } from "./AccountVault";
import { DeskShare } from "./DeskShare";
import { lazy, Suspense } from "react";
const PhoneDesk = import.meta.env.MODE === "android"
  ? lazy(() => import("./android/PhoneDesk")) : null;
import type { ExecutionTarget, Member } from "./types";
import { useLanguage } from "./i18n";
import { Avatar } from "./Avatar";
import "./work-sessions.css";

type Work = {
  id: string;
  title: string;
  notes: string;
  summary: string;
  updated: number;
  turns: number;
  compactCount: number;
  native: boolean;
  nativeKey?: string;
  linked: boolean;
  stale: boolean;
};
type View = {
  provider?: string;
  sessions: Work[];
  currentId: string;
  group: boolean;
  canEditShared: boolean;
  canEditPersonal: boolean;
  sharedNotes: string;
  personalNotes: string;
  revision: number;
  installationId?: string;
};
type Local = { id: string; title: string; updatedAt: number };
type RulePrompt = {
  target: ExecutionTarget;
  agentName: string;
  fromAgentName?: string;
  chatLabel: string;
  fast: boolean;
  apply: () => Promise<void>;
};

function ApprovalConfirmation({
  rule,
  dismiss,
}: {
  rule: RulePrompt;
  dismiss: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const en = useLanguage() === "en";
  const t = (zh: string, eng: string) => (en ? eng : zh);
  const { target, agentName, fromAgentName, chatLabel, fast } = rule;
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="wk-confirm"
      aria-labelledby="wk-confirm-title"
      aria-describedby={
        fast
          ? "wk-confirm-agent wk-confirm-scope wk-confirm-rule wk-confirm-risk"
          : "wk-confirm-agent wk-confirm-scope wk-confirm-rule"
      }
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }}
    >
      <div className="wk-confirm-head">
        <span className="wk-confirm-icon">
          <ShieldCheck size={28} weight="duotone" aria-hidden />
        </span>
        <div>
          <h3 id="wk-confirm-title">
            {fromAgentName
              ? fast
                ? t("自动审批转交的任务？", "Auto-approve handoffs?")
                : t("允许转交任务？", "Allow handoffs?")
              : t("开启自动审批？", "Turn on auto-approval?")}
          </h3>
          <div id="wk-confirm-agent">
            {fromAgentName && (
              <>
                <bdi>{fromAgentName}</bdi> →{" "}
              </>
            )}
            <bdi>{agentName}</bdi> · {chatLabel}
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("关闭确认框", "Close confirmation")}
        >
          <X size={18} />
        </button>
      </div>
      <div className="wk-confirm-body">
        <dl id="wk-confirm-scope">
          <dt>
            <Desktop size={17} />
            {t("电脑", "Computer")}
          </dt>
          <dd>{target.deviceName}</dd>
          <dt>
            <Briefcase size={17} />
            {t("项目", "Project")}
          </dt>
          <dd>{target.projectName}</dd>
          <dt>
            <FolderOpen size={17} />
            {t("文件夹", "Folder")}
          </dt>
          <dd>{target.workspaceName}</dd>
        </dl>
        <p id="wk-confirm-rule">
          {fast
            ? fromAgentName
              ? t(
                  "仅适用于 " + fromAgentName + " 转交给 " + agentName + " 的新任务。\n双方都获授权的命令和软件操作将自动通过。",
                  "Only commands and app actions allowed for both agents are auto-approved on new handoffs.",
                )
              : t(
                  "仅适用于你在此对话中发起的新任务。\n授权范围内的命令和软件操作将自动通过。",
                  "Only new tasks you start here are affected. Authorized commands and app actions will be approved automatically.",
                )
            : t(
                "仅允许转交一次。双方都已获授权的操作，仍需你逐次确认。",
                "Tasks can be handed off once. Each action needs both agents’ permissions and your approval.",
              )}
        </p>
        {fast && (
          <p id="wk-confirm-risk">
            <WarningCircle size={17} weight="fill" aria-hidden />
            <span>
              {t(
                "操作可能使用已登录的账号或修改系统。\n登录验证和发送文件仍需你确认。",
                "Actions may use signed-in accounts or change system settings. Sign-in and sending files still need your approval.",
              )}
            </span>
          </p>
        )}
      </div>
      <div className="wk-confirm-actions">
        <button type="button" onClick={dismiss}>
          {t("取消", "Cancel")}
        </button>
        <button
          type="button"
          className="wk-action"
          onClick={() => {
            dismiss();
            void rule.apply();
          }}
        >
          {fast
            ? t("开启自动审批", "Turn on auto-approval")
            : t("允许转交", "Allow handoffs")}
        </button>
      </div>
    </dialog>
  );
}

export function WorkSessions({
  channelId,
  members,
  agentId,
  workspaceId,
  targets,
  initialTab,
  onUse,
  onClose,
  onChanged,
  onReview,
}: {
  channelId: string;
  members: Member[];
  agentId: string;
  workspaceId: string;
  targets: ExecutionTarget[];
  initialTab?: "sessions" | "access";
  onUse: (m: Member, target?: ExecutionTarget) => void;
  onClose: () => void;
  onChanged: () => void;
  onReview: () => void;
}) {
  const en = useLanguage() === "en",
    t = (zh: string, eng: string) => (en ? eng : zh);
  const agents = members.filter((m) => m.kind === "agent");
  const [agent, setAgent] = useState(agentId),
    [workspace, setWorkspace] = useState(workspaceId);
  const [data, setData] = useState<View>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [name, setName] = useState(""),
    [creating, setCreating] = useState(false),
    [tab, setTab] = useState<string>(initialTab ?? "sessions");
  const [local, setLocal] = useState<Local[]>(),
    [localId, setLocalId] = useState(""),
    [filter, setFilter] = useState(""),
    [pc, setPC] = useState("");
  const [draft, setDraft] = useState({
    title: "",
    notes: "",
    personalNotes: "",
    sharedNotes: "",
  });
  const [retry, setRetry] = useState(0);
  const [rulePrompt, setRulePrompt] = useState<RulePrompt>();
  const ref = useRef<HTMLDialogElement>(null);
  const person = agents.find((a) => a.id === agent);
  const options = targets.filter((item) => item.agentId === agent),
    target = options.find((item) => item.workspaceId === workspace);
  const current = data?.sessions.find((s) => s.id === data.currentId);
  const scope = { channelId, agentId: agent, workspaceId: workspace };
  const desk = window.threeBodyDesktop;
  const onOwnerPC = !!(target?.isOwner && pc && pc === data?.installationId);
  const canShare = !!desk?.deskShare;
  const canManageLogin =
    onOwnerPC && !data?.group && data?.canEditPersonal && !!desk?.accountVault;
  const [notice, setNotice] = useState("");
  const dirty =
    !!data &&
    !!current &&
    (draft.title !== current.title ||
      draft.notes !== current.notes ||
      draft.personalNotes !== data.personalNotes ||
      draft.sharedNotes !== data.sharedNotes);
  const leave = () =>
    !busy &&
    (!dirty || confirm(t("放弃尚未保存的修改？", "Discard unsaved edits?")));
  const close = () => {
    if (leave()) onClose();
  };
  function load(d: View) {
    const s = d.sessions.find((i) => i.id === d.currentId)!;
    setDraft({
      title: s.title,
      notes: s.notes,
      personalNotes: d.personalNotes,
      sharedNotes: d.sharedNotes,
    });
    setCreating(false);
    setLocal(undefined);
    setLocalId("");
    setFilter("");
    setName("");
    setData(d);
  }
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    void desk
      ?.device()
      .then((d) => setPC(d.id))
      .catch(() => {});
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    setBusy(true);
    setData(undefined);
    setError("");
    setNotice("");
    api<View>(
      "/work-sessions?" + new URLSearchParams(scope),
      "GET",
      undefined,
      { signal: ctrl.signal, cache: "no-store" },
    )
      .then((d) => {
        if (!ctrl.signal.aborted) load(d);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setBusy(false);
      });
    return () => ctrl.abort();
  }, [channelId, agent, workspace, retry]);
  async function call(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function post(action: string, fields: Record<string, unknown> = {}) {
    const d = await api<View>("/work-sessions", "POST", {
      ...scope,
      id: current?.id,
      revision: data?.revision,
      action,
      ...fields,
    });
    load(d);
    setNotice(t("更改已同步。", "Changes synced."));
  }
  const canOperate = !!(target?.rights.execute || target?.rights.mcp);
  // Folder defaults do not establish what is active in this chat.
  const verifiedApproval =
    typeof target?.isOwner === "boolean" &&
    typeof target.autoApprove === "boolean";
  const auto =
    target?.isOwner === true && canOperate && target.autoApprove === true;
  const hasApprovalSettings =
    verifiedApproval &&
    Number.isSafeInteger(target?.approvalVersion) &&
    (target?.approvalVersion ?? -1) >= 0;
  const chatLabel = data?.group
    ? t("本群", "This group")
    : t("本次私信", "This chat");
  const approvalLabel = !target
    ? workspace
      ? t("请重新选择电脑", "Choose a computer again")
      : t("仅讨论", "Chat only")
    : !target.online
      ? t("电脑离线", "Computer offline")
      : !verifiedApproval
        ? t("待核对", "Not verified")
        : !target.isOwner
          ? t("电脑主人确认", "Reviewed by the computer owner")
          : !canOperate
            ? t("文件权限", "File access")
            : auto
              ? t("本人任务自动审批", "Auto-approve my tasks")
              : t("每次询问", "Ask each time");
  const returnOnly = initialTab === "access" && tab === "access";
  const localOptions = local?.filter((item) =>
    (item.title + " " + item.id)
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  function sessionStatus(s: Work) {
    if (s.stale)
      return t("授权已变更，请重新关联", "Permissions changed. Link again.");
    if (s.linked)
      return s.native
        ? t("已接上电脑对话", "Desktop chat resumed")
        : t("已关联，发消息后继续", "Linked. Send a message to resume.");
    return s.native
      ? t("在电脑上继续", "Continues on your computer")
      : t("千机会话", "Qianji chat");
  }
  function changeRule(
    h?: NonNullable<ExecutionTarget["handoffs"]>[number],
    value?: string,
  ) {
    if (
      busy ||
      rulePrompt ||
      !person ||
      !target ||
      (!h && (!hasApprovalSettings || !canOperate || !target.isOwner))
    )
      return;
    const enabled = h ? value !== "off" : !auto;
    const fast = h ? value === "auto" : enabled;
    // Keep the displayed scope and grant versions together across live updates.
    const apply = () =>
      call(async () => {
        await api(
          "/computer/targets/" + (h ? "handoff" : "auto-approve"),
          "POST",
          {
            ...scope,
            grantVersion: target.grantVersion,
            enabled,
            confirmAutoApprove: fast,
            ...(h
              ? {
                  fromAgentId: h.fromAgentId,
                  fromGrantVersion: h.fromGrantVersion,
                  version: h.version,
                  autoApprove: fast,
                  confirmHandoff: enabled,
                }
              : { approvalVersion: target.approvalVersion }),
          },
        );
        onChanged();
        setNotice(t("审批设置已更新。", "Approval settings saved."));
      });
    if (!enabled) return void apply();
    setRulePrompt({
      target,
      agentName: person.name,
      fromAgentName: h?.fromAgentName,
      chatLabel,
      fast,
      apply,
    });
  }
  const localRequest =
    current?.nativeKey && data
      ? {
          ...scope,
          id: current.id,
          nativeKey: current.nativeKey,
          provider: data.provider ?? "codex",
          group: data.group,
        }
      : undefined;
  const providerName =
    (
      {
        codex: "Codex",
        antigravity: t("反重力", "Antigravity"),
        qoder: "Qoder",
      } as Record<string, string>
    )[localRequest?.provider || ""] || person?.name;
  async function showLocal() {
    if (!localRequest || !desk?.workThread) return;
    const list = desk.workThread;
    await call(async () => {
      setFilter("");
      setLocalId("");
      try {
        setLocal(await list("list", localRequest));
      } catch {
        setLocal(undefined);
        throw Error(
          t(
            "无法读取电脑对话。请确认已登录 " +
              providerName +
              " 并更新至最新版本。",
            "Check your " +
              providerName +
              " version and sign-in, then try again.",
          ),
        );
      }
    });
  }
  async function link(action: "bind" | "unlink") {
    if (!localRequest || !desk?.workThread || !leave()) return;
    const input = {
      ...localRequest,
      ...(action === "bind" ? { threadId: localId } : {}),
    };
    await call(async () => {
      if (action === "unlink") {
        await post(action, { nativeKey: input.nativeKey });
        await desk.workThread!("unlink", input);
        return;
      }
      let r;
      try {
        r = await desk.workThread!(action, input);
      } catch {
        throw Error(
          t(
            "关联未完成。请等本机对话回复完毕，再刷新列表重新选择。",
            "Wait for the local chat to finish, then refresh and choose it again.",
          ),
        );
      }
      if (action === "bind" && !r.nativeThread) return;
      try {
        await post(action, {
          nativeKey: input.nativeKey,
          nativeThread: r.nativeThread,
          ...(input.group ? { confirmGroup: true } : {}),
        });
      } catch (error) {
        if (
          error instanceof ApiError &&
          [400, 403, 404, 409].includes(error.status)
        )
          await desk.workThread!("unlink", {
            ...input,
            nativeThread: r.nativeThread,
          });
        throw error;
      }
    });
  }
  if (!person) return null;
  return createPortal(
    <dialog
      className="work"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={t("工作会话", "Work sessions")}
    >
      <div className="wk-head">
        <Avatar size="large"
          member={
            data?.provider ? { ...person, provider: data.provider } : person
          }
        />
        <div>
          <h2>{person.name}</h2>
          <small>
            {tab!=="screen" && target && <span className={target.online?"wk-presence online":"wk-presence"}>{target.online?t("在线","Online"):t("离线","Offline")} · </span>}
            {tab === "screen"
              ? t(
                  "本人直连 · 群成员限时访问",
                  "Direct access · Timed guest access",
                )
              : data
                ? chatLabel + " · " + approvalLabel
                : t("工作会话", "Work sessions")}
          </small>
        </div>
        <button
          onClick={() => {
            if (leave()) {
              onChanged();
              setRetry((r) => r + 1);
            }
          }}
          disabled={busy}
          aria-label={t("刷新", "Refresh")}
        >
          <ArrowClockwise size={19} />
        </button>
        <button onClick={close} aria-label={t("关闭", "Close")}>
          {import.meta.env.MODE === "android" ? <CaretLeft size={21}/> : <X size={21} />}
        </button>
      </div>
      <div
        role="group"
        aria-label={t("工作会话功能", "Work session tools")}
        className={
          "wk-tabs" + (canShare || canManageLogin ? " wk-extended" : "")
        }
      >
        {[
          [ChatsCircle, "sessions", t("会话", "Sessions")],
          [Notebook, "notes", t("记忆", "Memory")],
          [MonitorPlay, "screen", t("电脑", "Computer")],
          [LockKey, "vault", t("密码", "Passwords")],
        ].map(([Icon, id, label]: any) => (
          <button key={id} aria-pressed={tab === id || (tab==="access" && id==="sessions")} onClick={() => setTab(id)}>
            <Icon size={20} />
            {label}
          </button>
        ))}
      </div>
      {tab !== "screen" && (
        <div className="wk-select">
          {agents.length > 1 && (
            <select
              disabled={busy}
              aria-label={t("智能体", "Agent")}
              value={agent}
              onChange={(e) => {
                if (!leave()) return;
                const id = e.target.value;
                if (tab === "screen" || tab === "vault") setTab("sessions");
                setAgent(id);
                const a = targets.filter((r) => r.agentId === id);
                setWorkspace(a.length === 1 ? a[0].workspaceId : "");
              }}
            >
              {agents.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          <select
            disabled={busy}
            aria-label={t("执行范围", "Execution scope")}
            value={workspace}
            onChange={(e) => {
              if (leave()) {
                if (tab === "screen" || tab === "vault") setTab("sessions");
                setWorkspace(e.target.value);
              }
            }}
          >
            <option value="">{t("仅讨论", "Chat only")}</option>
            {workspace && !target && (
              <option disabled value={workspace}>
                {t("请重新选择电脑", "Choose a computer again")}
              </option>
            )}
            {options.map((o) => (
              <option key={o.workspaceId} value={o.workspaceId}>
                {o.deviceName} · {o.projectName} / {o.workspaceName}
                {o.online ? "" : t("（离线）", " (offline)")}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="wk-body" key={tab} aria-busy={busy}>
        {tab === "screen" && canShare && <DeskShare />}
        {tab === "screen" && PhoneDesk && <Suspense fallback={null}><PhoneDesk key={channelId + retry} channelId={channelId} en={en} /></Suspense>}
        {tab === "screen" && !canShare && !PhoneDesk && <p>{t("在电脑上打开千机客户端，然后用同一账号在手机查看桌面。","Open Qianji on your computer and use the same account on your phone.")}</p>}
        {tab === "vault" && !canManageLogin && <p>{data?.group?
          t("密码仅在本人电脑的智能体私信中管理。","Manage passwords in a private chat on your computer."):
          t("请在本人电脑上选择对应项目，再管理密码。","Select a project on your own computer to manage passwords.")}</p>}
        {tab !== "screen" && busy && !data && (
          <p>{t("正在读取会话…", "Loading…")}</p>
        )}
        {tab !== "screen" && !busy && !data && error && (
          <button
            className="wk-link"
            onClick={() => {
              onChanged();
              setRetry((r) => r + 1);
            }}
          >
            <ArrowClockwise />
            {t("重新加载", "Try again")}
          </button>
        )}
        {data && current && (
          <>
            {tab === "sessions" && (
              <>
                <button className="wk-link wk-approval-entry" onClick={()=>setTab("access")}>
                  <ShieldCheck size={18}/>{t("协作与审批", "Collaboration")}
                </button>
                <div className="wk-title">
                  <strong>{t("选择会话", "Choose a chat")}</strong>
                  <button
                    className="wk-link"
                    aria-expanded={creating}
                    disabled={busy}
                    onClick={() => setCreating(!creating)}
                  >
                    {creating ? <X /> : <Plus />}
                    {creating ? t("取消", "Cancel") : t("新建", "New")}
                  </button>
                </div>
                {creating && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (leave())
                        void call(() => post("create", { title: name.trim() }));
                    }}
                  >
                    <input
                      autoFocus
                      aria-label={t("新会话名称", "New chat name")}
                      maxLength={50}
                      value={name}
                      placeholder={t(
                        "例如，千机开发",
                        "e.g. Qianji development",
                      )}
                      onChange={(e) => setName(e.target.value)}
                    />
                    <button
                      className="wk-action"
                      disabled={!name.trim() || busy}
                    >
                      {t("创建并切换", "Create & switch")}
                    </button>
                  </form>
                )}
                {[
                  current,
                  ...data.sessions.filter((s) => s.id !== current.id),
                ].map((s) => (
                  <div
                    className={
                      "wk-item " + (current.id === s.id ? "wk-selected" : "")
                    }
                    key={s.id}
                  >
                    <button
                      disabled={busy || current.id === s.id}
                      onClick={() => {
                        if (leave())
                          void call(() => post("select", { id: s.id }));
                      }}
                    >
                      <strong>{s.title}</strong>
                      <small>
                        {sessionStatus(s)}
                        {s.updated > 0 &&
                          " · " +
                            new Date(s.updated).toLocaleDateString(
                              en ? "en" : "zh-CN",
                            )}
                      </small>
                    </button>
                    {s.id === current.id ? (
                      <CheckCircle weight="fill" size={21} />
                    ) : (
                      !s.linked && (
                        <button
                          className="wk-danger"
                          disabled={busy}
                          onClick={() => {
                            if (
                              leave() &&
                              confirm(
                                t(
                                  "删除此会话的记忆？聊天原文和电脑上的对话会保留。",
                                  "Delete this session memory? Chat and desktop history remain.",
                                ),
                              )
                            )
                              void call(() => post("delete", { id: s.id }));
                          }}
                        >
                          {t("删除", "Delete")}
                        </button>
                      )
                    )}
                  </div>
                ))}
                <p>
                  {t(
                    "手机和电脑同步选择。已发出的任务不受影响。",
                    "Your choice syncs across devices. Tasks already sent stay in their original chat.",
                  )}
                </p>
                {localRequest && (
                  <section className="wk-local">
                    <div className="wk-title">
                      <strong>
                        <LinkSimple size={18} />
                        {t(
                          "电脑上的 " + providerName + " 对话",
                          providerName + " on this computer",
                        )}
                      </strong>
                      {pc === data.installationId &&
                        desk?.workThread &&
                        current.linked && (
                          <button
                            className="wk-link"
                            disabled={busy}
                            onClick={() => void link("unlink")}
                          >
                            {t("解除关联", "Unlink")}
                          </button>
                        )}
                    </div>
                    {data.group && (
                      <p className="wk-warning">
                        <WarningCircle size={17} />
                        {t(
                          "请只关联群专用对话。回复可能让全群看到原对话的内容。",
                          "Use a dedicated group chat. Replies may reveal its previous messages to the whole group.",
                        )}
                      </p>
                    )}
                    {pc === data.installationId && desk?.workThread ? (
                      <>
                        <p>
                          {current.stale
                            ? t(
                                "请先解除关联，再重新选择对话。",
                                "Unlink this chat, then choose it again.",
                              )
                            : current.linked
                              ? t(
                                  "请等电脑上的回复结束，再发下一条消息。",
                                  "Wait for the reply on your computer before sending another message.",
                                )
                              : t(
                                  "选择一个已结束回复的对话，接着之前的内容聊。",
                                  "Continue an earlier chat once it has finished replying.",
                                )}
                        </p>
                        {!current.linked &&
                          (local ? (
                            <div className="wk-chooser">
                              {local.length > 1 && (
                                <input
                                  type="search"
                                  aria-label={t(
                                    "搜索对话标题或编号",
                                    "Search titles or IDs",
                                  )}
                                  placeholder={t(
                                    "按标题或对话编号查找",
                                    "Search titles or conversation IDs",
                                  )}
                                  value={filter}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setFilter(e.target.value);
                                    setLocalId("");
                                  }}
                                />
                              )}
                              <select
                                aria-label={t("本机对话", "Local conversation")}
                                value={localId}
                                disabled={busy || !localOptions?.length}
                                onChange={(e) => setLocalId(e.target.value)}
                              >
                                <option value="">
                                  {!local.length
                                    ? t(
                                        "未找到可关联的对话",
                                        "No conversations available",
                                      )
                                    : !localOptions?.length
                                      ? t("没有匹配的对话", "No matches")
                                      : t(
                                          "选择已有对话",
                                          "Choose a saved chat",
                                        )}
                                </option>
                                {localOptions?.map((l) => (
                                  <option value={l.id} key={l.id}>
                                    {l.title} ·{" "}
                                    {l.updatedAt
                                      ? new Date(l.updatedAt).toLocaleString(
                                          en ? "en" : "zh-CN",
                                        ) + " · "
                                      : ""}
                                    {l.id.slice(-8)}
                                  </option>
                                ))}
                              </select>
                              <div className="wk-title">
                                <button
                                  disabled={busy}
                                  onClick={() => void showLocal()}
                                >
                                  {t("刷新本机列表", "Refresh local chats")}
                                </button>
                                <button
                                  className="wk-action"
                                  disabled={busy || !localId}
                                  onClick={() => void link("bind")}
                                >
                                  {t("在本机确认关联", "Confirm link locally")}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              className="wk-secondary"
                              disabled={busy}
                              onClick={() => void showLocal()}
                            >
                              {t(
                                "选择已有对话",
                                "Choose existing conversation",
                              )}
                            </button>
                          ))}
                        <details>
                          <summary>
                            {t(
                              "找不到对话或最新消息？",
                              "Missing a chat or a reply?",
                            )}
                          </summary>
                          <p>
                            {t(
                              "只列出这台电脑上能继续的对话。如未看到新消息，请在电脑上重新打开原对话。",
                              "Only chats that can resume on this computer are listed. Reopen the original chat to see new replies.",
                            )}
                            {localRequest.provider !== "codex" &&
                              t(
                                "仅显示当前授权文件夹中的对话。",
                                " Only chats from the chosen folder are shown.",
                              )}
                            {localRequest.provider === "antigravity" &&
                              t(
                                "反重力应用和代码编辑器中单独创建的对话暂不支持。",
                                " Chats created separately in the Antigravity app or editor aren't supported.",
                              )}
                          </p>
                        </details>
                      </>
                    ) : (
                      <p>
                        {t(
                          "请在所选电脑的千机客户端上管理关联。",
                          "Manage links in Qianji on the selected computer.",
                        )}
                      </p>
                    )}
                  </section>
                )}
              </>
            )}

            {tab === "vault" && canManageLogin && (
              <AccountVault
                key={workspace + agent}
                agentId={agent}
                agentName={person.name}
                workspaceId={workspace}
                channelId={channelId}
              />
            )}
            {tab === "notes" && (
              <>
                <label>
                  {t("会话名称", "Session title")}
                  <input
                    maxLength={50}
                    value={draft.title}
                    onChange={(e) =>
                      setDraft({ ...draft, title: e.target.value })
                    }
                  />
                </label>
                <p className="wk-warning">
                  <WarningCircle size={17} />
                  {t(
                    "智能体会参考这些内容，群聊回复可能引用它们。请勿填写密码或验证码。",
                    "Agents may use these notes in replies, including group chats. Keep passwords and codes out.",
                  )}
                </p>
                {(["notes", "sharedNotes", "personalNotes"] as const).map(
                  (key) => {
                    if (key === "personalNotes" && !data.canEditPersonal)
                      return null;
                    if (key === "sharedNotes" && !data.group && !workspace)
                      return null;
                    const ro = key === "sharedNotes" && !data.canEditShared;
                    return (
                      <label key={key}>
                        {key === "notes"
                          ? t("本次会话的需求与约定", "Session notes")
                          : key === "sharedNotes"
                            ? t("项目共享记忆", "Shared project memory")
                            : t(
                                "个人偏好，仅本人私信",
                                "Preferences for your private chats",
                              )}
                        {ro && t(" · 只读", " · read only")}
                        <textarea
                          readOnly={ro}
                          maxLength={1800}
                          rows={3}
                          value={draft[key]}
                          onChange={(e) =>
                            setDraft({ ...draft, [key]: e.target.value })
                          }
                        />
                      </label>
                    );
                  },
                )}
                <section>
                  <div className="wk-title">
                    <strong>{t("历史摘要", "History summary")}</strong>
                    <button
                      disabled={busy || !current.turns || dirty}
                      className="wk-link"
                      onClick={() => void call(() => post("compact"))}
                    >
                      {t("整理摘要", "Summarize")}
                    </button>
                  </div>
                  {current.linked && (
                    <p>
                      {t(
                        "这里只整理千机中的对话。电脑上的对话由对应智能体管理。",
                        "This summarizes your chat in Qianji. The desktop agent manages the original chat.",
                      )}
                    </p>
                  )}
                  <p>
                    {current.summary ||
                      t(
                        "对话变长时会自动整理，聊天原文会保留。",
                        "Long conversations are summarized automatically. Original messages are kept.",
                      )}
                  </p>
                </section>
              </>
            )}
            {tab === "access" && (
              <>
                {target ? (
                  <>
                    <section className="wk-approval">
                      <div className="wk-title">
                        <strong>
                          {verifiedApproval
                            ? t("本人任务自动审批", "Auto-approve my tasks")
                            : t("审批方式", "Approval setting")}
                        </strong>
                        {!verifiedApproval ? (
                          <button
                            className="wk-link"
                            disabled={busy}
                            onClick={onChanged}
                          >
                            {t("重新核对", "Check again")}
                          </button>
                        ) : (
                          <button
                            className="wk-switch"
                            role="switch"
                            aria-checked={!!auto}
                            aria-label={t("自动审批", "Auto approval")}
                            aria-describedby="wk-approval-note"
                            disabled={
                              busy ||
                              !target.isOwner ||
                              !canOperate ||
                              !hasApprovalSettings
                            }
                            onClick={() => void changeRule()}
                          >
                            <span />
                          </button>
                        )}
                      </div>
                      <p id="wk-approval-note">
                        {!verifiedApproval
                          ? t(
                              "暂时无法确认这里的审批设置，请重新核对。",
                              "Could not verify this chat’s approval setting. Check again.",
                            )
                          : !target.isOwner
                            ? t(
                                "仅电脑主人可以调整这里的审批方式。",
                                "Only the computer owner can set this.",
                              )
                            : !canOperate
                              ? t(
                                  "请先在电脑权限中允许操作软件或运行命令。",
                                  "Allow app actions or commands in computer permissions first.",
                                )
                              : !hasApprovalSettings
                                ? t(
                                    "当前服务暂不支持单独设置，请先更新千机服务。",
                                    "Update your Qianji server to change approval settings for this chat.",
                                  )
                                : t(
                                    "仅适用于你在" +
                                      chatLabel +
                                      "交给 " +
                                      person.name +
                                      " 的新任务，且只在所选电脑和文件夹的授权范围内生效。",
                                    "Applies to new tasks you give " +
                                      person.name +
                                      " in this " +
                                      (data.group ? "group" : "chat") +
                                      ", within the selected computer and folder permissions.",
                                  )}
                      </p>
                      {verifiedApproval && target.isOwner && canOperate && (
                        <p className="wk-aside">
                          <ShieldCheck size={17} />
                          {t(
                            "登录验证、发送文件仍需确认，已在等待的申请需单独处理。",
                            "Sign-in, sending files and pending requests still need your review.",
                          )}
                        </p>
                      )}
                    </section>
                    {data.group && (
                      <section>
                        <strong>
                          {t(
                            "允许其他智能体把任务交给 " + person.name,
                            "Allow other agents to hand tasks to " +
                              person.name,
                          )}
                        </strong>
                        <p>
                          {t(
                            "每个任务只能转交一次。双方在同一项目和电脑上都获准的操作才可执行。",
                            "Each task can be handed over once. Both agents need permission for the action on this project and computer.",
                          )}
                        </p>
                        {target.handoffs?.length ? (
                          target.handoffs.map((h) => (
                            <label key={h.fromAgentId}>
                              {h.fromAgentName} → {person.name}
                              <select
                                disabled={busy}
                                value={
                                  h.enabled
                                    ? h.autoApprove
                                      ? "auto"
                                      : "manual"
                                    : "off"
                                }
                                onChange={(e) =>
                                  void changeRule(h, e.target.value)
                                }
                              >
                                <option value="off">
                                  {t("不允许", "Off")}
                                </option>
                                <option value="manual">
                                  {t("逐次确认", "Ask each time")}
                                </option>
                                <option
                                  value="auto"
                                  disabled={!h.canAutoApprove}
                                >
                                  {t(
                                    "自动审批（双方均已开启时）",
                                    "Automatic (both must opt in)",
                                  )}
                                </option>
                              </select>
                            </label>
                          ))
                        ) : (
                          <p>
                            {t(
                              "暂无可转交任务的智能体。",
                              "No eligible agents here yet.",
                            )}
                          </p>
                        )}
                      </section>
                    )}
                  </>
                ) : (
                  <p>
                    {workspace
                      ? t(
                          "之前的授权已变化，请重新选择电脑和文件夹。",
                          "Access changed. Choose a computer and folder again.",
                        )
                      : options.length
                        ? t(
                            "仅讨论时不会操作电脑。请在上方选择电脑和文件夹，再设置审批。",
                            "Chat only never operates your computer. Choose a computer and folder above to manage approvals.",
                          )
                        : t(
                            "请先在电脑上为这个智能体授权文件夹，再回来设置审批。",
                            "Grant this agent access to a folder on your computer first.",
                          )}
                  </p>
                )}
                <button
                  className="wk-link"
                  onClick={() => {
                    if (leave()) onReview();
                  }}
                >
                  {t("查看审批与处理记录", "Review approvals and history")}
                </button>
              </>
            )}
          </>
        )}
      </div>
      <div className="wk-foot">
        {tab === "screen" && !dirty ? (
          <small />
        ) : error ? (
          <span role="alert">{error}</span>
        ) : (
          <small role="status">
            {busy ? t("正在同步…", "Syncing…") : notice || current?.title}
          </small>
        )}
        {dirty ? (
          <button
            disabled={busy || !draft.title.trim()}
            className="wk-action"
            onClick={() =>
              void call(() =>
                post("save", {
                  title: draft.title,
                  notes: draft.notes,
                  ...(data?.canEditShared &&
                  draft.sharedNotes !== data.sharedNotes
                    ? { sharedNotes: draft.sharedNotes }
                    : {}),
                  ...(data?.canEditPersonal &&
                  draft.personalNotes !== data.personalNotes
                    ? { personalNotes: draft.personalNotes }
                    : {}),
                }),
              )
            }
          >
            {t("保存记忆", "Save notes")}
          </button>
        ) : returnOnly || tab === "screen" ? (
          <button disabled={busy} className="wk-action" onClick={close}>
            {t("回到对话", "Back to chat")}
          </button>
        ) : (
          <button
            disabled={
              !data || busy || !!current?.stale || (!!workspace && !target)
            }
            className="wk-action"
            onClick={() => onUse(person, target)}
          >
            {data?.group
              ? "@" + person.name + t(" 继续", " Continue")
              : t("回到对话", "Back to chat")}
          </button>
        )}
      </div>
      {rulePrompt && (
        <ApprovalConfirmation
          rule={rulePrompt}
          dismiss={() => setRulePrompt(undefined)}
        />
      )}
    </dialog>,
    document.body,
  );
}
