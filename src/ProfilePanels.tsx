import { ComputerAccessPanel } from "./ComputerAccessPanel";
import { HelpButton } from "./HelpButton";
import {
  CaretLeft,
  CaretRight,
  BookOpen,
  Plus,
  ArrowsClockwise,
} from "@phosphor-icons/react";
import { t as tr, setLanguage as changeLanguage } from "./i18n";
import { useEffect, useState } from "react";
import { api, storage } from "./api";
import { CommandPermissions } from "./SocialPanels";
import { VerificationPanel } from "./VerificationPanel";
import type { State, Member, Channel } from "./types";
export function PasswordRecovery({
  done,
  cancel,
}: {
  done: (email: string) => void;
  cancel: () => void;
}) {
  const [email, setEmail] = useState(""),
    [code, setCode] = useState(""),
    [password, setPassword] = useState(""),
    [confirm, setConfirm] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [cooldown, setCooldown] = useState(0);
  useEffect(() => {
    if (!cooldown) return;
    const timer = setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (password !== confirm) {
          setMessage(tr("两次密码不一致"));
          return;
        }
        setBusy(true);
        setMessage("");
        try {
          await api("/auth/password/reset", "POST", {
            email,
            code,
            newPassword: password,
          });
          setPassword("");
          setConfirm("");
          setCode("");
          done(email.trim());
        } catch (error) {
          setMessage((error as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        {tr("已验证的账号邮箱")}
        <input
          type="email"
          required
          maxLength={254}
          autoComplete="email"
          disabled={busy}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setCode("");
          }}
        />
      </label>
      <div className="inline-fields">
        <label>
          {tr("邮箱验证码")}
          <input
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            disabled={busy}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={busy || cooldown > 0 || !email}
          onClick={async () => {
            setBusy(true);
            setMessage("");
            try {
              await api("/auth/email/code", "POST", {
                email,
                purpose: "reset",
              });
              setCooldown(60);
              setMessage(tr("如果邮箱已绑定账号，验证码会发送到该邮箱。"));
            } catch (error) {
              setMessage((error as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {cooldown ? `${cooldown}s` : tr("获取验证码")}
        </button>
      </div>
      <label>
        {tr("新密码")}
        <input
          required
          type="password"
          minLength={8}
          maxLength={12}
          autoComplete="new-password"
          disabled={busy}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={tr("8～12个字符")}
        />
      </label>
      <label>
        {tr("确认新密码")}
        <input
          required
          type="password"
          minLength={8}
          maxLength={12}
          autoComplete="new-password"
          disabled={busy}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </label>
      <p className="quiet-note">
        {tr("重设后所有平台会话将退出。未绑定邮箱的旧账号请联系平台所有者。")}
      </p>
      <p role="status" className="form-error">
        {message}
      </p>
      <button className="primary full" disabled={busy}>
        {tr("重设密码")}
      </button>
      <button
        type="button"
        className="text-button"
        disabled={busy}
        onClick={cancel}
      >
        {tr("返回登录")}
      </button>
    </form>
  );
}
export async function avatarImage(file: File): Promise<string> {
  if (
    !/^image\/(png|jpeg|webp)$/.test(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    throw new Error(tr("请选择5MB以内的PNG、JPEG或WebP图片"));
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(tr("无法读取图片")));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const size = Math.min(image.naturalWidth, image.naturalHeight);
    canvas
      .getContext("2d")!
      .drawImage(
        image,
        (image.naturalWidth - size) / 2,
        (image.naturalHeight - size) / 2,
        size,
        size,
        0,
        0,
        256,
        256,
      );
    return canvas.toDataURL("image/png").split(",")[1];
  } finally {
    URL.revokeObjectURL(url);
  }
}
export function AvatarUpload({
  actor,
  endpoint,
  updated,
}: {
  actor: {
    name: string;
    avatarUrl?: string | null;
  };
  endpoint: string;
  updated: () => Promise<unknown>;
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <div className="avatar-editor">
      <span className="avatar large portrait">
        {actor.avatarUrl ? (
          <img src={actor.avatarUrl} alt="" />
        ) : (
          actor.name.slice(0, 1)
        )}
      </span>
      <label className="file-choice">
        {busy ? tr("正在上传\u2026") : tr("更换头像")}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          disabled={busy}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setBusy(true);
            setError("");
            try {
              await api(endpoint, "PUT", { base64: await avatarImage(file) });
              await updated();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}
export function AccountPanel({
  me,
  updated,
}: {
  me: State["me"];
  updated: () => Promise<unknown>;
}) {
  const [accountPage, setAccountPage] = useState("profile");
  const [name, setName] = useState(me.name),
    [language, setLanguage] = useState(me.language || "zh-CN");
  const [current, setCurrent] = useState(""),
    [password, setPassword] = useState(""),
    [repeat, setRepeat] = useState("");
  const [email, setEmail] = useState(me.email || ""),
    [code, setCode] = useState("");
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(work: () => Promise<unknown>, success = tr("已保存")) {
    setBusy(true);
    setMessage("");
    try {
      await work();
      await updated();
      setMessage(success);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="profile-editor settings-panel">
      {accountPage !== "profile" && (
        <div className="child-page-header">
          <button
            type="button"
            className="icon-button"
            aria-label={tr("返回个人资料")}
            onClick={() => {
              setAccountPage("profile");
              setCurrent("");
              setPassword("");
              setRepeat("");
              setCode("");
              setMessage("");
            }}
          >
            <CaretLeft size={21} />
          </button>
          <h3>{tr(accountPage === "email" ? "邮箱与安全" : "修改密码")}</h3>
        </div>
      )}
      {accountPage === "profile" && (
        <>
          <AvatarUpload
            actor={me}
            endpoint="/account/avatar"
            updated={updated}
          />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() =>
                api("/account/profile", "PUT", {
                  name,
                  language,
                  version: me.profileVersion || 0,
                }),
              );
            }}
          >
            <label>
              {tr("显示名称")}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={40}
              />
            </label>
            <label>
              {tr("界面语言")}
              <select
                value={language}
                onChange={(e) => (
                  setLanguage(e.target.value as "zh-CN" | "en"),
                  changeLanguage(e.target.value as "zh-CN" | "en")
                )}
              >
                <option value="zh-CN">{tr("简体中文")}</option>
                <option value="en">English</option>
              </select>
            </label>
            <button className="primary" disabled={busy}>
              {tr("保存资料")}
            </button>
          </form>
          <div className="settings-group">
            <button
              type="button"
              className="settings-row"
              onClick={() => setAccountPage("email")}
            >
              <span>
                <strong>{tr("邮箱与安全")}</strong>
              </span>
              <small>{me.emailVerified ? tr("已验证") : tr("待验证")}</small>
              <CaretRight size={16} />
            </button>
            <button
              type="button"
              className="settings-row"
              onClick={() => setAccountPage("password")}
            >
              <span>
                <strong>{tr("修改密码")}</strong>
              </span>
              <CaretRight size={16} />
            </button>
          </div>
        </>
      )}
      {accountPage === "email" && (
        <p className="quiet-note">
          {me.emailVerified
            ? tr("邮箱已验证，可用邮箱登录")
            : tr("绑定并验证邮箱后，可用邮箱登录")}
        </p>
      )}
      {accountPage !== "profile" && (
        <label>
          {tr("当前密码")}
          <input
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            autoComplete="current-password"
            maxLength={128}
          />
        </label>
      )}
      {accountPage === "email" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(async () => {
              await api("/account/email", "PUT", {
                email,
                code,
                currentPassword: current,
              });
              setCode("");
              setCurrent("");
            });
          }}
        >
          <label>
            {tr("邮箱")}
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              maxLength={254}
            />
          </label>
          <div className="inline-fields">
            <label>
              {tr("邮箱验证码")}
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
              />
            </label>
            <button
              type="button"
              disabled={busy || !current || !email}
              onClick={() =>
                void submit(async () => {
                  await api("/auth/email/code", "POST", {
                    email,
                    currentPassword: current,
                  });
                }, tr("验证码邮件已发送"))
              }
            >
              {tr("获取验证码")}
            </button>
          </div>
          <button className="primary" disabled={busy || !current}>
            {tr("验证并绑定邮箱")}
          </button>
        </form>
      )}
      {accountPage === "password" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (password !== repeat) {
              setMessage(tr("两次新密码不一致"));
              return;
            }
            void submit(async () => {
              await api("/account/password", "POST", {
                currentPassword: current,
                newPassword: password,
              });
              setCurrent("");
              setPassword("");
              setRepeat("");
            });
          }}
        >
          <label>
            {tr("新密码")}
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={12}
              placeholder={tr("8～12个字符")}
            />
          </label>
          <label>
            {tr("确认新密码")}
            <input
              type="password"
              value={repeat}
              onChange={(e) => setRepeat(e.target.value)}
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={12}
            />
          </label>
          <button className="primary" disabled={busy || !current}>
            {tr("修改密码并退出其他设备")}
          </button>
        </form>
      )}
      <p className="quiet-note">{tr("平台密码与各厂商会员账号独立保存。")}</p>
      {message && (
        <p className="form-message" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
export function AgentEditor({ updated }: { updated: () => Promise<unknown> }) {
  const [catalog, setCatalog] = useState<
    { id: string; name: string; command: string; adapter: string }[]
  >([
    {
      id: "codex",
      name: "Codex",
      command: "codex",
      adapter: "codex_appserver",
    },
    {
      id: "antigravity",
      name: "Antigravity",
      command: "agy",
      adapter: "acp",
    },
    {
      id: "qoder",
      name: "Qoder",
      command: "qodercli",
      adapter: "qoder_sdk",
    },
    {
      id: "claude",
      name: "Claude Code",
      command: "claude",
      adapter: "claude_print",
    },
    {
      id: "qwen",
      name: "Qwen Code",
      command: "qwen",
      adapter: "acp",
    },
    {
      id: "kimi",
      name: "Kimi CLI",
      command: "kimi",
      adapter: "acp",
    },
    {
      id: "cursor",
      name: "Cursor CLI",
      command: "cursor-agent",
      adapter: "cursor_print",
    },
    {
      id: "deepseek",
      name: "DeepSeek Harness",
      command: "dsh",
      adapter: "acp",
    },
  ]);
  useEffect(() => {
    void api<typeof catalog>("/provider-catalog")
      .then((items) => {
        if (items.length) setCatalog(items);
      })
      .catch(() => {});
  }, []);
  const [adding, setAdding] = useState(false),
    [name, setName] = useState(""),
    [role, setRole] = useState(""),
    [provider, setProvider] = useState("codex"),
    [command, setCommand] = useState("codex"),
    [adapter, setAdapter] = useState("codex_appserver"),
    [error, setError] = useState("");
  return (
    <div className="agent-editor">
      <button className="primary" onClick={() => setAdding(!adding)}>
        {tr("添加智能体")}
      </button>
      {adding && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api("/agents", "POST", {
                name,
                role,
                provider,
                commandName: command,
                adapter,
              });
              await updated();
              setAdding(false);
              setName("");
              setRole("");
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          <label>
            {tr("名称")}
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              required
            />
          </label>
          <label>
            {tr("智能体类型")}
            <select
              value={provider}
              onChange={(e) => {
                const p = e.target.value;
                setProvider(p);
                const entry = catalog.find((item) => item.id === p);
                setCommand(entry?.command || "");
                setAdapter(entry?.adapter || "manual");
                if (!name || catalog.some((item) => item.name === name))
                  setName(entry?.name || "");
              }}
            >
              {catalog.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
              <option value="custom">{tr("自定义智能体")}</option>
            </select>
          </label>
          <details
            key={provider}
            className="agent-connection"
            open={provider === "custom" || !command}
          >
            <summary>{tr("连接设置")}</summary>
            <label>
              {tr("启动命令名称")}
              <input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                onInvalid={(e) => {
                  const panel = e.currentTarget.closest("details");
                  if (panel) panel.open = true;
                }}
                pattern="[A-Za-z0-9_.-]{1,80}"
                required
                placeholder={tr("例如：claude")}
              />
            </label>
            {provider === "custom" && (
              <label>
                {tr("连接方式")}
                <select
                  value={adapter}
                  onChange={(e) => setAdapter(e.target.value)}
                >
                  <option value="manual">{tr("稍后设置")}</option>
                  <option value="acp">ACP</option>
                </select>
              </label>
            )}
          </details>
          <label>
            {tr("默认角色（可留空）")}
            <input
              value={role}
              onChange={(e) => setRole(e.target.value)}
              maxLength={200}
              placeholder={tr("例如：用户增长、设计师、研究员")}
            />
          </label>
          <p className="quiet-note">
            {tr(
              "添加后可以邀请它加入群聊。要让它回复或执行任务，请先在对应电脑上安装并登录。",
            )}
          </p>
          <button className="primary">{tr("添加")}</button>
        </form>
      )}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}
export function AgentDetails({
  member,
  updated,
}: {
  member: Member;
  updated: () => Promise<unknown>;
}) {
  const [name, setName] = useState(member.name),
    [role, setRole] = useState(member.role),
    [error, setError] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api("/agents/" + member.id, "PUT", { name, role });
          await updated();
        } catch (e) {
          setError((e as Error).message);
        }
      }}
    >
      <AvatarUpload
        actor={member}
        endpoint={"/agents/" + member.id + "/avatar"}
        updated={updated}
      />
      <label>
        {tr("名称")}
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={60}
        />
      </label>
      <label>
        {tr("默认角色")}
        <input
          value={role}
          onChange={(e) => setRole(e.target.value)}
          maxLength={200}
        />
      </label>
      <button className="primary">{tr("保存智能体资料")}</button>
      {error && <p className="form-error">{error}</p>}
    </form>
  );
}
export function ChannelSettings({
  channel,
  me,
  members,
  available,
  updated,
  close,
}: {
  channel: Channel;
  me: State["me"];
  members: Member[];
  available: Member[];
  updated: () => Promise<unknown>;
  close: () => void;
}) {
  const [groupPage, setGroupPage] = useState("overview");
  const pageNames: Record<string, string> = {
    members: "成员管理",
    roles: "项目角色",
    permissions: "电脑操作权限",
    checks: "自动成果核验",
    management: "会话管理",
  };
  const [action, setAction] = useState(""),
    [confirm, setConfirm] = useState(""),
    [error, setError] = useState("");
  const canManage = me.role === "owner" || channel.owner_id === me.id;
  const [newMember, setNewMember] = useState("");
  return (
    <div className="channel-management settings-panel">
      {groupPage === "overview" ? (
        <div className="settings-group">
          {channel.kind === "group" && (
            <HelpButton title="群聊回应规则">
              <p>
                {tr(
                  "普通群消息会邀请本群智能体参与讨论。单独 @ 只交给指定成员，@所有人交给全部智能体。",
                )}
              </p>
              <p>
                {tr(
                  "智能体回复不会自动触发下一轮；已读需要实际处理消息。电脑操作仍需原有授权与审批。",
                )}
              </p>
            </HelpButton>
          )}
          {Object.entries(pageNames)
            .filter(
              ([key]) =>
                (canManage || !["members", "roles"].includes(key)) &&
                (channel.kind === "group" || key === "management"),
            )
            .map(([key, title]) => (
              <button
                type="button"
                className="settings-row"
                key={key}
                onClick={() => setGroupPage(key)}
              >
                <span>
                  <strong>{tr(title)}</strong>
                </span>
                <CaretRight size={16} />
              </button>
            ))}
        </div>
      ) : (
        <div className="child-page-header">
          <button
            type="button"
            className="icon-button"
            aria-label={tr("返回会话设置")}
            onClick={() => {
              setGroupPage("overview");
              setAction("");
              setConfirm("");
              setError("");
            }}
          >
            <CaretLeft size={21} />
          </button>
          <h3>{tr(pageNames[groupPage])}</h3>
        </div>
      )}

      {groupPage === "members" &&
        canManage &&
        channel.kind === "group" &&
        !channel.dissolved && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await api(`/channels/${channel.id}/members`, "POST", {
                  add: [newMember],
                  remove: [],
                });
                setNewMember("");
                await updated();
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            <label>
              {tr("添加成员或智能体")}
              <select
                value={newMember}
                onChange={(e) => setNewMember(e.target.value)}
                required
              >
                <option value="">{tr("选择成员")}</option>
                {available
                  .filter(
                    (m) =>
                      m.kind !== "system" && !channel.members.includes(m.id),
                  )
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
              </select>
            </label>
            <button className="primary" disabled={!newMember}>
              {tr("加入项目群")}
            </button>
          </form>
        )}
      {groupPage === "roles" && canManage && !channel.dissolved && (
        <>
          <h3>{tr("项目角色")}</h3>
          <p className="quiet-note">
            {tr("角色可由你设置，也可先在群中讨论后确定。")}
          </p>
          {members
            .filter((m) => m.kind === "agent")
            .map((m) => (
              <form
                className="role-form"
                key={m.id}
                onSubmit={async (e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  try {
                    await api(`/channels/${channel.id}/role`, "POST", {
                      agentId: m.id,
                      role: String(form.get("role") || ""),
                    });
                    await updated();
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                <label>
                  {m.name}
                  <input
                    name="role"
                    defaultValue={channel.roles?.[m.id] ?? m.role}
                    maxLength={200}
                    placeholder={tr("待讨论分工")}
                  />
                </label>
                <button>{tr("保存角色")}</button>
              </form>
            ))}
        </>
      )}
      {channel.kind === "group" && !channel.dissolved && (
        <>
          {groupPage === "permissions" && (
            <>
              <ComputerAccessPanel channelId={channel.id} />
              <CommandPermissions channelId={channel.id} />
            </>
          )}
          {groupPage === "checks" && (
            <VerificationPanel key={channel.id} channelId={channel.id} />
          )}
        </>
      )}
      {groupPage === "management" && (
        <>
          <div className="conversation-actions">
            <button onClick={() => setAction("clear")}>
              {tr("清空我的消息记录")}
            </button>
            <button onClick={() => setAction("hide")}>
              {tr("删除此会话")}
            </button>
            {channel.kind === "group" && canManage && !channel.dissolved && (
              <button className="danger" onClick={() => setAction("dissolve")}>
                {tr("解散项目群")}
              </button>
            )}
          </div>
          {action && (
            <form
              className="confirmation-panel"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await api(`/channels/${channel.id}/${action}`, "POST", {
                    confirm,
                  });
                  await updated();
                  close();
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              <p>
                {action === "clear"
                  ? tr("只清空你看到的消息，不影响其他成员。")
                  : action === "hide"
                    ? tr("从你的消息列表移除；新消息或重新发起对话可恢复。")
                    : tr(
                        "解散后保留历史记录，活动任务等待停止确认。请输入群名确认。",
                      )}
              </p>
              {action === "dissolve" && (
                <input
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  required
                  placeholder={channel.name}
                />
              )}
              <button
                className="danger"
                disabled={action === "dissolve" && confirm !== channel.name}
              >
                {tr("确认操作")}
              </button>
              <button type="button" onClick={() => setAction("")}>
                {tr("取消")}
              </button>
            </form>
          )}
        </>
      )}
      {!!channel.dissolved && (
        <p className="quiet-note">{tr("项目群已解散，历史记录只读。")}</p>
      )}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}
type Memory = {
  id: string;
  title: string;
  content: string;
  version: number;
  deleted: number;
  channel_id?: string | null;
  user_id?: string;
  source_actor?: string;
  updated?: number;
};
export function MemoryPanel({
  userId,
  channels,
}: {
  userId: string;
  channels: Channel[];
}) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [scope, setScope] = useState("");
  const [conflict, setConflict] = useState(false);
  const key = "tb:memories:" + userId,
    pendingKey = key + ":pending";
  const [items, setItems] = useState<Memory[]>(() => storage.get(key, [])),
    [title, setTitle] = useState(""),
    [content, setContent] = useState(""),
    [editing, setEditing] = useState<Memory | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const cache = (next: Memory[]) => {
    storage.put(key, next);
    setItems(next);
  };
  async function sync() {
    setBusy(true);
    setConflict(false);
    setMessage("");
    try {
      const read = async () => {
        const value = await api<{ userId: string; items: Memory[] }>(
          "/memories",
        );
        if (value.userId !== userId)
          throw new Error(tr("账号已切换，请刷新页面"));
        return value.items;
      };
      let remote = await read();
      const pending = storage.get<Memory[]>(pendingKey, []);
      for (const item of pending) {
        const current = remote.find((r) => r.id === item.id);
        if (
          current &&
          current.title === item.title &&
          current.content === item.content &&
          current.deleted === item.deleted &&
          current.version >= item.version
        )
          continue;
        if ((current?.version || 0) !== item.version) {
          setConflict(true);
          throw new Error(
            tr("其他设备已修改这条记忆。你的修改已保留，请核对后再保存。"),
          );
        }
        await api("/memories", "PUT", {
          ...item,
          channelId: item.channel_id || null,
          deleted: !!item.deleted,
        });
      }
      storage.remove(pendingKey);
      remote = await read();
      cache(remote);
      setMessage(tr("记忆已同步"));
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void sync();
  }, [userId]);
  async function save(deleted = false) {
    const item: Memory = {
      id: editing?.id || crypto.randomUUID(),
      title,
      content,
      version: editing?.version || 0,
      channel_id: scope || null,
      deleted: deleted ? 1 : 0,
    };
    try {
      const pending = storage
        .get<Memory[]>(pendingKey, [])
        .filter((r) => r.id !== item.id);
      pending.push(item);
      storage.put(pendingKey, pending);
      cache([...items.filter((r) => r.id !== item.id), item]);
      setEditing(null);
      setEditorOpen(false);
      setTitle("");
      setContent("");
      setScope("");
      await sync();
    } catch (e) {
      setMessage((e as Error).message);
    }
  }
  return (
    <div className="memory-panel">
      {editorOpen ? (
        <div className="child-page-header">
          <button
            type="button"
            className="icon-button"
            aria-label={tr("返回记忆列表")}
            onClick={() => setEditorOpen(false)}
          >
            <CaretLeft size={21} />
          </button>
          <h3>{tr(editing ? "编辑记忆" : "新建记忆")}</h3>
        </div>
      ) : (
        <>
          <div className="memory-toolbar">
            <button type="button" disabled={busy} onClick={() => void sync()}>
              <ArrowsClockwise size={17} />
              {tr("同步记忆")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                setEditing(null);
                setTitle("");
                setContent("");
                setScope("");
                setEditorOpen(true);
              }}
            >
              <Plus size={17} />
              {tr("新建记忆")}
            </button>
          </div>
          <HelpButton title="记忆与同步说明">
            <p>
              {tr(
                "记忆会保存在此设备，并同步到你的账号。换电脑后登录同一账号即可查看。请勿保存密码或验证码。",
              )}
            </p>
          </HelpButton>
          {!items.some((i) => !i.deleted) && (
            <div className="settings-empty">
              <BookOpen size={36} />
              <h3>{tr("还没有记忆")}</h3>
              <p>{tr("把需要长期保留的约定和信息记在这里。")}</p>
            </div>
          )}
        </>
      )}
      {conflict && (
        <button
          onClick={async () => {
            try {
              const pending = storage.get<Memory[]>(pendingKey, []);
              storage.put(
                pendingKey,
                pending.map((item) => ({
                  ...item,
                  id: crypto.randomUUID(),
                  title: item.title.slice(0, 100) + " · " + tr("本机副本"),
                  version: 0,
                })),
              );
              await sync();
            } catch (e) {
              setMessage((e as Error).message);
            }
          }}
        >
          {tr("将本机修改另存为副本")}
        </button>
      )}
      {!editorOpen &&
        items
          .filter((i) => !i.deleted)
          .map((item) => (
            <button
              className="memory-item"
              key={item.id}
              onClick={() => {
                setEditorOpen(true);
                setEditing(item);
                setTitle(item.title);
                setContent(item.content);
                setScope(item.channel_id || "");
              }}
            >
              <strong>{item.title}</strong>
              <small>
                {item.channel_id
                  ? channels.find((c) => c.id === item.channel_id)?.name ||
                    tr("项目记忆")
                  : tr("个人记忆")}
                {item.source_actor ? " · " + tr("由智能体公开记录") : ""}
              </small>
              <small>{item.content.slice(0, 80)}</small>
            </button>
          ))}
      {editorOpen && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            {tr("记忆范围")}
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              disabled={!!editing?.user_id && editing.user_id !== userId}
            >
              <option value="">{tr("个人记忆（仅自己可见）")}</option>
              {channels
                .filter((c) => c.kind === "group" && !c.dissolved)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          {scope && (
            <p className="quiet-note">
              {tr("项目记忆对该群成员与智能体可见，请勿包含个人秘密。")}
            </p>
          )}
          <label>
            {tr("记忆标题")}
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              maxLength={120}
            />
          </label>
          <label>
            {tr("内容")}
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={16000}
              required
              rows={5}
            />
          </label>
          <button
            className="primary"
            disabled={
              busy || (!!editing?.user_id && editing.user_id !== userId)
            }
          >
            {tr("保存记忆")}
          </button>
          {editing && (!editing.user_id || editing.user_id === userId) && (
            <button
              type="button"
              onClick={() => void save(true)}
              disabled={busy}
            >
              {tr("删除此记忆")}
            </button>
          )}
        </form>
      )}
      {message && (
        <p role="status" className="quiet-note">
          {message}
        </p>
      )}
    </div>
  );
}
