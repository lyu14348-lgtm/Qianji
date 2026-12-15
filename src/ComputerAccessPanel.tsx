import { useEffect, useState, useRef, useCallback } from "react";
import {
  FolderOpen,
  Browsers,
  Eye,
  PencilSimple,
  TerminalWindow,
  Monitor,
  ArrowLeft,
  ShieldCheck,
  Warning,
  CaretRight,
} from "@phosphor-icons/react";
import { Avatar } from "./Avatar";
import { api } from "./api";
import type { Channel, ExecutionTarget, State } from "./types";
import { useLanguage } from "./i18n";
import { HelpButton } from "./HelpButton";
import { syncLocalProviders } from "./provider-sync";
import "./computer-access.css";
import "./computer-consumer.css";
import "./grant-review.css";
type Rights = {
  read: boolean;
  write: boolean;
  execute: boolean;
  mcp?: boolean;
  autoApprove?: boolean;
};
type Grant = {
  id: string;
  agent_id: string;
  name: string;
  version: number;
  state: string;
  rights: Rights;
};
type Workspace = {
  id: string;
  name: string;
  path: string;
  device_name: string;
  active: number;
  revoked?: number;
  online: boolean;
  canManage: boolean;
  channel_id: string;
  grants: Grant[];
  agents: { id: string; name: string; provider?: string; avatarUrl?: string }[];
  events: { kind: string; summary: string; created: number }[];
};
type PendingGrant = {
  workspace_id: string;
  agent_id: string;
  id: string;
  version: number;
  agent_name: string;
  workspace_name: string;
  device_name: string;
  path: string;
  rights: Rights;
};
type Operation = {
  id: string;
  agent_name: string;
  workspace_name: string;
  device_name: string;
  summary: {
    program: string;
    args: string[];
    cwd: string;
    mcp?: {
      method?: string;
      params?: { name?: string; arguments?: { app?: unknown; url?: unknown } };
    };
  };
};
type Pending = { grants: PendingGrant[]; operations: Operation[] };
const emptyRights: Rights = {
  read: false,
  write: false,
  execute: false,
  mcp: false,
  autoApprove: false,
};
const approvalKey = (g: PendingGrant) =>
  JSON.stringify([
    g.id,
    g.version,
    g.workspace_id,
    g.agent_id,
    g.device_name,
    g.path,
    g.rights,
  ]);
