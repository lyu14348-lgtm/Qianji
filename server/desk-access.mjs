import { createHash, randomInt, randomUUID } from "node:crypto";
import { desktopLabels } from "./community.mjs";

const ONLINE_MS = 15_000;
const MINUTE = 60_000;
const key = (v) => typeof v === "string" && v.length > 0 && v.length < 140;

// Only the authenticated session that registered this installation can claim a
// request. Heartbeats, invitations and viewer credentials never go on disk.
export function createDeskAccess({
  db,
  need,
  sessionHash,
  clock,
  streams,
  valid,
  token,
  open,
}) {
  const computers = new Map(),
    grants = new Map(),
    failures = new Map();
  const membership = db.prepare(`
    SELECT c.kind,COALESCE(NULLIF(p.display_name,''),u.name) AS name
    FROM channel_members m JOIN channels c ON c.id=m.channel_id
    JOIN users u ON u.id=m.member_id LEFT JOIN user_profiles p ON p.user_id=u.id
    LEFT JOIN channel_settings cs ON cs.channel_id=c.id
    WHERE m.channel_id=? AND m.member_id=? AND COALESCE(cs.dissolved,0)=0`);
  const people = db.prepare(`
    SELECT u.id,COALESCE(NULLIF(p.display_name,''),u.name) AS name
    FROM channel_members m JOIN users u ON u.id=m.member_id
    LEFT JOIN user_profiles p ON p.user_id=u.id
    WHERE m.channel_id=? AND m.member_id<>? ORDER BY name,u.id`);
  const device = db.prepare(`
    SELECT 1 FROM client_devices c LEFT JOIN devices d ON d.id=? AND d.user_id=c.user_id
    WHERE c.id=? AND c.user_id=? AND c.kind='desktop' AND COALESCE(d.revoked,0)=0`);

  function revoke(g) {
    grants.delete(g.id);
    if (streams.get(g.installationId)?.grantId === g.id)
      streams.delete(g.installationId);
  }
  function removeMembers(channelId, ids) {
    for (const g of grants.values())
      if (
        g.channelId === channelId &&
        (ids.includes(g.owner) || ids.includes(g.memberId))
      )
        revoke(g);
    for (const s of streams.values())
      if (s.channelId === channelId && ids.includes(s.owner))
        streams.delete(s.installationId);
  }
  function disconnect(id) {
    computers.delete(id);
    for (const g of grants.values()) if (g.installationId === id) revoke(g);
    streams.delete(id);
  }
  function register(req, owner, id, kind) {
    const sender = sessionHash(req),
      now = clock();
    if (!valid.get(sender, owner, now)) return;
    const pc = computers.get(id);
    if (
      pc &&
      (pc.sender !== sender || pc.owner !== owner || kind !== "desktop")
    )
      disconnect(id);
    if (kind !== "desktop") return;
    if (!computers.has(id))
      computers.set(id, {
        owner,
        sender,
        seen: null,
        deviceId:
          "desktop-" +
          createHash("sha256")
            .update(owner + ":" + id)
            .digest("hex")
            .slice(0, 40),
      });
    computers.get(id).registered = now;
  }
  function registered(id, now) {
    const pc = computers.get(id);
    if (!pc) return;
    if (
      !valid.get(pc.sender, pc.owner, now) ||
      !device.get(pc.deviceId, id, pc.owner) ||
      now - Math.max(pc.registered, pc.seen ?? 0) > 120_000
    ) {
      disconnect(id);
      return;
    }
    // A late heartbeat cannot revive a previous stream or its invitations.
    if (pc.seen !== null && now - pc.seen >= ONLINE_MS) {
      disconnect(id);
      pc.seen = null;
      computers.set(id, pc);
    }
    return pc;
  }
  function online(id, owner, now) {
    const pc = registered(id, now);
    if (pc?.owner === owner && pc.seen !== null) return pc;
  }
  function allowed(g, now) {
    if (!g) return false;
    if (
      g.expires <= now ||
      online(g.installationId, g.owner, now)?.sender !== g.sender ||
      !valid.get(g.issuer, g.owner, now) ||
      (g.recipient && !valid.get(g.recipient, g.memberId, now)) ||
      membership.get(g.channelId, g.owner)?.kind !== "group" ||
      membership.get(g.channelId, g.memberId)?.kind !== "group"
    ) {
      revoke(g);
      return false;
    }
    return true;
  }
  function alive(s, now) {
    if (s.grantId) return allowed(grants.get(s.grantId), now);
    return (
      online(s.installationId, s.owner, now)?.sender === s.sender &&
      !!membership.get(s.channelId, s.owner)
    );
  }
  function cleanup(now) {
    for (const id of computers.keys()) registered(id, now);
    for (const g of grants.values()) allowed(g, now);
    for (const [uid, f] of failures) if (f.until <= now) failures.delete(uid);
  }
  function close() {
    computers.clear();
    grants.clear();
    failures.clear();
  }
  function heartbeat(s, now) {
    const pc = computers.get(s.installationId);
    // Older builds never poll. Publishing via their legacy share must not
    // advertise support for mobile-initiated viewing.
    if (pc?.sender === s.sender && pc.seen !== null) pc.seen = now;
  }

  function request(action, b, uid, session, expires, now) {
    const { channelId, installationId: id, grantId, memberId, minutes } = b;
    if (action === "poll") {
      const pc = registered(id, now);
      need(
        pc?.owner === uid && pc.sender === session,
        "请用这台电脑重新登录并登记",
        403,
      );
      pc.seen = now;
      const s = streams.get(id);
      if (!s || s.host || s.sender !== session || s.owner !== uid)
        return { pending: false };
      s.host = token();
      s.seenHost = now;
      return {
        pending: true,
        host: s.host,
        remainingMs: s.expires - now,
        allowTap: s.canTap,
        guest: !!s.grantId,
        viewerName: membership.get(s.channelId, s.viewerId).name,
      };
    }
    const member = key(channelId) && membership.get(channelId, uid);
    need(member, "无法访问此会话", 403);
    const group = member.kind === "group";
    if (action === "options") {
      const labels = desktopLabels(db, uid);
      const mine = [],
        received = [];
      if (group)
        for (const g of grants.values()) {
          if (
            g.channelId !== channelId ||
            (uid !== g.owner && uid !== g.memberId) ||
            !allowed(g, now)
          )
            continue;
          const remainingMs = g.expires - now;
          if (g.owner === uid)
            mine.push({
              id: g.id,
              installationId: g.installationId,
              memberId: g.memberId,
              expires: g.expires,
              remainingMs,
              active: !!g.recipient,
            });
          else if (g.recipient === session)
            received.push({
              id: g.id,
              remainingMs,
              name: desktopLabels(db, g.owner).get(g.installationId).name,
            });
        }
      return {
        group,
        computers: Array.from(labels, ([installationId, { name }]) => ({
          installationId,
          name,
          online: !!online(installationId, uid, now),
        })),
        members: group ? people.all(channelId, uid) : [],
        grants: mine,
        received,
      };
    }
    if (action === "connect" && grantId === undefined) {
      const pc = online(id, uid, now);
      need(pc, "请确认自己的电脑已在线", 409);
      need(pc.sender !== session, "请从本人另一台设备连接", 403);
      return open(
        {
          owner: uid,
          viewerId: uid,
          channelId,
          installationId: id,
          sender: pc.sender,
          recipient: session,
          expires: Math.min(expires, valid.get(pc.sender, uid, now).expires),
        },
        now,
      );
    }
    need(group, "仅支持在群聊中分享给其他成员", 403);
    if (action === "invite") {
      need(
        Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440,
        "请选择 1 至 1440 分钟的分享时间",
        400,
      );
      need(
        key(memberId) &&
          memberId !== uid &&
          membership.get(channelId, memberId)?.kind === "group",
        "请选择同群的其他成员",
        403,
      );
      const pc = online(id, uid, now);
      need(pc, "请确认自己的电脑已在线", 409);
      const used = new Set();
      for (const g of grants.values()) {
        if (
          g.memberId !== memberId ||
          g.channelId !== channelId ||
          !allowed(g, now)
        )
          continue;
        need(g.installationId !== id, "已分享给该成员，请先撤回原授权", 409);
        used.add(g.code);
      }
      need(
        grants.size < 512 && used.size < 48,
        "分享数量已达上限，请稍后重试",
        429,
      );
      let code;
      do {
        code = String(randomInt(10000)).padStart(4, "0");
      } while (used.has(code));
      const end = Math.min(
        now + minutes * MINUTE,
        expires,
        valid.get(pc.sender, uid, now).expires,
      );
      const g = {
        id: randomUUID(),
        channelId,
        installationId: id,
        owner: uid,
        memberId,
        sender: pc.sender,
        issuer: session,
        expires: end,
        code,
        tries: 0,
      };
      grants.set(g.id, g);
      return { id: g.id, code, expires: end, remainingMs: end - now };
    }
    if (action === "revoke") {
      const g = grants.get(grantId);
      need(
        g && g.channelId === channelId && g.owner === uid,
        "无法撤回该分享",
        403,
      );
      revoke(g);
      return { ok: true };
    }
    let g;
    if (action === "redeem") {
      const limit = failures.get(uid);
      need(
        !limit || limit.until <= now || limit.count < 5,
        "尝试次数过多，请稍后重试",
        429,
      );
      const candidates = Array.from(grants.values()).filter(
        (v) =>
          v.channelId === channelId &&
          v.memberId === uid &&
          !v.recipient &&
          allowed(v, now),
      );
      if (typeof b.code === "string" && /^[0-9]{4}$/.test(b.code))
        g = candidates.find((v) => v.code === b.code);
      if (!g) {
        if (!limit || limit.until <= now)
          failures.set(uid, { count: 1, until: now + MINUTE });
        else limit.count++;
        for (const pending of candidates)
          if (++pending.tries >= 5) revoke(pending);
        need(false, "分享码无效或已过期", 403);
      }
    } else {
      g = grants.get(grantId);
      need(
        id === undefined &&
          g &&
          g.channelId === channelId &&
          g.memberId === uid &&
          g.recipient === session &&
          allowed(g, now),
        "分享已失效，请重新获取分享码",
        403,
      );
    }
    // Only spend a code after acquiring the exclusive viewer slot.
    const result = open(
      {
        owner: g.owner,
        viewerId: uid,
        channelId,
        installationId: g.installationId,
        sender: g.sender,
        recipient: session,
        expires: Math.min(expires, g.expires),
        grantId: g.id,
      },
      now,
    );
    g.recipient = session;
    g.expires = Math.min(g.expires, expires);
    return result;
  }

  return { register, removeMembers, cleanup, close, alive, heartbeat, request };
}
