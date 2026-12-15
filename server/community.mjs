import { randomUUID, createHash } from "node:crypto";
import { providerCatalog, providerIds } from "../runner/provider-catalog.mjs";
const builtins = new Set(providerIds);
// Labels are presentation only. The same PC needs the same disambiguator
// on every folder, approval, conversation and phone under this account.
export function desktopLabels(db, owner) {
  const devices = db
    .prepare(
      "SELECT id,name FROM client_devices WHERE user_id=? AND kind='desktop'",
    )
    .all(owner);
  const groups = new Map(),
    labels = new Map();
  for (const { id, name } of devices) {
    const title = name.trim().normalize("NFKC") || "PC";
    const key = title.toUpperCase();
    if (!groups.has(key)) groups.set(key, []);
    const digest = createHash("sha256")
      .update(owner + ":" + id)
      .digest("hex");
    groups.get(key).push({ id, title, digest });
  }
  for (const group of groups.values()) {
    let size = 5;
    while (
      size < 40 &&
      new Set(group.map((d) => d.digest.slice(0, size))).size < group.length
    )
      size++;
    for (const { id, title, digest } of group) {
      const suffix =
        group.length > 1 ? " · " + digest.slice(0, size).toUpperCase() : "";
      labels.set(id, {
        deviceId: "desktop-" + digest.slice(0, 40),
        name: title.slice(0, 80 - suffix.length) + suffix,
      });
    }
  }
  return labels;
}
export function avatarPayload(body, need) {
  need(
    typeof body.base64 === "string" &&
      body.base64.length <= 1400000 &&
      /^[A-Za-z0-9+/]*={0,2}$/.test(body.base64),
    "头像文件无效或超过1MB",
  );
  const bytes = Buffer.from(body.base64, "base64");
  const png = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp =
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP";
  need(
    bytes.length > 16 && bytes.length <= 1048576 && (png || jpeg || webp),
    "头像仅支持PNG、JPEG或WebP，最大1MB",
  );
  if (png)
    need(
      bytes.length >= 24 &&
        bytes.readUInt32BE(16) > 0 &&
        bytes.readUInt32BE(16) <= 2048 &&
        bytes.readUInt32BE(20) > 0 &&
        bytes.readUInt32BE(20) <= 2048,
      "头像尺寸应在2048像素以内",
    );
  return {
    bytes,
    mime: png ? "image/png" : jpeg ? "image/jpeg" : "image/webp",
  };
}
export function createCommunity({
  db,
  transaction,
  need,
  changed,
  canContact = () => false,
  canViewProfile = () => false,
  onClientDevice,
  onMembersRemoved,
}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    all = (sql, ...args) => db.prepare(sql).all(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  const member = (channel, user) =>
    !!get(
      "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
      channel,
      user,
    );
  const owner = (channel, user) =>
    user.role === "owner" ||
    get("SELECT owner_id FROM channel_settings WHERE channel_id=?", channel)
      ?.owner_id === user.id;
  async function handle({ req, res, user, path, method, readJson, json }) {
    if (path === "/api/provider-catalog" && method === "GET") {
      json(res, providerCatalog);
      return true;
    }
    if (path === "/api/agents" && method === "POST") {
      const b = await readJson(req);
      need(
        typeof b.name === "string" &&
          b.name.trim().length > 0 &&
          b.name.length <= 60 &&
          typeof b.role === "string" &&
          b.role.length <= 200,
        "智能体名称或角色无效",
      );
      need(
        [
          "codex_appserver",
          "acp",
          "qoder_sdk",
          "claude_print",
          "cursor_print",
          "manual",
        ].includes(b.adapter) &&
          typeof b.commandName === "string" &&
          /^[\w.-]{1,80}$/.test(b.commandName),
        "请选择协议并填写CLI程序名，不包含路径、参数或脚本",
      );
      need(
        all("SELECT 1 FROM agent_catalog WHERE owner_id=?", user.id).length <
          100,
        "此账号的智能体数量已达到100个",
      );
      const id = randomUUID(),
        provider = builtins.has(b.provider) ? b.provider : "custom_" + id;
      transaction(() => {
        run(
          "INSERT INTO agents VALUES(?,?,?,?)",
          id,
          b.name.trim(),
          provider,
          b.role.trim(),
        );
        run(
          "INSERT INTO agent_catalog VALUES(?,?,?,?,?,1,?)",
          id,
          user.id,
          b.adapter,
          b.commandName,
          ["codex", "antigravity", "qoder"].includes(provider)
            ? "/assets/" + provider + ".png"
            : null,
          Date.now(),
        );
      });
      changed();
      json(res, { id }, 201);
      return true;
    }
    const agent = /^\/api\/agents\/([^/]+)$/.exec(path);
    if (agent && method === "PUT") {
      const a = get(
        "SELECT a.*,c.owner_id FROM agents a LEFT JOIN agent_catalog c ON c.agent_id=a.id WHERE a.id=?",
        agent[1],
      );
      need(
        a && (a.owner_id === user.id || (!a.owner_id && user.role === "owner")),
        "无权修改此智能体",
        403,
      );
      const b = await readJson(req);
      need(
        typeof b.name === "string" &&
          b.name.trim().length > 0 &&
          b.name.length <= 60 &&
          typeof b.role === "string" &&
          b.role.length <= 200,
        "智能体资料无效",
      );
      run(
        "UPDATE agents SET name=?,role=? WHERE id=?",
        b.name.trim(),
        b.role.trim(),
        a.id,
      );
      changed();
      json(res, { updated: true });
      return true;
    }
    const avatar = /^\/api\/(account|agents\/([^/]+))\/avatar$/.exec(path);
    if (avatar && ["PUT", "DELETE"].includes(method)) {
      const actor = avatar[2] || user.id;
      if (avatar[2]) {
        const catalog = get(
          "SELECT owner_id FROM agent_catalog WHERE agent_id=?",
          actor,
        );
        need(
          (catalog && catalog.owner_id === user.id) ||
            (!catalog &&
              user.role === "owner" &&
              get("SELECT 1 FROM agents WHERE id=?", actor)),
          "无权修改此头像",
          403,
        );
      }
      let id = null;
      if (method === "PUT") {
        const image = avatarPayload(await readJson(req), need);
        id = randomUUID();
        run(
          "INSERT INTO avatar_images VALUES(?,?,?,?,?)",
          id,
          actor,
          image.mime,
          image.bytes,
          Date.now(),
        );
      }
      if (!avatar[2])
        run(
          "INSERT INTO user_profiles(user_id,avatar_id,version) VALUES(?,?,1) ON CONFLICT(user_id) DO UPDATE SET avatar_id=excluded.avatar_id,version=user_profiles.version+1",
          actor,
          id,
        );
      else {
        const catalog = get(
          "SELECT 1 FROM agent_catalog WHERE agent_id=?",
          actor,
        );
        if (!catalog)
          run(
            "INSERT INTO agent_catalog VALUES(?,?,?,?,?,1,?)",
            actor,
            user.id,
            actor === "agent-codex"
              ? "codex_appserver"
              : actor === "agent-qoder"
                ? "qoder_sdk"
                : "acp",
            actor === "agent-codex"
              ? "codex"
              : actor === "agent-qoder"
                ? "qodercli"
                : "agy",
            null,
            Date.now(),
          );
        run(
          "UPDATE agent_catalog SET avatar_source=? WHERE agent_id=?",
          id ? "/api/avatars/" + id : null,
          actor,
        );
        run(
          "INSERT INTO agent_logo_origins VALUES(?,?) ON CONFLICT(agent_id) DO UPDATE SET origin=excluded.origin",
          actor,
          id ? "user_upload" : "automatic",
        );
      }
      changed();
      json(res, { avatarUrl: id ? "/api/avatars/" + id : null });
      return true;
    }
    const image = /^\/api\/avatars\/([^/]+)$/.exec(path);
    if (image && method === "GET") {
      const a = get("SELECT * FROM avatar_images WHERE id=?", image[1]);
      need(a, "头像不存在", 404);
      const visible =
        a.actor_id === user.id ||
        canViewProfile(user.id, a.actor_id) ||
        get(
          "SELECT 1 FROM agent_catalog WHERE agent_id=? AND owner_id=?",
          a.actor_id,
          user.id,
        ) ||
        get(
          "SELECT 1 FROM channel_members mine JOIN channel_members theirs ON mine.channel_id=theirs.channel_id WHERE mine.member_id=? AND theirs.member_id=?",
          user.id,
          a.actor_id,
        );
      need(visible, "无法访问此头像", 404);
      res.writeHead(200, {
        "Content-Type": a.mime,
        "Cache-Control": "private, max-age=3600",
        Vary: "Cookie",
        "Content-Security-Policy": "default-src 'none'",
      });
      res.end(a.bytes);
      return true;
    }
    const roster = /^\/api\/channels\/([^/]+)\/members$/.exec(path);
    if (roster && method === "POST") {
      const channel = roster[1],
        c = get("SELECT * FROM channels WHERE id=?", channel),
        b = await readJson(req);
      need(
        c &&
          member(channel, user.id) &&
          c.kind === "group" &&
          owner(channel, user),
        "仅群主可以管理群成员",
        403,
      );
      need(
        !get(
          "SELECT dissolved FROM channel_settings WHERE channel_id=?",
          channel,
        )?.dissolved &&
          Array.isArray(b.add) &&
          Array.isArray(b.remove) &&
          b.add.length <= 50 &&
          b.remove.length <= 50,
        "成员变更格式无效",
      );
      const creator = get(
        "SELECT owner_id FROM channel_settings WHERE channel_id=?",
        channel,
      )?.owner_id;
      need(
        !b.remove.includes(creator) && !b.remove.includes(user.id),
        "不能在此移除群主或自己",
      );
      for (const id of b.add) {
        const actor = get(
          "SELECT * FROM actors WHERE id=? AND kind IN ('human','agent')",
          id,
        );
        need(actor, "成员不存在");
        const catalog = get(
          "SELECT owner_id FROM agent_catalog WHERE agent_id=?",
          id,
        );
        if (actor.kind === "human" || (catalog && catalog.owner_id !== user.id))
          need(canContact(user.id, id), "无法添加此成员", 403);
      }
      const members = new Set(
        all(
          "SELECT member_id FROM channel_members WHERE channel_id=?",
          channel,
        ).map((m) => m.member_id),
      );
      b.remove.forEach((id) => members.delete(id));
      b.add.forEach((id) => members.add(id));
      need(members.size <= 50, "群成员最多50名");
      transaction(() => {
        for (const id of b.remove) {
          run(
            "DELETE FROM channel_members WHERE channel_id=? AND member_id=?",
            channel,
            id,
          );
          run(
            "UPDATE task_runs SET state='cancel_requested' WHERE agent_id=? AND state='running' AND task_id IN (SELECT id FROM tasks WHERE channel_id=?)",
            id,
            channel,
          );
          run(
            "UPDATE task_runs SET state='cancelled_unstarted' WHERE agent_id=? AND state='assigned' AND task_id IN (SELECT id FROM tasks WHERE channel_id=?)",
            id,
            channel,
          );
          run(
            "UPDATE tasks SET state=CASE WHEN state='running' THEN 'pausing' ELSE 'blocked' END,version=version+1 WHERE agent_id=? AND channel_id=? AND state IN ('queued','assigned','running')",
            id,
            channel,
          );
        }
        for (const id of b.add)
          run("INSERT OR IGNORE INTO channel_members VALUES(?,?)", channel, id);
      });
      if (b.remove.length) onMembersRemoved?.(channel, b.remove);
      changed();
      json(res, { updated: true });
      return true;
    }
    const action =
      /^\/api\/channels\/([^/]+)\/(clear|hide|restore|dissolve|role)$/.exec(
        path,
      );
    if (action && method === "POST") {
      const [, channel, operation] = action;
      need(member(channel, user.id), "无法访问此会话", 404);
      const c = get("SELECT * FROM channels WHERE id=?", channel),
        b = await readJson(req);
      if (operation === "role") {
        need(owner(channel, user), "仅群主可以设置项目角色", 403);
        need(
          typeof b.role === "string" &&
            b.role.length <= 200 &&
            member(channel, b.agentId) &&
            get("SELECT 1 FROM agents WHERE id=?", b.agentId),
          "角色或成员无效",
        );
        run(
          "INSERT INTO channel_roles VALUES(?,?,?,1) ON CONFLICT(channel_id,agent_id) DO UPDATE SET role=excluded.role,version=channel_roles.version+1",
          channel,
          b.agentId,
          b.role.trim(),
        );
      } else if (operation === "dissolve") {
        need(
          c.kind === "group" && owner(channel, user),
          "仅群主可以解散项目群",
          403,
        );
        need(b.confirm === c.name, "请填写群名确认解散");
        transaction(() => {
          run(
            "UPDATE channel_settings SET dissolved=1 WHERE channel_id=?",
            channel,
          );
          run(
            "UPDATE task_runs SET state='cancel_requested' WHERE task_id IN (SELECT id FROM tasks WHERE channel_id=?) AND state='running'",
            channel,
          );
          run(
            "UPDATE task_runs SET state='cancelled_unstarted' WHERE task_id IN (SELECT id FROM tasks WHERE channel_id=?) AND state='assigned'",
            channel,
          );
          run(
            "UPDATE tasks SET state=CASE WHEN state='running' THEN 'pausing' ELSE 'blocked' END,version=version+1 WHERE channel_id=? AND state IN ('queued','assigned','running')",
            channel,
          );
          run(
            "INSERT INTO events(kind,entity_id,created) VALUES('channel.dissolved',?,?)",
            channel,
            new Date().toISOString(),
          );
        });
      } else {
        const cursor =
          operation === "restore"
            ? get(
                "SELECT cleared_through FROM channel_views WHERE user_id=? AND channel_id=?",
                user.id,
                channel,
              )?.cleared_through || 0
            : get(
                "SELECT COALESCE(MAX(seq),0) n FROM messages WHERE channel_id=?",
                channel,
              ).n;
        run(
          "INSERT INTO channel_views VALUES(?,?,?,?) ON CONFLICT(user_id,channel_id) DO UPDATE SET cleared_through=excluded.cleared_through,hidden=excluded.hidden",
          user.id,
          channel,
          cursor,
          operation === "hide" ? 1 : 0,
        );
      }
      changed();
      json(res, { updated: true });
      return true;
    }
    if (path === "/api/client-devices" && method === "POST") {
      const b = await readJson(req);
      need(
        typeof b.id === "string" &&
          /^[a-f0-9-]{36}$/.test(b.id) &&
          typeof b.name === "string" &&
          b.name.length <= 80 &&
          typeof b.platform === "string" &&
          b.platform.length <= 80 &&
          ["desktop", "mobile", "browser"].includes(b.kind),
        "设备信息无效",
      );
      const previous = get(
        "SELECT kind,name FROM client_devices WHERE id=? AND user_id=?",
        b.id,
        user.id,
      );
      transaction(() => {
        run(
          "INSERT INTO client_devices VALUES(?,?,?,?,?,?,?) ON CONFLICT(id,user_id) DO UPDATE SET name=excluded.name,platform=excluded.platform,kind=excluded.kind,client_version=excluded.client_version,last_seen=excluded.last_seen",
          b.id,
          user.id,
          b.name,
          b.platform,
          b.kind,
          // Display metadata only. A browser bundle and an installed desktop
          // can have different versions, even on the same computer.
          typeof b.clientVersion === "string" &&
            /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(b.clientVersion)
            ? b.clientVersion
            : "",
          Date.now(),
        );
        if (
          (b.kind === "desktop" || previous?.kind === "desktop") &&
          (previous?.kind !== b.kind || previous?.name !== b.name)
        ) {
          const rename = db.prepare(
            "UPDATE devices SET name=? WHERE id=? AND user_id=? AND name<>?",
          );
          for (const { deviceId, name } of desktopLabels(db, user.id).values())
            rename.run(name, deviceId, user.id, name);
        }
      });
      onClientDevice?.(req, user.id, b.id, b.kind);
      json(res, { registered: true });
      return true;
    }
    if (path === "/api/client-devices" && method === "GET") {
      const labels = desktopLabels(db, user.id);
      json(
        res,
        all(
          "SELECT * FROM client_devices WHERE user_id=? ORDER BY last_seen DESC",
          user.id,
        ).map((row) => ({
          ...row,
          name: labels.get(row.id)?.name ?? row.name,
        })),
      );
      return true;
    }
    if (path === "/api/memories" && method === "GET") {
      json(res, {
        userId: user.id,
        items: all(
          "SELECT m.*,p.actor_id source_actor FROM memories m LEFT JOIN memory_provenance p ON p.memory_id=m.id WHERE m.user_id=? OR m.channel_id IN (SELECT channel_id FROM channel_members WHERE member_id=?) ORDER BY m.updated DESC LIMIT 500",
          user.id,
          user.id,
        ),
      });
      return true;
    }
    if (path === "/api/memories" && method === "PUT") {
      const b = await readJson(req);
      need(
        typeof b.id === "string" &&
          /^[a-f0-9-]{36}$/.test(b.id) &&
          typeof b.title === "string" &&
          b.title.trim().length > 0 &&
          b.title.length <= 120 &&
          typeof b.content === "string" &&
          b.content.length <= 16000 &&
          typeof b.deleted === "boolean" &&
          Number.isInteger(b.version),
        "记忆格式无效",
      );
      need(
        !b.channelId || member(b.channelId, user.id),
        "无法访问此项目记忆",
        403,
      );
      const value = transaction(() => {
        const old = get("SELECT * FROM memories WHERE id=?", b.id);
        need(!old || old.user_id === user.id, "无法修改此记忆", 403);
        need(
          (old?.version || 0) === b.version,
          "记忆已在其他设备更新，请刷新",
          409,
        );
        run(
          "INSERT INTO memories VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,content=excluded.content,channel_id=excluded.channel_id,version=excluded.version,deleted=excluded.deleted,updated=excluded.updated",
          b.id,
          user.id,
          b.channelId || null,
          b.title.trim(),
          b.content,
          b.version + 1,
          b.deleted ? 1 : 0,
          Date.now(),
        );
        return { version: b.version + 1 };
      });
      changed();
      json(res, value);
      return true;
    }
    return false;
  }
  return { handle };
}