function AutoApprovalRisk({ rights }: { rights: Rights }) {
  const lang = useLanguage();
  const t = (zh: string, en: string) => (lang === "en" ? en : zh);
  const actions = [
    rights.mcp && t("浏览器与软件", "Browser & apps"),
    rights.execute && t("运行命令", "Run commands"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="auto-approval-risk">
      <strong>
        <Warning weight="fill" size={18} />
        {t("高风险 · 自动审批", "High risk · Auto-approval")} · {actions}
      </strong>
      <p>
        {t(
          "你本人发起的新任务可直接执行以上操作，可能使用已登录的账号、访问文件夹外的数据或修改系统。",
          "The actions above can run without asking on your new tasks. They may use signed-in accounts, access other folders or change the system.",
        )}
      </p>
      <p>
        {t(
          "其他人发起或智能体转交的任务仍逐次审批，单独批准的群内自动转交除外。发送文件和登录验证仍须本人确认。",
          "Others’ requests and handoffs still need approval, except separately authorized automatic handoffs. Sending files and sign-in verification still need your confirmation.",
        )}
      </p>
    </div>
  );
}
function FolderPath({ path }: { path: string }) {
  const en = useLanguage() === "en";
  return (
    <details className="permission-details folder-path">
      <summary>{en ? "Show full folder path" : "查看文件夹位置"}</summary>
      <code dir="ltr">{path}</code>
    </details>
  );
}

// The tool name describes the request, not a guarantee about the program's
// behavior. Always show the actual program name and keep its exact input.
function OperationPreview({ summary }: { summary: Operation["summary"] }) {
  const en = useLanguage() === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const program =
    typeof summary.program === "string"
      ? summary.program.split(/[\\/]/).pop()
      : "";
  const { mcp } = summary;
  const params = mcp?.params;
  const input = params?.arguments;
  const describe = () => {
    if (!mcp) return t("运行电脑命令", "Run a command");
    if (mcp.method === "tools/list")
      return t("查看可用的软件功能", "List available app features");
    if (mcp.method === "tools/call")
      switch (params?.name) {
        case "list_windows":
          return t("查看已打开的窗口", "List open windows");
        case "inspect_window":
          return t(
            "查看窗口中的内容和按钮",
            "Read window contents and controls",
          );
        case "invoke_element":
          return t("点击窗口中的按钮或控件", "Click a control in a window");
        case "set_value":
          return t(
            "填写或替换输入框中的文字",
            "Enter or replace text in a field",
          );
        case "launch_app":
          if (input?.app === "calculator")
            return t("打开计算器", "Open Calculator");
          if (input?.app === "notepad") return t("打开记事本", "Open Notepad");
          return t("打开应用", "Open an app");
        case "open_url":
          if (typeof input?.url === "string") {
            try {
              const url = new URL(input.url);
              if (["https:", "http:"].includes(url.protocol))
                return t("打开网页", "Open website") + " · " + url.origin;
            } catch {
              /* Full input remains available for review. */
            }
          }
          return t(
            "打开网页，请核对网址",
            "Open a website. Check the address.",
          );
      }
    return t(
      "使用软件功能，请核对具体操作",
      "Use an app feature. Check the details.",
    );
  };
  return (
    <div className="operation-preview">
      <strong>{describe()}</strong>
      <span>
        {t("使用程序", "Program")} ·{" "}
        <bdi>{program || t("未说明", "Not specified")}</bdi>
      </span>
      <p>
        {t(
          "程序会使用你的电脑账号，可能访问其他文件、连接网络或修改系统。请核对操作详情，不确定时请拒绝。",
          "The program runs under your account and may access other files, use the network or change your system. Review the details and decline if unsure.",
        )}
      </p>
    </div>
  );
}
export function ComputerApprovals({
  focus,
  workspaceId,
  projectName,
  review,
  onDecision,
}: {
  focus?: string;
  workspaceId?: string;
  projectName?: string;
  review?: { id: string; version: number; subject: string };
  onDecision?: (decision: string) => void;
} = {}) {
  const lang = useLanguage(),
    t = (zh: string, en: string) => (lang === "en" ? en : zh);
  const [pending, setPending] = useState<Pending>({
      grants: [],
      operations: [],
    }),
    [unavailable, setUnavailable] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [expanded, setExpanded] = useState(""),
    [confirmed, setConfirmed] = useState("");
  const load = async () => setPending(await api<Pending>("/computer/pending"));
  useEffect(() => {
    let active = true;
    const tick = () =>
      api<Pending>("/computer/pending")
        .then((p) => {
          if (!active) return;
          setPending(p);
          setUnavailable(false);
        })
        .catch(() => {
          if (!active) return;
          setUnavailable(true);
          setConfirmed("");
        });
    void tick();
    const timer = setInterval(tick, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  async function decide(
    path: string,
    body: { decision: string; version?: number; confirmAutoApprove?: true },
  ) {
    if (busy) return;
    setConfirmed("");
    setBusy(true);
    setError("");
    try {
      await api(path, "POST", body);
      onDecision?.(body.decision);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const grants = pending.grants.filter(
    (g) =>
      (!focus || g.agent_id === focus) &&
      (!workspaceId || g.workspace_id === workspaceId) &&
      (!review || (g.id === review.id && g.version === review.version)),
  );
  const operations = workspaceId
    ? []
    : pending.operations.filter((o) => !focus || o.id === focus);
  if (review && !error && (unavailable || !grants.length)) {
    return (
      <div className="access-location" aria-live="polite">
        <div>
          <strong>{review.subject}</strong>
          <span>
            {unavailable
              ? t(
                  "暂时无法核对申请，正在重试…",
                  "Unable to verify this request. Retrying…",
                )
              : t("正在核对最新申请…", "Checking the latest request…")}
          </span>
        </div>
      </div>
    );
  }
  if (!grants.length && !operations.length && !error) return null;
  return (
    <section className="computer-approvals">
      <h2>
        <ShieldCheck size={22} />
        {t("等待你授权", "Awaiting your approval")}
      </h2>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {grants.map((g) => (
        <article className="computer-card grant-review" key={g.id}>
          <div className="grant-subject">
            <div>
              <strong>
                {g.agent_name} · {g.workspace_name}
              </strong>
              <small>
                {[g.device_name, projectName].filter(Boolean).join(" · ")}
              </small>
            </div>
            <FolderPath path={g.path} />
          </div>
          <p className="grant-requested">
            {t("申请权限", "Requested access")} ·{" "}
            {[
              g.rights.read ? t("读取文件", "Read files") : "",
              g.rights.write ? t("写入文件", "Write files") : "",
              g.rights.execute ? t("申请运行命令", "Request commands") : "",
              g.rights.mcp ? t("操作浏览器与软件", "Browser & apps") : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {g.rights.autoApprove === true ? (
            <>
              <AutoApprovalRisk rights={g.rights} />
              <label className="auto-approval-confirm">
                <input
                  type="checkbox"
                  disabled={busy || !(g.rights.execute || g.rights.mcp)}
                  checked={confirmed === approvalKey(g)}
                  onChange={(e) =>
                    setConfirmed(e.target.checked ? approvalKey(g) : "")
                  }
                />
                {t(
                  "我已核对电脑、文件夹和智能体，确认开启自动审批",
                  "I checked the computer, folder and agent and confirm auto-approval",
                )}
              </label>
            </>
          ) : (
            (g.rights.execute || g.rights.mcp) && (
              <p className="quiet-note">
                {t(
                  "每次操作仍需你批准，可能访问文件夹以外的内容。",
                  "Each action needs your approval and may access content outside this folder.",
                )}
              </p>
            )
          )}
          <div className="computer-actions grant-decision">
            <button
              disabled={
                busy ||
                (g.rights.autoApprove === true &&
                  (confirmed !== approvalKey(g) ||
                    !(g.rights.execute || g.rights.mcp)))
              }
              className="primary"
              onClick={() =>
                decide("/computer/grants/" + g.id + "/decision", {
                  version: g.version,
                  decision: "approve",
                  ...(g.rights.autoApprove === true &&
                  confirmed === approvalKey(g)
                    ? { confirmAutoApprove: true as const }
                    : {}),
                })
              }
            >
              {g.rights.autoApprove === true
                ? t(
                    "批准权限并开启自动审批",
                    "Approve access and auto-approval",
                  )
                : t("批准权限", "Approve access")}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                decide("/computer/grants/" + g.id + "/decision", {
                  version: g.version,
                  decision: "revoke",
                })
              }
            >
              {t("拒绝", "Decline")}
            </button>
          </div>
        </article>
      ))}
      {operations.map((o) => (
        <article className="computer-card operation-approval" key={o.id}>
          <div className="operation-target">
            <Monitor size={20} aria-hidden />
            <span>
              <strong>{o.agent_name}</strong> · {o.device_name} /{" "}
              {o.workspace_name}
            </span>
          </div>
          <OperationPreview summary={o.summary} />
          <details className="permission-details">
            <summary>
              {t("查看完整操作与参数", "View full action and arguments")}
            </summary>
            <pre dir="ltr" tabIndex={0}>
              {JSON.stringify(o.summary, null, 2)}
            </pre>
          </details>
          <button
            type="button"
            className="operation-review"
            aria-expanded={expanded === o.id}
            onClick={() => setExpanded(expanded === o.id ? "" : o.id)}
          >
            {expanded === o.id
              ? t("暂不决定", "Decide later")
              : t("核对后决定", "Review and decide")}
            <CaretRight size={17} aria-hidden />
          </button>
          {expanded === o.id && (
            <>
              <small>
                {t(
                  "只对上面这一次操作生效。",
                  "Your decision applies to this action only.",
                )}
              </small>
              <div className="computer-actions">
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    decide("/computer/operations/" + o.id + "/decision", {
                      decision: "approve",
                    })
                  }
                >
                  {t("仅批准这一次", "Approve once")}
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    decide("/computer/operations/" + o.id + "/decision", {
                      decision: "deny",
                    })
                  }
                >
                  {t("拒绝执行", "Deny")}
                </button>
              </div>
            </>
          )}
        </article>
      ))}
    </section>
  );
}
const available = (w: Workspace) => !!w.active && !w.revoked;
const grantFor = (w: Workspace, id: string) =>
  w.grants.find((g) => g.agent_id === id);
const effective = (grant?: Grant) =>
  grant && grant.state !== "revoked"
    ? { ...emptyRights, ...grant.rights }
    : emptyRights;

// The folder grant is a default. A DM and its source group may use
// different rules for the same approved grant. Never infer one from the other.
function ChatApprovalRule({
  channelId,
  direct,
  workspaceId,
  grant,
}: {
  channelId: string;
  direct: boolean;
  workspaceId: string;
  grant: Grant;
}) {
  const en = useLanguage() === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const [rule, setRule] = useState<
    { auto: boolean; followsDefault: boolean } | "loading" | "unknown"
  >("loading");
  const { agent_id: agentId, version } = grant;
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const { targets } = await api<{ targets: ExecutionTarget[] }>(
          "/computer/targets?channelId=" + encodeURIComponent(channelId),
          "GET",
          undefined,
          {
            cache: "no-store",
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(8000),
            ]),
          },
        );
        if (controller.signal.aborted) return;
        const match = targets.find(
          (item) =>
            item.workspaceId === workspaceId &&
            item.agentId === agentId &&
            item.grantVersion === version &&
            item.isOwner === true,
        );
        setRule(
          match &&
            typeof match.autoApprove === "boolean" &&
            Number.isSafeInteger(match.approvalVersion)
            ? {
                auto: match.autoApprove,
                followsDefault: match.approvalVersion === 0,
              }
            : "unknown",
        );
      } catch {
        if (!controller.signal.aborted) setRule("unknown");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 4000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [channelId, workspaceId, agentId, version]);
  return (
    <div className="grant-chat-rule" aria-live="polite">
      <ShieldCheck size={21} weight="duotone" aria-hidden />
      <div>
        <strong>
          {direct
            ? t("本次私信", "This private chat")
            : t("本群", "This group")}
          {" · "}
          {rule === "loading"
            ? t("正在核对审批方式…", "Checking approval settings…")
            : rule === "unknown"
              ? t("暂时无法确认审批方式", "Approval setting unavailable")
              : rule.auto
                ? t("本人新任务自动审批", "Auto-approve my new tasks")
                : t("每次询问", "Ask each time")}
        </strong>
        <small>
          {typeof rule === "object" &&
            (rule.followsDefault
              ? t("沿用文件夹默认设置。", "Uses the folder default. ")
              : t("已单独设置。", "Set separately. "))}
          {t(
            "点聊天里的智能体头像，进入「协作与审批」调整。",
            "Select the agent’s avatar in chat and open Collaboration.",
          )}
        </small>
      </div>
    </div>
  );
}
function AgentIcon({ agent }: { agent: Workspace["agents"][number] }) {
  const builtIn = ["codex", "antigravity", "qoder"].find(
    (k) => agent.id === "agent-" + k,
  );
  return (
    <Avatar
      member={{
        ...agent,
        kind: "agent",
        role: "",
        provider: agent.provider || builtIn,
      }}
    />
  );
}
export function ComputerAccessPanel({
  channelId,
  software = false,
  direct = false,
  directAgentId,
  conversations,
}: {
  channelId?: string;
  software?: boolean;
  direct?: boolean;
  directAgentId?: string;
  conversations?: Channel[];
}) {
  const lang = useLanguage(),
    t = (zh: string, en: string) => (lang === "en" ? en : zh);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]),
    [projects, setProjects] = useState<Channel[]>([]),
    [project, setProject] = useState(channelId || ""),
    [selected, setSelected] = useState(""),
    [agent, setAgent] = useState(""),
    [quick, setQuick] = useState(software),
    [busy, setBusy] = useState(false),
    [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [success, setSuccess] = useState("");
  const request = useRef(0),
    view = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    const id = ++request.current;
    const result = await api<Workspace[]>(
      "/computer/workspaces" +
        (channelId && !direct
          ? "?channelId=" + encodeURIComponent(channelId)
          : ""),
      "GET",
      undefined,
      { cache: "no-store" },
    );
    if (id === request.current) {
      setWorkspaces(result);
      setReady(true);
    }
  }, [channelId, direct]);
  useEffect(() => {
    let live = true;
    void load().catch((e) => {
      if (live) setError(e.message);
    });
    if (!channelId)
      void api<State>("/state")
        .then((s) => {
          if (!live) return;
          const groups = s.channels.filter(
            (c) =>
              !c.dissolved &&
              (c.kind === "group" ||
                c.members.some((id) =>
                  s.members.some(
                    (person) => person.id === id && person.kind === "agent",
                  ),
                )),
          );
          setProjects(groups);
          setProject((old) =>
            groups.some((c) => c.id === old) ? old : groups[0]?.id || "",
          );
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    const timer = setInterval(() => void load().catch(() => {}), 4000);
    return () => {
      live = false;
      request.current++;
      clearInterval(timer);
    };
  }, [load, channelId]);
  useEffect(() => {
    const body = view.current?.closest(".sheet-body");
    if (body && !view.current?.closest(".channel-settings")) body.scrollTop = 0;
  }, [selected, agent, quick]);
  async function act(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function navigate(folder = "", id = "", mode = quick) {
    setSelected(folder);
    setAgent(id);
    setQuick(mode);
    setSuccess("");
    setError("");
  }
  // A private chat can use the owner's project grant. Keep the original
  // project identity and never offer a different agent or a different DM.
  const scoped = direct
    ? workspaces
        .filter(
          (item) =>
            item.canManage &&
            (item.channel_id === channelId ||
              (conversations?.some(
                (c) =>
                  c.id === item.channel_id &&
                  c.kind === "group" &&
                  !c.dissolved,
              ) &&
                item.agents.some((person) => person.id === directAgentId))),
        )
        .map((item) => ({
          ...item,
          agents: item.agents.filter((person) => person.id === directAgentId),
          grants: item.grants.filter(
            (grant) => grant.agent_id === directAgentId,
          ),
        }))
    : workspaces;
  const w = scoped.find((item) => item.id === selected),
    a = w?.agents.find((item) => item.id === agent),
    g = w && grantFor(w, agent);
  const reviewing = !!(
    w &&
    a &&
    g?.state === "pending" &&
    w.canManage &&
    available(w)
  );
  const desktop = !!window.threeBodyDesktop?.pickDirectory;
  const pick = () =>
    act(async () => {
      if (!window.threeBodyDesktop?.pickDirectory) return;
      await syncLocalProviders();
      const chosen = await window.threeBodyDesktop.pickDirectory(project);
      if (chosen) {
        const saved = await api<Workspace>(
          "/computer/workspaces",
          "POST",
          chosen,
        );
        navigate(saved.id);
      }
    });
  const visible = scoped.filter(
    (x) => channelId || software || x.channel_id === project,
  );
  const groupName = (item: Workspace) =>
    direct
      ? item.channel_id === channelId
        ? t("本次私信", "This private chat")
        : conversations?.find((p) => p.id === item.channel_id)?.name
      : (conversations || projects).find((p) => p.id === item.channel_id)?.name;
  const status = (item: Workspace, grant?: Grant) => {
    if (!available(item)) return t("已停用", "Disabled");
    if (grant?.state === "pending") return t("待审批", "Pending");
    if (
      grant?.state === "approved" &&
      grant.rights.autoApprove === true &&
      (!quick || grant.rights.mcp)
    )
      return t(
        "文件夹默认 · 自动审批已开启",
        "Folder default · Auto-approval on",
      );
    if (quick)
      return grant?.state === "approved" && grant.rights.mcp
        ? t("已开启", "On")
        : t("未开启", "Off");
    return grant?.state === "approved"
      ? t("已授权", "Approved")
      : t("未授权", "No access");
  };
  const device = (item: Workspace) => (
    <span className="device-line">
      {item.device_name}
      {visible.some(
        (other) =>
          other.id !== item.id &&
          other.device_name === item.device_name &&
          other.name === item.name &&
          groupName(item) === groupName(other),
      ) && " · #" + item.id.slice(-6)}{" "}
      ·{" "}
      <span className={available(item) && item.online ? "access-online" : ""}>
        {!available(item)
          ? t("已停用", "Disabled")
          : item.online
            ? t("在线", "Online")
            : t("离线", "Offline")}
      </span>
    </span>
  );
  const agents = (item: Workspace) =>
    item.agents.length ? (
      <div className="access-list">
        {item.agents.map((person) => {
          const grant = grantFor(item, person.id);
          const enabled =
            available(item) &&
            grant?.state === "approved" &&
            (!quick || grant.rights.mcp);
          return (
            <button
              key={person.id}
              className="access-row agent-row"
              onClick={() => navigate(item.id, person.id)}
            >
              <AgentIcon agent={person} />
              <span className="access-row-copy">
                <strong>{person.name}</strong>
                {!quick && (
                  <small>
                    {grant?.state === "approved" && available(item)
                      ? [
                          grant.rights.read ? t("读取", "Read") : "",
                          grant.rights.write ? t("编辑", "Edit") : "",
                          grant.rights.execute ? t("命令", "Commands") : "",
                          grant.rights.mcp
                            ? t("浏览器与软件", "Browser & software")
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : t("设置文件和软件权限", "Manage access")}
                  </small>
                )}
              </span>
              <span
                className={
                  "access-status " +
                  (enabled
                    ? "approved"
                    : grant?.state === "pending"
                      ? "pending"
                      : "")
                }
              >
                {status(item, grant)}
              </span>
              <CaretRight size={16} />
            </button>
          );
        })}
      </div>
    ) : (
      <p className="quiet-note">
        {t("请先在项目群添加智能体。", "Add an agent to this group first.")}
      </p>
    );
  const projectPicker = !channelId && (
    <label>
      {t("授权会话", "Conversation for access")}
      <select
        aria-label={t("授权会话", "Conversation for access")}
        value={project}
        onChange={(e) => {
          setProject(e.target.value);
          navigate();
        }}
      >
        {projects.map((c) => (
          <option key={c.id} value={c.id}>
            {c.kind === "direct" ? t("私信 · ", "Private · ") + c.name : c.name}
          </option>
        ))}
      </select>
    </label>
  );
  const addFolder = desktop && (
    <button className="primary" disabled={busy || !project} onClick={pick}>
      <FolderOpen size={18} />
      {t("添加文件夹", "Add folder")}
    </button>
  );
  const help = (
    <HelpButton
      title={t(
        "浏览器与软件权限在哪里？",
        "Where is browser & software access?",
      )}
    >
      <p>
        {t(
          "选择智能体，打开“操作浏览器与软件”，保存并申请授权。核对电脑、文件夹和权限后，点“批准权限”。",
          "Select an agent, turn on Browser & software and submit. Check the computer, folder and permissions before approving.",
        )}
      </p>
      <p>
        {t(
          "默认在「通知」里逐次审批。自动审批只适用于你本人的新任务。群内转交需单独设置，发送文件和登录验证仍须本人确认。",
          "Review each action in Notifications by default. Automatic approval applies to your new tasks. Group handoffs require separate settings. Sending files and sign-in verification still need confirmation.",
        )}
      </p>
      <p>
        {t(
          "浏览器和软件可单独授权。安装其他工具或运行脚本才需要另开“运行命令”。",
          "Browser and app access works separately. Enable Run commands to install tools or run scripts.",
        )}
      </p>
    </HelpButton>
  );
  return (
    <div ref={view} className="computer-access" data-reviewing={reviewing}>
      {direct && !selected && (
        <p className="scope-note">
          {t(
            "可在电脑端为本次私信添加专用文件夹。更改已有项目的权限，也会影响原项目。",
            "Add a private folder in the desktop app. Changes to a project folder also apply to that project.",
          )}
        </p>
      )}
      {(w || selected || (quick && !software)) && (
        <nav className="access-back">
          <button
            disabled={busy}
            onClick={() => {
              if (a && !quick) navigate(selected);
              else if (selected) navigate();
              else navigate("", "", false);
            }}
          >
            <ArrowLeft size={18} />
            {quick && selected
              ? t("返回智能体列表", "Back to agents")
              : a
                ? t("返回文件夹", "Back to folder")
                : t("返回文件夹列表", "Back to folders")}
          </button>
        </nav>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {success && (
        <p className="access-feedback" role="status">
          {success}
        </p>
      )}
      {!ready ? (
        !error && (
          <p aria-live="polite">{t("正在读取权限…", "Loading permissions…")}</p>
        )
      ) : (selected && !w) || (agent && !a) ? (
        <p>
          {t(
            "此授权范围已变更，请返回列表。",
            "Access has changed. Go back to the list.",
          )}
        </p>
      ) : w ? (
        <>
          {!reviewing && (
            <>
              <header className="access-heading">
                {a ? (
                  <AgentIcon agent={a} />
                ) : (
                  <span className="access-symbol">
                    <FolderOpen size={25} />
                  </span>
                )}
                <div>
                  <h3>{a?.name || w.name}</h3>
                  <p>{device(w)}</p>
                </div>
                {a && <span className="access-status">{status(w, g)}</span>}
              </header>
              <div className="access-location">
                <FolderOpen size={18} />
                <div>
                  <strong>
                    {[groupName(w), w.name].filter(Boolean).join(" · ")}
                  </strong>
                  <FolderPath key={w.id + ":" + agent} path={w.path} />
                </div>
              </div>
            </>
          )}
          {!available(w) && (
            <p className="quiet-note">
              {t(
                "文件夹已停用，请在执行电脑重新选择。",
                "Select this folder again on its computer.",
              )}
            </p>
          )}
          {a ? (
            <>
              {channelId &&
                w.canManage &&
                available(w) &&
                g?.state === "approved" &&
                (g.rights.mcp || g.rights.execute) && (
                  <ChatApprovalRule
                    key={JSON.stringify([channelId, w.id, g.id, g.version])}
                    channelId={channelId}
                    workspaceId={w.id}
                    direct={direct}
                    grant={g}
                  />
                )}
              {reviewing && g && (
                <ComputerApprovals
                  key={g.id + g.version}
                  workspaceId={w.id}
                  projectName={groupName(w)}
                  review={{
                    id: g.id,
                    version: g.version,
                    subject: [a.name, w.device_name, w.name].join(" · "),
                  }}
                  focus={a.id}
                  onDecision={(decision) => {
                    setSuccess(
                      decision === "approve" && g.rights.autoApprove
                        ? t(
                            "文件夹已默认开启自动审批，仅限你本人的新任务。",
                            "The folder now uses auto-approval for your new tasks by default.",
                          )
                        : decision === "approve"
                          ? t(
                              "已授权。请回到对应会话发起任务。",
                              "Approved. Send a task in the corresponding conversation.",
                            )
                          : t("已拒绝授权", "Access declined"),
                    );
                    void load().catch((e) => setError(e.message));
                    view.current?.scrollIntoView({ block: "start" });
                  }}
                />
              )}
              {quick && (
                <button
                  type="button"
                  className="text-button permission-more"
                  onClick={() => navigate(w.id, a.id, false)}
                >
                  {t("全部权限与预设", "All permissions and presets")}
                </button>
              )}
              <PermissionEditor
                key={w.id + ":" + a.id + ":" + (g?.version || 0)}
                w={w}
                grant={g}
                quick={quick}
                busy={busy}
                onEdit={() => setSuccess("")}
                save={(rights) =>
                  act(async () => {
                    const result = await api<{ autoApprove?: boolean }>(
                      "/computer/workspaces/" + w.id + "/grants/" + a.id,
                      "PUT",
                      { version: g?.version || 0, rights },
                    );
                    if (rights.autoApprove && result?.autoApprove !== true) {
                      setError(
                        t(
                          "服务器未确认自动审批。请核对待审批的实际权限，更新服务器后再申请。",
                          "The server did not confirm auto-approval. Review the actual pending permissions and update the server before requesting it again.",
                        ),
                      );
                    } else
                      setSuccess(
                        rights.autoApprove
                          ? t(
                              "自动审批申请已提交。请核对下方权限，批准后生效。",
                              "Auto-approval requested. Check the access below before approving.",
                            )
                          : t(
                              "权限申请已提交，请核对后批准。",
                              "Request submitted. Check the details before approving.",
                            ),
                      );
                    view.current?.scrollIntoView({ block: "start" });
                  })
                }
                revoke={() =>
                  act(async () => {
                    if (!g) return;
                    await api(
                      "/computer/grants/" + g.id + "/decision",
                      "POST",
                      { version: g.version, decision: "revoke" },
                    );
                    setSuccess(t("已撤销这项授权。", "Access revoked."));
                  })
                }
              />
            </>
          ) : (
            <>
              <div className="access-section-heading">
                <h4>{t("智能体权限", "Agent access")}</h4>
                <span>
                  {w.agents.length} {t("位智能体", "agents")}
                </span>
              </div>
              {agents(w)}
              <details className="access-activity">
                <summary>{t("最近的操作", "Recent activity")}</summary>
                {w.events.length ? (
                  w.events.map((e, i) => (
                    <p key={i}>
                      {new Date(e.created).toLocaleString(
                        lang === "en" ? "en-GB" : "zh-CN",
                      )}{" "}
                      · {e.summary}
                    </p>
                  ))
                ) : (
                  <p>{t("还没有操作记录", "No activity yet")}</p>
                )}
              </details>
              {w.canManage &&
                available(w) &&
                (!direct || w.channel_id === channelId) && (
                  <button
                    className="access-danger"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          t(
                            "撤销这个文件夹的全部权限？后续操作将停止，已完成的修改不会撤回。",
                            "Revoke access for every agent in this folder? Completed changes remain.",
                          ),
                        )
                      )
                        void act(() =>
                          api(
                            "/computer/workspaces/" + w.id + "/revoke",
                            "POST",
                            {},
                          ),
                        );
                    }}
                  >
                    {t(
                      "撤销此文件夹的全部权限",
                      "Revoke all access to this folder",
                    )}
                  </button>
                )}
            </>
          )}
        </>
      ) : (
        <>
          {quick ? (
            <>
              <section className="access-intro software-intro">
                <span className="access-symbol">
                  <Browsers size={27} weight="duotone" />
                </span>
                <div>
                  <h3>{t("选择智能体", "Choose an agent")}</h3>
                  <p>
                    {t(
                      "先找对电脑和文件夹，再选择智能体。默认每次操作都需要你批准。",
                      "Find the computer and folder, then choose an agent. Each action needs your approval by default.",
                    )}
                  </p>
                </div>
              </section>
              {visible.map((item) => (
                <section className="software-scope" key={item.id}>
                  <header>
                    <Monitor size={19} />
                    <div>
                      <strong>{device(item)}</strong>
                      <small>
                        {[groupName(item), item.name]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </div>
                  </header>
                  {agents(item)}
                </section>
              ))}
            </>
          ) : (
            <>
              <button
                className="access-row software-link"
                onClick={() => navigate("", "", true)}
              >
                <span className="access-symbol small">
                  <Browsers size={23} weight="duotone" />
                </span>
                <span className="access-row-copy">
                  <strong>{t("浏览器与软件", "Browser & software")}</strong>
                  <small>
                    {t(
                      "选择谁能打开网页、点击和填写内容",
                      "Choose who can open sites, click and fill in fields",
                    )}
                  </small>
                </span>
                <CaretRight size={17} />
              </button>
              <div className="access-toolbar">
                {projectPicker}
                {addFolder}
              </div>
              <div className="access-section-heading">
                <h4>{t("项目文件夹", "Project folders")}</h4>
                <span>{visible.length}</span>
              </div>
              <div className="access-list">
                {visible.map((item) => (
                  <button
                    className="access-row"
                    key={item.id}
                    onClick={() => navigate(item.id)}
                  >
                    <span className="access-symbol small">
                      <FolderOpen size={22} />
                    </span>
                    <span className="access-row-copy">
                      <strong>
                        {direct
                          ? [groupName(item), item.name]
                              .filter(Boolean)
                              .join(" / ")
                          : item.name}
                      </strong>
                      <small>{device(item)}</small>
                    </span>
                    <span className="access-status">
                      {
                        item.grants.filter(
                          (g) => available(item) && g.state === "approved",
                        ).length
                      }{" "}
                      {t("已授权", "approved")}
                    </span>
                    <CaretRight size={17} />
                  </button>
                ))}
              </div>
            </>
          )}
          {!visible.length && (
            <div className="access-empty">
              <FolderOpen size={36} />
              <strong>
                {t("先选择项目文件夹", "Choose a project folder first")}
              </strong>
              <p>
                {!channelId && !projects.length
                  ? t(
                      "请先与智能体发起私信，或加入项目群。",
                      "Start a private chat with an agent or join a group first.",
                    )
                  : desktop
                    ? t(
                        "授权会绑定这台电脑、会话和文件夹。",
                        "Access is scoped to this computer, conversation and folder.",
                      )
                    : t(
                        "在执行电脑的千机客户端添加文件夹，再来选择智能体。",
                        "Add a folder in Qianji for Windows, then choose an agent here.",
                      )}
              </p>
              {quick && desktop && (
                <div className="access-toolbar">
                  {projectPicker}
                  {addFolder}
                </div>
              )}
            </div>
          )}
          {help}
        </>
      )}
    </div>
  );
}
function PermissionEditor({
  w,
  grant,
  quick,
  busy,
  onEdit,
  save,
  revoke,
}: {
  w: Workspace;
  grant?: Grant;
  quick: boolean;
  busy: boolean;
  onEdit: () => void;
  save: (rights: Rights) => Promise<void>;
  revoke: () => Promise<void>;
}) {
  const lang = useLanguage(),
    t = (zh: string, en: string) => (lang === "en" ? en : zh);
  const initial = effective(grant);
  const [rights, setRights] = useState<Rights>({ ...initial });
  const changed = (Object.keys(emptyRights) as (keyof Rights)[]).some(
    (k) => !!rights[k] !== !!initial[k],
  );
  const enabled = w.canManage && available(w);
  const pending = grant?.state === "pending";
  const any = !!(rights.read || rights.write || rights.execute || rights.mcp);
  const allowsAuto = !!(rights.execute || rights.mcp);
  const presets = [
    {
      label: t("仅读取", "Read only"),
      Icon: Eye,
      rights: { ...emptyRights, read: true },
    },
    {
      label: t("读写文件", "Read & write"),
      Icon: PencilSimple,
      rights: { ...emptyRights, read: true, write: true },
    },
    {
      label: t("仅浏览器与软件", "Browser & apps only"),
      Icon: Browsers,
      rights: { ...emptyRights, mcp: true },
    },
  ];
  const choices = {
    mcp: [
      Browsers,
      t("操作浏览器与软件", "Browser & software"),
      t(
        "打开网页、点击按钮或填写表单。默认每次都要你批准",
        "Open sites, click buttons or fill out forms. Review each action by default.",
      ),
    ],
    read: [
      Eye,
      t("读取文件", "Read files"),
      t("查看此文件夹中的内容", "View the contents of this folder"),
    ],
    write: [
      PencilSimple,
      t("编辑文件", "Edit files"),
      t("在此文件夹中创建或修改文件", "Create or edit files in this folder"),
    ],
    execute: [
      TerminalWindow,
      t("运行命令", "Run commands"),
      t(
        "安装其他工具或运行脚本，默认逐次审批",
        "Install tools or run scripts. Each action needs approval by default.",
      ),
    ],
  } as const;
  function option(k: keyof typeof choices) {
    const [Icon, title, desc] = choices[k];
    return (
      <label className="access-option" key={k}>
        <Icon size={21} weight="duotone" />
        <span>
          <strong>{title}</strong>
          <small>{desc}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={!!rights[k]}
          disabled={!enabled || busy || pending}
          onChange={(e) => {
            onEdit();
            setRights({
              ...rights,
              [k]: e.target.checked,
              ...(k === "mcp" || k === "execute" ? { autoApprove: false } : {}),
            });
          }}
        />
      </label>
    );
  }
  return (
    <>
      <div className="access-section-heading">
        <h4>
          {pending
            ? t("待审批的设置", "Settings awaiting approval")
            : quick
              ? t("软件权限", "Software access")
              : t("文件夹权限", "Folder access")}
          {changed && (
            <small className="pending-edits">{t("未保存", "Unsaved")}</small>
          )}
        </h4>
        <HelpButton title={t("权限说明", "About access")}>
          <p>
            {t(
              "电脑端可以直接操作支持的浏览器和软件，无需同时开启“运行命令”。可用操作取决于软件本身。",
              "Supported Windows apps can be controlled without enabling Run commands. Available actions depend on the app.",
            )}
          </p>
          <p>
            {t(
              "文件读写限于所选目录。命令和软件操作可访问目录之外的内容。默认逐次审批，仅对你本人直接发起的任务可开启自动审批。发送文件和登录验证仍须本人确认。",
              "Commands and apps may access data outside the folder. You can opt into auto-approval for your own direct requests. File sending and sign-in verification remain manual.",
            )}
          </p>
        </HelpButton>
      </div>
      {!quick && enabled && !pending && (
        <section className="access-presets">
          <strong>{t("快速选择权限", "Quick permissions")}</strong>
          <div>
            {presets.map((p) => (
              <button
                type="button"
                key={p.label}
                disabled={busy}
                aria-pressed={(
                  Object.keys(emptyRights) as (keyof Rights)[]
                ).every((k) => !!rights[k] === !!p.rights[k])}
                onClick={() => {
                  onEdit();
                  setRights({ ...p.rights });
                }}
              >
                <p.Icon weight="duotone" size={20} aria-hidden />
                {p.label}
              </button>
            ))}
          </div>
          <p>
            {t(
              "选择后会替换下方设置，自动审批默认关闭。批准后生效。",
              "A preset replaces the settings below and turns auto-approval off after approval.",
            )}
          </p>
        </section>
      )}
      {pending && (
        <p className="scope-note">
          {t(
            "申请待审批。请先批准或拒绝，再修改权限。",
            "Approve or decline the pending request before editing permissions.",
          )}
        </p>
      )}
      <div className="access-options">
        {option("mcp")}
        {!quick && (["read", "write", "execute"] as const).map(option)}
        <label className="access-option grant-folder-mode">
          <ShieldCheck size={21} weight="duotone" />
          <span>
            <strong>
              {t("自动审批 · 文件夹默认", "Auto-approval · Folder default")}
            </strong>
            <small>
              {!allowsAuto
                ? t(
                    "先开启「操作浏览器与软件」或「运行命令」。",
                    "Enable Browser & software or Run commands first.",
                  )
                : t(
                    "仅限你的新任务。私信和群聊可单独设置。更改软件或命令权限会重置此开关。",
                    "For your new tasks. Each chat can override it. Changing app or command access resets this switch.",
                  )}
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label={t("自动审批", "Auto-approval")}
            checked={!!rights.autoApprove}
            disabled={!enabled || busy || pending || !allowsAuto}
            onChange={(e) => {
              onEdit();
              setRights({ ...rights, autoApprove: e.target.checked });
            }}
          />
        </label>
      </div>
      {rights.autoApprove && !pending && <AutoApprovalRisk rights={rights} />}
      {grant?.state === "approved" &&
        grant.rights.autoApprove &&
        !rights.autoApprove && (
          <p className="scope-note caution">
            {t(
              "文件夹当前自动审批仍有效。提交后原权限暂停，也可以立即撤销全部权限。",
              "This folder’s default is still automatic. Submit to pause access or revoke all permissions immediately.",
            )}
          </p>
        )}
      {quick && !changed && !pending && (
        <p className="scope-note">
          {t(
            "Windows 已内置基础工具，无需开启「运行命令」。可在「通知」查看操作和待审批的申请。",
            "Basic Windows tools do not require Run commands. Review actions and pending requests in Notifications.",
          )}
        </p>
      )}
      {quick &&
        !pending &&
        (["read", "write", "execute"] as const).some((k) => rights[k]) && (
          <p className="scope-note">
            {t("同时保留", "Keep existing access")} ·{" "}
            {(["read", "write", "execute"] as const)
              .filter((k) => rights[k])
              .map((k) => choices[k][1])
              .join(" · ")}
          </p>
        )}
      {!w.canManage && (
        <p className="scope-note">
          {t(
            "只有这台电脑的所有人可以修改权限。",
            "Only this computer’s owner can change access.",
          )}
        </p>
      )}
      {enabled && !pending && (
        <div className="access-footer" data-changed={changed}>
          {changed && grant?.state === "approved" && any && (
            <p className="grant-change-note">
              {t(
                "提交后原权限暂停。重新授权将重置相关私信、群聊的审批和转交设置。",
                "Submitting pauses access. New access resets related chat approval and handoff settings.",
              )}
            </p>
          )}
          {any || !changed ? (
            <button
              className="primary"
              disabled={!changed || busy || !any}
              onClick={() => void save(rights)}
            >
              {busy
                ? t("保存中…", "Saving…")
                : t("保存并申请授权", "Save & request access")}
            </button>
          ) : (
            <button
              className="access-danger"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    t(
                      "这是此智能体在这个文件夹的最后一项权限，确定撤销？",
                      "Revoke this agent’s last permission in this folder?",
                    ),
                  )
                )
                  void revoke();
              }}
            >
              {t("确认撤销权限", "Confirm revocation")}
            </button>
          )}
          {(!quick || grant?.rights.autoApprove) &&
            grant?.state === "approved" &&
            any && (
              <button
                className="access-danger"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      t(
                        "撤销此智能体在这个文件夹的全部权限？相关私信、群聊的审批和转交设置也会重置。",
                        "Revoke all access for this agent in this folder? This resets related chat approval and handoff settings.",
                      ),
                    )
                  )
                    void revoke();
                }}
              >
                {t("撤销全部权限", "Revoke all access")}
              </button>
            )}
        </div>
      )}
    </>
  );
}
