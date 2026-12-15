import { Avatar } from "./Avatar";
import { AgentDetails } from "./ProfilePanels";
import { ComputerAccessPanel } from "./ComputerAccessPanel";
import { t as tr, useLanguage } from "./i18n";
import { useEffect, useState } from "react";
import {
  ArrowClockwise,
  CheckSquare,
  Copy,
  Info,
  Monitor,
  Plus,
  ShieldCheck,
  WarningCircle,
} from "@phosphor-icons/react";
import { syncLocalProviders } from "./provider-sync";
import { api, ApiError } from "./api";
import type { Member } from "./types";
import type { AgentProfile, Device, Task, Workspace } from "./control-types";
import { CollaborationPanel } from "./CollaborationPanel";
import { VerificationEvidenceView } from "./VerificationPanel";
const statusName: Record<string, string> = {
  connected: "已连接",
  configuration_required: "等待设置",
  not_installed: "尚未安装",
  adapter_pending: "等待验证连接",
  connection_failed: "连接失败",
  timeout: "读取超时",
  login_required: "需要登录",
  authenticated_subscription: "会员已登录",
  authenticated_other: "未使用会员账号",
};
export function AgentPanel({
  members,
  isOwner,
  userId,
  updated,
  onDirect,
}: {
  members: Member[];
  isOwner: boolean;
  userId: string;
  updated: () => Promise<unknown>;
  onDirect?: (member: Member) => Promise<void>;
}) {
  const [profiles, setProfiles] = useState<AgentProfile[]>([]),
    [busy, setBusy] = useState<string | null>(null),
    [error, setError] = useState("");
  const [localCoordinator, setLocalCoordinator] = useState(false);
  const reload = () => api<AgentProfile[]>("/agent-profiles").then(setProfiles);
  const [login, setLogin] = useState<{
    id: string;
    status: string;
    verificationUrl?: string;
    userCode?: string;
    expires: number;
  } | null>(null);
  useEffect(() => {
    if (!login || !["waiting", "verifying"].includes(login.status)) return;
    let active = true;
    const t = setInterval(() => {
      api<typeof login>("/agent-profiles/agent-codex/login/" + login.id)
        .then((value) => {
          if (!active || !value) return;
          setLogin(value);
          if (value.status === "succeeded") probe("agent-codex");
        })
        .catch((e) => {
          if (active) {
            setError(e.message);
            if (e instanceof ApiError && [404, 410].includes(e.status))
              setLogin({
                ...login,
                status: "expired",
                verificationUrl: undefined,
                userCode: undefined,
              });
          }
        });
    }, 2000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [login?.id, login?.status]);
  async function startLogin() {
    setBusy("agent-codex");
    setError("");
    try {
      setLogin(await api("/agent-profiles/agent-codex/login", "POST", {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  useEffect(() => {
    let active = true;
    api<AgentProfile[]>("/agent-profiles")
      .then(async (profiles) => {
        if (!active) return;
        setProfiles(profiles);
        if (window.threeBodyDesktop?.inspectProviders) {
          await syncLocalProviders();
          if (active) await reload();
        } else if (
          isOwner &&
          !import.meta.env.DEV &&
          (await api<{ mode: string }>("/health")).mode === "local"
        ) {
          setLocalCoordinator(true);
          await Promise.allSettled(
            profiles
              .filter((p) => p.snapshots.length === 0)
              .map((p) =>
                api(`/agent-profiles/${p.agentId}/probe`, "POST", {}),
              ),
          );
          if (active) await reload();
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    const timer = setInterval(() => {
      void api<AgentProfile[]>("/agent-profiles")
        .then((value) => {
          if (active) setProfiles(value);
        })
        .catch(() => {});
    }, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  async function probe(id: string) {
    setBusy(id);
    setError("");
    try {
      if (window.threeBodyDesktop?.inspectProviders) await syncLocalProviders();
      else if (localCoordinator)
        await api(`/agent-profiles/${id}/probe`, "POST", {});
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function select(profile: AgentProfile, value: string) {
    setBusy(profile.agentId);
    try {
      await api(`/agent-profiles/${profile.agentId}/selection`, "PUT", {
        mode: value === "auto" ? "auto" : "fixed",
        model: value === "auto" ? null : value,
        version: profile.selection.version,
      });
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {login && (
        <section className="pairing-box" aria-label={tr("Codex私人登录")}>
          <h3>{tr("连接你的Codex会员")}</h3>
          {login.status === "waiting" ? (
            <>
              <p>
                {tr(
                  "在OpenAI官方页面登录，并输入下方本次设备码。密码和验证码只在官方页面填写。",
                )}
              </p>
              <code>{login.userCode}</code>
              <a
                className="outline-button"
                href={login.verificationUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {tr("打开OpenAI官方登录页")}
              </a>
              <button
                className="text-button"
                onClick={async () =>
                  setLogin(
                    await api(
                      "/agent-profiles/agent-codex/login/" + login.id,
                      "DELETE",
                    ),
                  )
                }
              >
                {tr("取消本次登录")}
              </button>
            </>
          ) : (
            <p>
              {(
                {
                  verifying: tr("正在核对官方账号状态\u2026"),
                  succeeded: tr("会员账号已核对，正在更新套餐和额度。"),
                  failed: tr("登录未完成，请重试。"),
                  expired: tr("设备码已过期，请重新开始。"),
                  cancelled: tr("本次登录已取消。"),
                } as Record<string, string>
              )[login.status] || tr("正在连接\u2026")}
            </p>
          )}
        </section>
      )}
      {members
        .filter((m) => m.kind === "agent")
        .map((m) => {
          const p = profiles.find((p) => p.agentId === m.id),
            s = p?.snapshots[0];
          const showUsage =
            s &&
            !s.stale &&
            [
              "connected",
              "authenticated_subscription",
              "authenticated_other",
            ].includes(s.status);
          return (
            <section className="provider-card" key={m.id}>
              <div className="provider-heading">
                <Avatar member={m} />
                <span>
                  <h3>{m.name}</h3>
                  {m.role && m.role !== "角色待讨论" && <small>{m.role}</small>}
                </span>
                <span className="provider-state">
                  {s?.stale
                    ? tr("状态待更新")
                    : s
                      ? tr(statusName[s.status] || "状态未知")
                      : tr("尚未读取")}
                </span>
              </div>
              <div className="agent-actions">
                {s?.deviceName && <small>{s.deviceName}</small>}
                {onDirect && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void onDirect(m)}
                    aria-label={tr("发私信") + " " + m.name}
                  >
                    {tr("发私信")}
                  </button>
                )}
              </div>
              {s && (
                <dl>
                  {showUsage && s.plan && (
                    <div>
                      <dt>{tr("套餐")}</dt>
                      <dd>{s.plan}</dd>
                    </div>
                  )}
                  <div>
                    <dt>{tr("上次更新")}</dt>
                    <dd>
                      {new Date(s.capturedAt).toLocaleString(
                        document.documentElement.lang || "zh-CN",
                        {
                          month: "numeric",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        },
                      )}
                    </dd>
                  </div>
                </dl>
              )}
              <label className="model-field">
                {tr("使用模型")}
                <select
                  aria-label={m.name + tr("模型")}
                  value={
                    p?.selection.mode === "fixed"
                      ? p.selection.model || "auto"
                      : "auto"
                  }
                  disabled={busy !== null}
                  onChange={(e) => p && select(p, e.target.value)}
                >
                  <option value="auto">{tr("自动选择合适的模型")}</option>
                  {s?.models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name}
                    </option>
                  ))}
                </select>
              </label>
              {showUsage && s.quota.length ? (
                s.quota.map((q) => (
                  <div className="quota-row" key={q.id}>
                    <strong>{q.name}</strong>
                    <span>
                      {tr("本周期剩余")}{" "}
                      {q.primary?.remainingPercent === null ||
                      q.primary?.remainingPercent === undefined
                        ? tr("未知")
                        : q.primary.remainingPercent + "%"}
                    </span>
                    <small>
                      {q.primary?.resetsAt
                        ? tr("重置于 ") +
                          new Date(q.primary.resetsAt).toLocaleString("zh-CN")
                        : tr("重置时间未知")}
                    </small>
                  </div>
                ))
              ) : (
                <p className="quiet-note">
                  {s?.stale ? (
                    tr("刷新状态后可查看最新用量。")
                  ) : s?.status === "login_required" ? (
                    tr("请在这台电脑重新登录后查看用量。")
                  ) : s ? (
                    <>
                      {tr("额度：")}
                      {s.quotaError ? tr("本次读取失败") : tr("暂时无法查看")}
                    </>
                  ) : (
                    tr("在电脑上登录智能体后，可查看模型和额度。")
                  )}
                </p>
              )}
              {p && p.snapshots.length > 1 && (
                <details className="other-agent-devices">
                  <summary>
                    {tr("其他电脑")} · {p.snapshots.length - 1}
                  </summary>
                  {p.snapshots.slice(1).map((device, i) => (
                    <div key={i}>
                      <span>{device.deviceName || tr("电脑")}</span>
                      <small>
                        {device.stale
                          ? tr("状态待更新")
                          : tr(statusName[device.status] || "状态未知")}
                      </small>
                    </div>
                  ))}
                </details>
              )}
              {s?.modelError && (
                <p className="quiet-note">
                  {tr("暂时无法获取模型列表，请稍后刷新。")}
                </p>
              )}
              {s?.reason && (
                <details className="agent-diagnostic">
                  <summary>{tr("连接详情")}</summary>
                  <p className="quiet-note">{s.reason}</p>
                </details>
              )}
              {(window.threeBodyDesktop?.inspectProviders || isOwner) && (
                <button
                  className="outline-button"
                  disabled={busy !== null}
                  onClick={() => probe(m.id)}
                >
                  <ArrowClockwise size={16} />
                  {busy === m.id
                    ? tr("正在读取\u2026")
                    : window.threeBodyDesktop?.inspectProviders ||
                        localCoordinator
                      ? tr("检查本机连接")
                      : tr("刷新状态")}
                </button>
              )}
              {isOwner &&
                localCoordinator &&
                !window.threeBodyDesktop?.inspectProviders &&
                m.provider === "codex" &&
                s?.status === "login_required" && (
                  <button
                    className="outline-button"
                    onClick={startLogin}
                    disabled={
                      busy !== null ||
                      (!!login &&
                        ["waiting", "verifying"].includes(login.status))
                    }
                  >
                    {tr("连接Codex会员账号")}
                  </button>
                )}
              {(m.owner_id === userId || (!m.owner_id && isOwner)) && (
                <details className="agent-config">
                  <summary aria-label={tr("编辑") + " " + m.name}>
                    {tr("编辑资料")}
                  </summary>
                  <AgentDetails member={m} updated={updated} />
                </details>
              )}
            </section>
          );
        })}
      <div className="info-box">
        <ShieldCheck size={21} />
        <p>
          {tr(
            "检查连接只会读取账号、模型和额度。执行任务前仍需电脑所有人授权，额外付费默认关闭。",
          )}
        </p>
      </div>
    </>
  );
}
export function DevicePanel({ members }: { members: Member[] }) {
  const language = useLanguage();
  const text = (zh: string, en: string) => (language === "en" ? en : zh);
  const platformName = (platform: string) =>
    ({
      win32: "Windows",
      darwin: "macOS",
      linux: "Linux",
      harmonyos: "HarmonyOS",
      web: text("浏览器", "Browser"),
      "windows browser": text("Windows 浏览器", "Windows browser"),
      "macos browser": text("Mac 浏览器", "Mac browser"),
      "harmonyos browser": text("鸿蒙浏览器", "HarmonyOS browser"),
      "mobile browser": text("手机浏览器", "Mobile browser"),
      "web browser": text("网页浏览器", "Web browser"),
    })[platform.toLowerCase()] || platform;
  const [view, setView] = useState("folders");
  const [thisPC, setThisPC] = useState("");
  useEffect(() => {
    let live = true;
    void window.threeBodyDesktop
      ?.device?.()
      .then((device) => {
        if (live) setThisPC(device.id);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const [clients, setClients] = useState<
    {
      id: string;
      name: string;
      platform: string;
      client_version?: string;
      kind: string;
      last_seen: number;
    }[]
  >([]);
  const [devices, setDevices] = useState<Device[]>([]),
    [workspaces, setWorkspaces] = useState<Workspace[]>([]),
    [pairing, setPairing] = useState<{
      code: string;
      expires: number;
    } | null>(null),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState<string | null>(null);
  const reload = async () => {
    const [d, w, c] = await Promise.all([
      api<Device[]>("/devices"),
      api<Workspace[]>("/workspaces"),
      api<typeof clients>("/client-devices"),
    ]);
    setDevices(d);
    setWorkspaces(w);
    setClients(c);
  };
  useEffect(() => {
    reload().catch((e) => setError(e.message));
    const t = setInterval(() => reload().catch(() => {}), 10000);
    return () => clearInterval(t);
  }, []);
  async function pair() {
    try {
      setPairing(await api("/devices/pairing", "POST", {}));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const paired = devices.filter(
    (d) => !d.revoked && !d.capabilities.discoveryOnly,
  );
  return (
    <div className="device-settings">
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div
        className="device-tabs"
        role="tablist"
        aria-label={tr("电脑与文件夹")}
      >
        {[
          ["folders", "文件夹权限"],
          ["devices", "登录设备"],
          ["advanced", "高级设置"],
        ].map(([id, label]) => (
          <button
            role="tab"
            aria-selected={view === id}
            key={id}
            onClick={() => setView(id)}
          >
            {tr(label)}
          </button>
        ))}
      </div>
      {view === "devices" && (
        <>
          <div className="device-intro">
            <h3>{text("登录过的设备", "Signed-in devices")}</h3>
            <p>
              {text(
                "登录后还需单独授权才能操作电脑。请在「文件夹权限」里选择电脑、文件夹和智能体。",
                "Signing in does not grant computer access. Open Folder access to choose a computer, folder and agent.",
              )}
            </p>
          </div>
          {!clients.length && (
            <p className="quiet-note">
              {text("暂无设备记录", "No device records yet")}
            </p>
          )}
          {clients.map((c) => (
            <section className="device-card" key={c.id}>
              <Monitor size={24} />
              <div>
                <h3>
                  {c.name === c.platform ? platformName(c.platform) : c.name}
                  {c.id === thisPC &&
                    c.kind === "desktop" &&
                    text("（本机）", " (this PC)")}
                </h3>
                <small>
                  {c.name === c.platform
                    ? new Date(c.last_seen).toLocaleString(language)
                    : platformName(c.platform)}
                </small>
                <details className="permission-details">
                  <summary>
                    {text("查看设备信息", "Device information")}
                  </summary>
                  <p>
                    {text("最近连接", "Last connected")} ·{" "}
                    {new Date(c.last_seen).toLocaleString(language)}
                  </p>
                  {c.client_version && c.client_version !== "0.13.2" && (
                    <p>
                      {text("应用版本", "App version")} · {c.client_version}
                    </p>
                  )}
                </details>
              </div>
              <span
                className="device-presence"
                data-online={Date.now() - c.last_seen < 90000}
              >
                {Date.now() - c.last_seen < 90000 ? tr("在线") : tr("离线")}
              </span>
            </section>
          ))}
        </>
      )}
      {view === "folders" && <ComputerAccessPanel />}
      {view === "advanced" && (
        <div className="paired-computers">
          <div className="device-intro">
            <h3>{text("已配对的电脑", "Paired computers")}</h3>
            <p>
              {text(
                "这里管理能接收项目任务的电脑。聊天时可操作哪些文件和软件，请在「文件夹权限」里设置。",
                "Manage computers for project tasks here. Set access for chat requests under Folder access.",
              )}
            </p>
          </div>
          {paired.map((d) => (
            <section className="device-card" key={d.id}>
              <Monitor size={27} />
              <div>
                <h3>{d.name}</h3>
                <small>{platformName(d.platform)}</small>
                <p>
                  {d.online ? tr("在线") : tr("离线")} ·{" "}
                  {d.capabilities.executionAllowed
                    ? text("已通过安全检查", "Safety checks passed")
                    : text("还需完成安全检查", "Safety checks pending")}
                </p>
                {d.release && (
                  <details className="permission-details">
                    <summary>{text("查看版本", "Version details")}</summary>
                    <code>{d.release}</code>
                  </details>
                )}
                {confirm === d.id ? (
                  <div>
                    <p>
                      {text(
                        "撤销后，这台电脑会立即失去访问权限。请检查正在进行的任务，任务不会自动转到其他电脑。",
                        "Revoking access takes effect immediately. Check active tasks. They will not move to another computer.",
                      )}
                    </p>
                    <button
                      className="text-button"
                      onClick={async () => {
                        try {
                          await api("/devices/" + d.id, "DELETE");
                          setConfirm(null);
                          await reload();
                        } catch (e) {
                          setError((e as Error).message);
                        }
                      }}
                    >
                      {tr("确认撤销配对")}
                    </button>
                    <button
                      className="text-button"
                      onClick={() => setConfirm(null)}
                    >
                      {tr("保留配对")}
                    </button>
                  </div>
                ) : (
                  <button
                    className="text-button"
                    onClick={() => setConfirm(d.id)}
                  >
                    {tr("管理配对")}
                  </button>
                )}
              </div>
            </section>
          ))}
          {!paired.length && (
            <div className="empty compact">
              <Monitor size={40} />
              <h2>{tr("添加你的第一台电脑")}</h2>
              <p>{tr("家庭、办公或更多电脑都可以加入。")}</p>
            </div>
          )}
          {workspaces.map((w) => (
            <section key={w.id} className="workspace-card">
              <h3>{w.name}</h3>
              <small>{w.device_name}</small>
              <details className="permission-details">
                <summary>
                  {text("查看文件夹位置", "Show full folder path")}
                </summary>
                <code dir="ltr">{w.path}</code>
              </details>
              <label className="toggle-row">
                <span>
                  <strong>
                    {text(
                      "允许项目在此文件夹自动执行任务",
                      "Run project tasks automatically in this folder",
                    )}
                  </strong>
                  <small>
                    {text(
                      "启动前会检查文件隔离、会员和费用设置。不会开启额外付费。",
                      "File isolation, subscription and cost settings are checked before starting. Extra spending stays off.",
                    )}
                  </small>
                </span>
                <input
                  type="checkbox"
                  checked={!!w.enabled}
                  onChange={async (e) => {
                    try {
                      await api(`/workspaces/${w.id}/grant`, "PUT", {
                        enabled: e.target.checked,
                        allowExtraCost: false,
                        allowedAgents:
                          w.policy?.allowedAgents ||
                          members
                            .filter((m) => m.kind === "agent")
                            .map((m) => m.id),
                        preferredModels: w.policy?.preferredModels || [],
                        version: w.version || 0,
                      });
                      await reload();
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                />
              </label>
            </section>
          ))}
          <button className="primary full" onClick={pair}>
            <Plus size={18} />
            {tr("配对新电脑")}
          </button>
          {pairing && (
            <div className="pairing-box">
              <h3>{tr("在目标电脑完成配对")}</h3>
              <p>
                {text(
                  "只在你信任的电脑上输入下方一次性口令。请勿将口令或长期访问凭证发到聊天中。",
                  "Enter this one-time code only on a trusted computer. Never send it or account credentials in chat.",
                )}
              </p>
              <code>{pairing.code}</code>
              <button
                className="outline-button"
                onClick={() =>
                  navigator.clipboard
                    .writeText(pairing.code)
                    .catch(() => setError(tr("复制失败，请手动选择口令")))
                }
              >
                <Copy size={16} />
                {tr("复制一次性口令")}
              </button>
              <small>
                {tr("有效至")}
                {new Date(pairing.expires).toLocaleTimeString("zh-CN")}
                {tr("\u00B7 使用一次后失效")}
              </small>
              <details className="permission-details">
                <summary>
                  {text("如何在另一台电脑配对", "Pair on another computer")}
                </summary>
                <p>
                  {text(
                    "在那台电脑的项目目录运行",
                    "In the project folder on that computer, run",
                  )}{" "}
                  <code>npm run runner:pair</code>{" "}
                  {text(
                    "然后按提示输入服务器地址和上方口令。",
                    "Then enter the server address and the code above.",
                  )}
                </p>
              </details>
            </div>
          )}
          <div className="info-box">
            <Info size={21} />
            <p>
              {text(
                "配对后仍需单独授权文件夹并通过安全检查，智能体才能运行项目任务。",
                "Project tasks also require folder access and successful safety checks.",
              )}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
const taskStates: Record<string, string> = {
  queued: "等待执行条件",
  paused: "已暂停",
  pausing: "正在停止",
  cancelling: "正在取消",
  cancelled: "已取消",
  running: "执行中",
  completed: "已完成",
  blocked: "等待核对",
  assigned: "等待原电脑启动",
  review: "等待核验",
  verifying: "独立核验中",
};
export function TaskPanel({
  channelId,
  members,
  userId,
  isOwner,
}: {
  channelId: string;
  members: Member[];
  userId: string;
  isOwner: boolean;
}) {
  const [tasks, setTasks] = useState<Task[]>([]),
    [adding, setAdding] = useState(false),
    [title, setTitle] = useState(""),
    [goal, setGoal] = useState(""),
    [agent, setAgent] = useState(
      members.find((m) => m.kind === "agent")?.id || "",
    ),
    [dependencies, setDependencies] = useState<string[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const reload = () =>
    api<Task[]>("/tasks?channelId=" + encodeURIComponent(channelId)).then(
      (tasks) =>
        setTasks(
          tasks.filter(
            (t) =>
              !["coordinate", "reply", "help_reply"].includes(
                t.purpose || "work",
              ),
          ),
        ),
    );
  useEffect(() => {
    setTasks([]);
    reload().catch((e) => setError(e.message));
    const timer = setInterval(() => reload().catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, [channelId]);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/tasks", "POST", {
        channelId,
        title,
        goal,
        agentId: agent,
        dependencies,
        requestId: crypto.randomUUID(),
      });
      setAdding(false);
      setTitle("");
      setGoal("");
      setDependencies([]);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function action(t: Task, action: string) {
    try {
      await api("/tasks/" + t.id, "PATCH", { action, version: t.version });
      await reload();
    } catch (e) {
      setError((e as Error).message);
      await reload();
    }
  }
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="subtle">
        {tr("把讨论整理为可追踪的任务，依赖完成后再推进。")}
      </p>
      <CollaborationPanel channelId={channelId} members={members} />
      {tasks.map((t) => (
        <section className="task-card" key={t.id}>
          <div>
            <CheckSquare size={23} />
            <h3>{t.title}</h3>
            <span>{tr(taskStates[t.state] || "状态未知")}</span>
          </div>
          <p>{t.goal}</p>
          {t.verification && (
            <VerificationEvidenceView value={t.verification} />
          )}
          {t.blocker && <p className="quiet-note">{tr(t.blocker.message)}</p>}
          {t.runs.length > 0 && (
            <p className="quiet-note">
              {tr("最近执行：")}
              {t.runs[t.runs.length - 1].device_name || tr("已绑定的电脑")}
              {t.runs[t.runs.length - 1].model
                ? " · " + t.runs[t.runs.length - 1].model
                : ""}
            </p>
          )}
          <small>
            {tr("负责人：")}
            {members.find((m) => m.id === t.agent_id)?.name || tr("智能体")}
            {t.dependencies.length
              ? " · " + t.dependencies.length + tr("项前置任务")
              : ""}
          </small>
          {(isOwner || t.creator_id === userId) && (
            <div className="task-actions">
              {["queued", "assigned", "running", "verifying"].includes(
                t.state,
              ) && (
                <button onClick={() => action(t, "pause")}>{tr("暂停")}</button>
              )}
              {["paused", "blocked"].includes(t.state) && (
                <button onClick={() => action(t, "resume")}>
                  {tr("恢复排队")}
                </button>
              )}
              {!["completed", "cancelled", "pausing", "cancelling"].includes(
                t.state,
              ) && (
                <button onClick={() => action(t, "cancel")}>
                  {tr("取消任务")}
                </button>
              )}
              {t.state === "review" && (
                <button onClick={() => action(t, "accept")}>
                  {tr("确认结果")}
                </button>
              )}
            </div>
          )}
        </section>
      ))}
      {adding ? (
        <form onSubmit={create}>
          <label>
            {tr("任务名称")}
            <input
              required
              maxLength={150}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tr("例如：整理接口契约")}
            />
          </label>
          <label>
            {tr("目标与验收说明")}
            <textarea
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              maxLength={16000}
            />
          </label>
          <label>
            {tr("负责人")}
            <select
              value={agent}
              required
              onChange={(e) => setAgent(e.target.value)}
            >
              {members
                .filter((m) => m.kind === "agent")
                .map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </label>
          {tasks.length > 0 && (
            <div className="dependency-select">
              <h3>{tr("前置任务")}</h3>
              {tasks
                .filter((t) => t.state !== "cancelled")
                .map((t) => (
                  <label key={t.id}>
                    <input
                      type="checkbox"
                      checked={dependencies.includes(t.id)}
                      onChange={(e) =>
                        setDependencies(
                          e.target.checked
                            ? [...dependencies, t.id]
                            : dependencies.filter((d) => d !== t.id),
                        )
                      }
                    />
                    {t.title}
                  </label>
                ))}
            </div>
          )}
          <button className="primary full" disabled={busy}>
            {tr("保存任务")}
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => setAdding(false)}
          >
            {tr("返回任务列表")}
          </button>
        </form>
      ) : (
        <button
          className="primary full"
          onClick={() => setAdding(true)}
          disabled={!members.some((m) => m.kind === "agent")}
        >
          <Plus size={18} />
          {tr("添加任务")}
        </button>
      )}
      <div className="info-box">
        <WarningCircle size={21} />
        <p>
          {tr(
            "任务会真实保存；目前执行器仍在开发，不会把排队状态显示成已经执行或完成。",
          )}
        </p>
      </div>
    </>
  );
}
