import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { api } from "./api";
import { t as tr } from "./i18n";
import type { Member } from "./types";
import "./social.css";
export type Contact = Member & { account: string };
export type FriendRequest = {
  id: string;
  sender_id: string;
  recipient_id: string;
  person: Contact;
  state: string;
};
export type SocialState = {
  account: string;
  friends: Contact[];
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
};
type Lookup = {
  person: Contact;
  friend: boolean;
  pending: { id: string; sender_id: string; recipient_id: string } | null;
};
export type CommandWorkspace = {
  id: string;
  name: string;
  device_name: string;
  owner_id: string;
  canManage: boolean;
  members: {
    id: string;
    name: string;
    allowed: boolean;
    version: number;
    isOwner: boolean;
  }[];
};
export function FriendsPanel({
  userId,
  onDirect,
  updated,
}: {
  userId: string;
  onDirect: (id: string) => Promise<void>;
  updated: () => Promise<unknown>;
}) {
  const [data, setData] = useState<SocialState | null>(null),
    [query, setQuery] = useState(""),
    [found, setFound] = useState<Lookup | null>(null),
    [qr, setQr] = useState(""),
    [qrExpires, setQrExpires] = useState(0),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const live = useRef(true);
  async function load() {
    const result = await api<SocialState>("/social");
    if (live.current) setData(result);
  }
  useEffect(() => {
    live.current = true;
    void load().catch((e) => setError(e.message));
    const timer = setInterval(() => void load().catch(() => {}), 5000);
    return () => {
      live.current = false;
      clearInterval(timer);
    };
  }, [userId]);
  async function act(job: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await job();
      if (live.current) {
        await load();
        await updated();
      }
    } catch (e) {
      if (live.current) setError((e as Error).message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  function picture(person: Contact) {
    return (
      <span className="avatar human">
        {person.avatarUrl ? (
          <img className="portrait-image" src={person.avatarUrl} alt="" />
        ) : (
          person.name.slice(0, 1)
        )}
      </span>
    );
  }
  return (
    <div className="friends-panel">
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {data && (
        <section className="contact-self">
          <p className="subtle">
            {tr("我的账号")}: <strong>{data.account}</strong>
          </p>
          <div className="task-actions">
            <button
              disabled={busy}
              onClick={() => void navigator.clipboard.writeText(data.account)}
            >
              {tr("复制账号")}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const code = await api<{ content: string; expires: number }>(
                    "/friends/code",
                    "POST",
                    {},
                  );
                  const image = await QRCode.toDataURL(code.content, {
                    width: 256,
                    margin: 2,
                    errorCorrectionLevel: "M",
                  });
                  if (live.current) {
                    setQr(image);
                    setQrExpires(code.expires);
                  }
                })
              }
            >
              {tr("我的好友二维码")}
            </button>
          </div>
          {qr && (
            <>
              <img
                className="friend-code"
                src={qr}
                alt={tr("我的好友二维码")}
              />
              <p className="quiet-note">
                {tr("好友码有效期至")} {new Date(qrExpires).toLocaleString()}
              </p>
              <p className="quiet-note">
                {tr("扫码只用于发送好友申请，不会登录账号或获得电脑权限。")}
              </p>
            </>
          )}
        </section>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            const result = await api<Lookup>("/friends/lookup", "POST", {
              query,
            });
            if (live.current) setFound(result);
          });
        }}
      >
        <label>
          {tr("添加好友")}
          <input
            value={query}
            maxLength={300}
            required
            placeholder={tr("输入账号、邮箱或粘贴好友码")}
            onChange={(event) => {
              setQuery(event.target.value);
              setFound(null);
            }}
          />
        </label>
        <button className="primary full" disabled={busy}>
          {tr("查找账号")}
        </button>
      </form>
      {found && (
        <section className="contact-row">
          {picture(found.person)}
          <div>
            <strong>{found.person.name}</strong>
            <small>{found.person.account}</small>
          </div>
          {found.friend ? (
            <button
              disabled={busy}
              onClick={() => void act(() => onDirect(found.person.id))}
            >
              {tr("私信")}
            </button>
          ) : found.pending ? (
            <span className="quiet-note">
              {found.pending.recipient_id === userId
                ? tr("请在下方处理好友申请")
                : tr("好友申请已发送")}
            </span>
          ) : (
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api("/friends/requests", "POST", {
                    userId: found.person.id,
                  });
                  setFound({
                    ...found,
                    pending: {
                      id: "pending",
                      sender_id: userId,
                      recipient_id: found.person.id,
                    },
                  });
                })
              }
            >
              {tr("发送好友申请")}
            </button>
          )}
        </section>
      )}
      {!!data?.incoming.length && (
        <section>
          <h3>{tr("好友申请")}</h3>
          {data.incoming.map((request) => (
            <div className="contact-row" key={request.id}>
              {picture(request.person)}
              <div>
                <strong>{request.person.name}</strong>
                <small>{request.person.account}</small>
              </div>
              <div className="task-actions">
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await api(`/friends/requests/${request.id}`, "PATCH", {
                        action: "accept",
                      });
                      setFound(null);
                    })
                  }
                >
                  {tr("接受")}
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await api(`/friends/requests/${request.id}`, "PATCH", {
                        action: "reject",
                      });
                      setFound(null);
                    })
                  }
                >
                  {tr("拒绝")}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
      <h3>{tr("我的好友")}</h3>
      {data?.friends.map((friend) => (
        <div className="contact-row" key={friend.id}>
          {picture(friend)}
          <div>
            <strong>{friend.name}</strong>
            <small>{friend.account}</small>
          </div>
          <button
            disabled={busy}
            onClick={() => void act(() => onDirect(friend.id))}
          >
            {tr("私信")}
          </button>
          <button
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  tr("移除好友不会退出共同项目群或删除历史消息，是否继续？"),
                )
              )
                void act(async () => {
                  await api("/friends/" + friend.id, "DELETE");
                  setFound(null);
                });
            }}
          >
            {tr("移除")}
          </button>
        </div>
      ))}
      {!data?.friends.length && (
        <p className="quiet-note">
          {tr("添加好友后，可私信或从群设置邀请加入项目群。")}
        </p>
      )}
      {!!data?.outgoing.length && (
        <details>
          <summary>{tr("已发送的申请")}</summary>
          {data.outgoing.map((request) => (
            <div className="contact-row" key={request.id}>
              <strong>{request.person.name}</strong>
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api(`/friends/requests/${request.id}`, "PATCH", {
                      action: "cancel",
                    });
                    setFound(null);
                  })
                }
              >
                {tr("撤回申请")}
              </button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
export function CommandPermissions({ channelId }: { channelId: string }) {
  const [items, setItems] = useState<CommandWorkspace[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setItems([]);
    setError("");
    setBusy(false);
    const load = () =>
      api<CommandWorkspace[]>(`/channels/${channelId}/command-permissions`)
        .then((value) => {
          if (generation.current === current) setItems(value);
        })
        .catch((e) => {
          if (generation.current === current) setError(e.message);
        });
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      clearInterval(timer);
      generation.current++;
    };
  }, [channelId]);
  async function grant(
    workspace: CommandWorkspace,
    member: CommandWorkspace["members"][number],
    allowed: boolean,
  ) {
    if (busy) return;
    const current = generation.current;
    setBusy(true);
    setError("");
    try {
      const result = await api<CommandWorkspace[]>(
        `/workspaces/${workspace.id}/commanders`,
        "PUT",
        { memberId: member.id, allowed, version: member.version },
      );
      if (generation.current === current) setItems(result);
    } catch (e) {
      if (generation.current === current) setError((e as Error).message);
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }
  return (
    <section className="command-permissions">
      <h3>{tr("电脑操作权限")}</h3>
      <p className="quiet-note">
        {tr(
          "所有成员都可讨论和互相提醒。只有相关电脑的所有人能授予或撤销操作权限，群主不能代替设备所有人。",
        )}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {items.map((workspace) => (
        <details className="plan-card" key={workspace.id}>
          <summary>
            {workspace.device_name} · {workspace.name}
          </summary>
          {workspace.members.map((member) => (
            <label className="toggle-row" key={member.id}>
              <span>
                {member.name}
                <small>
                  {member.isOwner
                    ? tr("电脑所有人")
                    : member.allowed
                      ? tr("可安排电脑任务")
                      : tr("仅参与讨论")}
                </small>
              </span>
              <input
                type="checkbox"
                checked={member.allowed}
                disabled={busy || !workspace.canManage || member.isOwner}
                onChange={(event) =>
                  void grant(workspace, member, event.target.checked)
                }
              />
            </label>
          ))}
        </details>
      ))}
      {!items.length && (
        <p className="quiet-note">
          {tr("项目还没有连接工作区；添加好友和加入群聊不会自动授权电脑。")}
        </p>
      )}
    </section>
  );
}
