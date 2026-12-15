import { useEffect, useRef, useState } from "react";
import {
  Bell,
  ShieldCheck,
  ChatsCircle,
  CaretRight,
  ArrowLeft,
  Checks,
  Clock,
  CheckCircle,
  XCircle,
  UserPlus,
} from "@phosphor-icons/react";
import { api } from "./api";
import { ComputerApprovals } from "./ComputerAccessPanel";
import "./notifications.css";
import { useLanguage } from "./i18n";
type Notice = {
  key: string;
  type: string;
  status: string;
  body: string;
  channel_id: string;
  sender_id: string;
  sender_name?: string;
  is_read: number;
  created: string;
  workspace_id?: string;
  workspace_name?: string;
  device_name?: string;
  summary?: {
    program: string;
    args: string[];
    cwd: string;
    mcp?: { method: string; params: { name?: string; arguments?: object } };
  };
  operationId?: string;
  autoApproved?: boolean;
  approvalReason?: "manual" | "other_member" | "handoff" | "earlier_task";
  resolved?: boolean;
};
type Page = { items: Notice[]; next: string | null; unread: number };
export function NotificationHistory({
  onConversation,
  onSettings,
  onChanged,
  unreadCount,
  friendships,
}: {
  onConversation: (id: string) => void;
  onSettings: (name: "backups" | "friends") => void;
  onChanged?: () => Promise<unknown> | void;
  unreadCount?: number;
  friendships?: import("./SocialPanels").SocialState;
}) {
  const language = useLanguage(),
    t = (zh: string, en: string) => (language === "en" ? en : zh);
  const [filter, setFilter] = useState<"all" | "unread" | "read">("all"),
    [data, setData] = useState<Page>({ items: [], next: null, unread: 0 }),
    [selected, setSelected] = useState<Notice | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [deciding, setDeciding] = useState(false);
  const title = (n: Notice) =>
    n.type === "agent"
      ? t("智能体需要处理", "Agent needs attention")
      : n.type === "backup"
        ? t("备份提醒", "Backup reminder")
        : n.type === "friend"
          ? t("好友申请", "Friend request")
          : n.type === "operation"
            ? n.body === "MCP"
              ? t("浏览器与软件操作", "Browser and app access")
              : t("电脑操作申请", "Computer action request")
            : n.type === "access"
              ? t("电脑权限记录", "Computer access")
              : n.type === "direct"
                ? n.sender_name
                  ? n.sender_name +
                    " " +
                    t("发来了私信", "sent you a private message")
                  : t("收到私信", "Private message")
                : n.sender_name
                  ? n.sender_name + " " + t("在群里提到了你", "mentioned you")
                  : t("有人提到了你", "You were mentioned");
  const status = (n: Notice) =>
    n.resolved && n.status === "pending"
      ? t("申请已失效", "Request no longer active")
      : {
          pending:
            n.type === "friend"
              ? t("待处理", "Pending")
              : t("等待审批", "Awaiting approval"),
          approved: t("已批准", "Approved"),
          running: t("正在执行", "Running"),
          completed: t("已完成", "Completed"),
          failed: t("执行失败", "Failed"),
          denied: t("已拒绝", "Declined"),
          cancelled: t("已取消", "Cancelled"),
          expired: t("已过期", "Expired"),
          grant_requested: t("申请权限", "Access requested"),
          grant_closed: t("申请已处理", "Request resolved"),
          grant_approved: t("已授权", "Access approved"),
          grant_revoked: t("已撤销", "Access revoked"),
          workspace_revoked: t("全部权限已撤销", "All access revoked"),
          region_unavailable: t(
            "该服务不支持当前网络地区",
            "Service unavailable in the current network region",
          ),
          reply_timeout: t("模型回复超时", "Model reply timed out"),
          quota_exhausted: t("会员额度已用完", "Membership quota exhausted"),
          quota_unknown: t(
            "无法确认会员额度",
            "Membership quota could not be verified",
          ),
          model_unavailable: t("所选模型不可用", "Selected model unavailable"),
          login_required: t(
            "请在电脑上登录智能体",
            "Sign in to the agent on your computer",
          ),
          connection_failed: t(
            "未能连接智能体",
            "Could not connect to the agent",
          ),
          reply_failed: t("智能体回复失败", "Agent reply failed"),
          protocol_rejected: t(
            "暂时无法显示智能体的回复",
            "Unable to display the agent reply",
          ),
          discussion_limit: t(
            "已达每个智能体的小时回复上限",
            "Hourly reply limit reached for this agent",
          ),
          outcome_unknown: t(
            "执行结果待核对，请勿重复操作",
            "Outcome unknown; check before repeating",
          ),
          BACKUP_WAITING_OFFSITE: t(
            "等待异地备份",
            "Waiting for offsite backup",
          ),
          BACKUP_CLOUD_FAILED: t(
            "云端备份未完成",
            "Cloud backup did not complete",
          ),
          BACKUP_RETENTION_FAILED: t(
            "备份清理需要检查",
            "Backup retention needs attention",
          ),
          BACKUP_SERVICE_FAILED: t(
            "备份服务需要检查",
            "Backup service needs attention",
          ),
          BACKUP_INTERRUPTED: t("备份已中断", "Backup interrupted"),
          accepted: t("已接受", "Accepted"),
          rejected: t("已拒绝", "Declined"),
        }[n.status] ||
        (n.type === "agent"
          ? t(
              "回复未完成，请查看来源会话",
              "Reply did not complete; open the conversation",
            )
          : t(n.is_read ? "已读" : "未读", n.is_read ? "Read" : "Unread"));
  const [marking, setMarking] = useState(false),
    [feedback, setFeedback] = useState("");
  const selectedRef = useRef<Notice | null>(null),
    loaded = useRef(30),
    currentFilter = useRef(filter),
    revision = useRef(0);
  function select(n: Notice | null) {
    selectedRef.current = n;
    setSelected(n);
  }
  const load = async () => {
    const request = ++revision.current;
    const filter = currentFilter.current;
    let p = await api<Page>("/notification-history?filter=" + filter);
    let items = p.items;
    while (p.next && items.length < loaded.current) {
      p = await api<Page>(
        "/notification-history?filter=" +
          filter +
          "&before=" +
          encodeURIComponent(p.next),
      );
      items = items.concat(p.items);
    }
    if (request !== revision.current) return;
    setData({
      ...p,
      items: items.filter(
        (n) => filter === "all" || !!n.is_read === (filter === "read"),
      ),
    });
    setLoading(false);
    setError("");
    const key = selectedRef.current?.key;
    if (key) {
      const detail = await api<Page>(
        "/notification-history?key=" + encodeURIComponent(key),
      );
      if (request === revision.current && selectedRef.current?.key === key)
        select(detail.items[0] || null);
    }
  };
  useEffect(() => {
    let active = true;
    const tick = () =>
      void load().catch((e) => {
        if (active) {
          setError(e.message);
          setLoading(false);
        }
      });
    tick();
    const timer = setInterval(tick, 5000);
    return () => {
      active = false;
      revision.current++;
      clearInterval(timer);
    };
  }, [filter, unreadCount, friendships?.incoming.length]);
  useEffect(() => {
    if (!feedback) return;
    const timeout = setTimeout(() => setFeedback(""), 3500);
    return () => clearTimeout(timeout);
  }, [feedback]);
  const date = (n: Notice) =>
    new Intl.DateTimeFormat(language === "en" ? "en-SG" : "zh-CN", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(n.created));
  const pending = (n: Notice) =>
    !n.resolved && (n.status === "pending" || n.status === "grant_requested");
  const context = (n: Notice) =>
    n.type === "operation"
      ? t(
          n.body === "MCP" ? "使用软件工具" : "运行电脑命令",
          n.body === "MCP" ? "Use a software tool" : "Run a computer command",
        )
      : n.type === "access"
        ? n.body?.includes("自动审批")
          ? t(
              "电脑所有人直接发起的任务自动审批",
              "Auto-approval for tasks started directly by the computer owner",
            )
          : t(
              "访问电脑上的项目文件夹",
              "Access a project folder on your computer",
            )
        : n.type === "friend"
          ? n.status === "pending"
            ? t("希望添加你为好友", "Wants to be your friend")
            : t("添加好友", "Connect as friends")
          : n.type === "agent"
            ? status(n)
            : n.body;
  const explanation = (n: Notice) =>
    pending(n)
      ? t("需要你确认后，才能继续。", "Your approval is needed to continue.")
      : n.status === "expired"
        ? t(
            "这项申请已过期，无需处理。",
            "This request has expired. No action is needed.",
          )
        : n.status === "denied" || n.status === "rejected"
          ? t("这项申请已被拒绝。", "This request was declined.")
          : n.status === "completed"
            ? t("这项操作已完成。", "This action has been completed.")
            : n.type === "agent"
              ? status(n)
              : t(
                  "处理结果已保存，可随时查看。",
                  "The outcome is saved for you to review.",
                );
  const Icon = ({ n }: { n: Notice }) =>
    n.type === "friend" ? (
      <UserPlus size={24} />
    ) : n.status === "expired" ? (
      <Clock size={25} />
    ) : [
        "denied",
        "rejected",
        "failed",
        "cancelled",
        "grant_revoked",
        "workspace_revoked",
      ].includes(n.status) ? (
      <XCircle size={25} />
    ) : pending(n) ? (
      <ShieldCheck size={25} />
    ) : n.type === "access" || n.type === "operation" ? (
      <CheckCircle size={25} />
    ) : (
      <ChatsCircle size={25} />
    );
  async function open(n: Notice) {
    setFeedback("");
    if (n.type !== "mention" && n.type !== "direct") select(n);
    try {
      await api("/notification-history/read", "POST", { keys: [n.key] });
      await load();
      await onChanged?.();
      if (n.type === "mention" || n.type === "direct")
        onConversation(n.channel_id);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function markAll() {
    if (marking || !data.unread) return;
    setMarking(true);
    setFeedback("");
    try {
      const result = await api<{ marked: number; unread: number }>(
        "/notification-history/read-all",
        "POST",
        {},
      );
      await load();
      await onChanged?.();
      setFeedback(
        t("已全部标为已读", "All notifications marked as read") +
          (result.marked
            ? t("（" + result.marked + " 条）", " (" + result.marked + ")")
            : ""),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setMarking(false);
    }
  }
  async function decideFriend(n: Notice, action: "accept" | "reject") {
    const request = friendships?.incoming.find(
      (r) => "friend:" + r.id === n.key && r.sender_id === n.sender_id,
    );
    if (deciding || !request) return;
    setDeciding(true);
    try {
      await api("/friends/requests/" + request.id, "PATCH", { action });
      await onChanged?.();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeciding(false);
    }
  }
  const tabs = [
    ["all", t("全部", "All"), t("全部通知", "All notifications")],
    ["unread", t("未读", "Unread"), t("未读通知", "Unread notifications")],
    ["read", t("已读", "Read"), t("已读通知", "Read notifications")],
  ] as const;
  function changeFilter(f: typeof filter) {
    if (currentFilter.current === f) return;
    currentFilter.current = f;
    revision.current++;
    loaded.current = 30;
    setFeedback("");
    setLoading(true);
    setData((d) => ({ ...d, items: [], next: null }));
    setFilter(f);
  }
  return (
    <section className="notice-history">
      {selected ? (
        <div className="notice-detail">
          <header className="notice-detail-nav">
            <button
              type="button"
              className="notice-back"
              onClick={() => select(null)}
            >
              <ArrowLeft size={20} />
              {t("返回通知", "Back to notifications")}
            </button>
          </header>
          <article className="notice-detail-content">
            <div className="notice-hero">
              <span
                className={
                  "notice-symbol " + (pending(selected) ? "needs-action" : "")
                }
              >
                <Icon n={selected} />
              </span>
              <span className="notice-status">{status(selected)}</span>
              <span className="notice-seen">
                {selected.is_read ? t("已读", "Read") : t("未读", "Unread")}
              </span>
            </div>
            <h2>{title(selected)}</h2>
            <p className="notice-explanation">{explanation(selected)}</p>
            <time className="notice-time" dateTime={selected.created}>
              {date(selected)}
            </time>
            <dl className="notice-facts">
              {selected.sender_name && (
                <div>
                  <dt>{t("来自", "From")}</dt>
                  <dd>{selected.sender_name}</dd>
                </div>
              )}
              <div>
                <dt>{t("事项", "Request")}</dt>
                <dd>{context(selected)}</dd>
              </div>
              {selected.device_name && (
                <div>
                  <dt>{t("执行设备", "Computer")}</dt>
                  <dd>{selected.device_name}</dd>
                </div>
              )}
              {selected.workspace_name && (
                <div>
                  <dt>{t("项目文件夹", "Project folder")}</dt>
                  <dd>{selected.workspace_name}</dd>
                </div>
              )}
            </dl>
            {pending(selected) &&
              (selected.type === "access" || selected.type === "operation") &&
              ((
                selected.type === "access"
                  ? selected.workspace_id && selected.sender_id
                  : selected.operationId
              ) ? (
                <ComputerApprovals
                  key={selected.key}
                  focus={
                    selected.type === "operation"
                      ? selected.operationId
                      : selected.sender_id
                  }
                  workspaceId={
                    selected.type === "access"
                      ? selected.workspace_id
                      : undefined
                  }
                  onDecision={() => {
                    void load();
                    void onChanged?.();
                  }}
                />
              ) : (
                <p className="notice-explanation" role="status">
                  {t(
                    "无法确认这条申请的范围，请前往「我 → 电脑与文件夹」核对。",
                    "Check this request under Me → Computers & folders. Its scope could not be verified here.",
                  )}
                </p>
              ))}
            {pending(selected) &&
              selected.type === "friend" &&
              friendships?.incoming.some(
                (r) =>
                  "friend:" + r.id === selected.key &&
                  r.sender_id === selected.sender_id,
              ) && (
                <div className="notice-friend-actions">
                  <button
                    type="button"
                    disabled={deciding}
                    onClick={() => void decideFriend(selected, "reject")}
                  >
                    {t("拒绝", "Decline")}
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={deciding}
                    onClick={() => void decideFriend(selected, "accept")}
                  >
                    {t("接受", "Accept")}
                  </button>
                </div>
              )}
            {(selected.autoApproved || selected.approvalReason) && (
              <p>
                {selected.autoApproved
                  ? t(
                      "已按授权范围自动批准",
                      "Automatically approved within scope",
                    )
                  : selected.approvalReason === "handoff"
                    ? t(
                        "智能体转交的任务需单独确认",
                        "A handoff needs separate review",
                      )
                    : selected.approvalReason === "other_member"
                      ? t(
                          "其他成员的任务需电脑所有人确认",
                          "Another member’s task needs the owner's approval",
                        )
                      : selected.approvalReason === "earlier_task"
                        ? t(
                            "任务在自动审批开启前发出",
                            "Sent before auto-approval was enabled",
                          )
                        : t(
                            "此会话与电脑当前为逐次审批",
                            "Ask for each action in this chat on this computer",
                          )}
              </p>
            )}
            {selected.summary && (
              <details key={selected.key} className="notice-technical">
                <summary>
                  {t("技术详情", "Technical details")}
                  <CaretRight size={17} />
                </summary>
                <div className="notice-technical-body">
                  <label>
                    {t("程序", "Program")}
                    <pre>{selected.summary.program}</pre>
                  </label>
                  <label>
                    {t("启动参数", "Arguments")}
                    <pre>{JSON.stringify(selected.summary.args, null, 2)}</pre>
                  </label>
                  {selected.summary.mcp && (
                    <label>
                      MCP
                      <pre>{JSON.stringify(selected.summary.mcp, null, 2)}</pre>
                    </label>
                  )}
                  <label>
                    {t("执行目录", "Working directory")}
                    <pre>{selected.summary.cwd}</pre>
                  </label>
                </div>
              </details>
            )}
            <footer className="notice-detail-footer">
              <button
                type="button"
                className="notice-source"
                onClick={() =>
                  selected.channel_id
                    ? onConversation(selected.channel_id)
                    : onSettings(
                        selected.type === "backup" ? "backups" : "friends",
                      )
                }
              >
                {selected.channel_id
                  ? t("查看相关会话", "Open conversation")
                  : selected.type === "friend"
                    ? t("查看好友", "View friends")
                    : t("查看详情", "View details")}
                <CaretRight size={18} />
              </button>
            </footer>
          </article>
        </div>
      ) : (
        <div className="notice-inbox">
          <header className="notice-toolbar">
            <h1>{t("通知", "Notifications")}</h1>
            <button
              className="notice-mark-all"
              type="button"
              disabled={!data.unread || marking}
              onClick={() => void markAll()}
            >
              <Checks size={18} />
              {marking
                ? t("正在标记…", "Marking…")
                : t("全部标为已读", "Mark all as read")}
            </button>
          </header>
          <div
            className="notice-filters"
            role="tablist"
            aria-label={t("通知范围", "Notification filter")}
          >
            {tabs.map(([f, label, alt], index) => (
              <button
                key={f}
                role="tab"
                type="button"
                aria-label={alt}
                aria-selected={filter === f}
                tabIndex={filter === f ? 0 : -1}
                onClick={() => changeFilter(f)}
                onKeyDown={(e) => {
                  const next =
                    e.key === "ArrowRight"
                      ? (index + 1) % 3
                      : e.key === "ArrowLeft"
                        ? (index + 2) % 3
                        : e.key === "Home"
                          ? 0
                          : e.key === "End"
                            ? 2
                            : null;
                  if (next === null) return;
                  e.preventDefault();
                  changeFilter(tabs[next][0]);
                  e.currentTarget.parentElement
                    ?.querySelectorAll("button")
                    [next]?.focus();
                }}
              >
                {label}
                {f === "unread" && data.unread > 0 && (
                  <span className="notice-count">
                    {data.unread > 99 ? "99+" : data.unread}
                  </span>
                )}
              </button>
            ))}
          </div>
          {feedback && (
            <p className="notice-feedback" role="status">
              {feedback}
            </p>
          )}
          {loading ? (
            <p className="notice-loading">{t("正在加载…", "Loading…")}</p>
          ) : !data.items.length ? (
            <div className="notice-empty">
              <span className="notice-symbol">
                <Bell size={30} />
              </span>
              <h3>
                {filter === "all"
                  ? t("暂时没有通知", "No notifications yet")
                  : filter === "read"
                    ? t("还没有已读通知", "No read notifications")
                    : t("没有未读通知", "You’re all caught up")}
              </h3>
              <p>
                {filter === "unread"
                  ? t(
                      "已读的申请仍可在「全部」中处理。",
                      "You can still respond to requests under All.",
                    )
                  : filter === "read"
                    ? t(
                        "查看过的通知会保留在这里。",
                        "Notifications you’ve opened will appear here.",
                      )
                    : t(
                        "需要你确认的事项会出现在这里。",
                        "Requests needing your attention will appear here.",
                      )}
              </p>
            </div>
          ) : (
            <div className="notification-list">
              {data.items.map((n) => (
                <button
                  type="button"
                  className={"notification-row " + (!n.is_read ? "unread" : "")}
                  key={n.key}
                  onClick={() => void open(n)}
                >
                  <span
                    className={
                      "notice-symbol" + (pending(n) ? " needs-action" : "")
                    }
                  >
                    <Icon n={n} />
                  </span>
                  <span className="notice-row-copy">
                    <span className="notice-row-heading">
                      <strong>{title(n)}</strong>
                      <span className="notice-seen">
                        {n.is_read ? t("已读", "Read") : t("未读", "Unread")}
                      </span>
                    </span>
                    <p>
                      {[
                        n.sender_name,
                        n.device_name || context(n),
                        n.workspace_name,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <span className="notice-row-meta">
                      <time dateTime={n.created}>{date(n)}</time>
                      <span className={pending(n) ? "needs-action" : ""}>
                        {status(n)}
                      </span>
                    </span>
                  </span>
                  <CaretRight className="notice-chevron" size={18} />
                </button>
              ))}
            </div>
          )}
          {data.next && (
            <button
              type="button"
              className="notice-load-more"
              onClick={() => {
                loaded.current = data.items.length + 30;
                void load().catch((e) => setError(e.message));
              }}
            >
              {t("加载更早通知", "Load earlier notifications")}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </section>
  );
}
