import { randomUUID, randomBytes, createHash } from "node:crypto";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const ordered = (a, b) => (a < b ? [a, b] : [b, a]);
export function createSocial({
  db,
  transaction,
  need,
  changed,
  clock = Date.now,
}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    all = (sql, ...args) => db.prepare(sql).all(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  const attempts = new Map();
  function throttle(user) {
    const prior = attempts.get(user) || { at: clock(), count: 0 };
    if (clock() - prior.at > 60000) {
      prior.at = clock();
      prior.count = 0;
    }
    need(++prior.count <= 20, "联系人操作过于频繁，请稍后重试", 429);
    attempts.set(user, prior);
  }
  const friends = (a, b) =>
    !!get(
      "SELECT 1 FROM friendships WHERE user_a=? AND user_b=?",
      ...ordered(a, b),
    );
  // A historical DM is not proof of an ongoing relationship. Only an
  // active shared project may substitute for a current friendship.
  const shared = (a, b) =>
    !!get(
      "SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id=a.channel_id JOIN channels c ON c.id=a.channel_id LEFT JOIN channel_settings s ON s.channel_id=c.id WHERE a.member_id=? AND b.member_id=? AND c.kind='group' AND COALESCE(s.dissolved,0)=0",
      a,
      b,
    );
  const canContact = (a, b) => a === b || friends(a, b) || shared(a, b);
  function directPeer(channelId, viewerId) {
    const peer = get(
      `SELECT m.member_id id, COALESCE(p.display_name,u.name,a.name) name,
              a.id agent_id,c.owner_id
         FROM channel_members m
         LEFT JOIN users u ON u.id=m.member_id
         LEFT JOIN user_profiles p ON p.user_id=u.id
         LEFT JOIN agents a ON a.id=m.member_id
         LEFT JOIN agent_catalog c ON c.agent_id=a.id
        WHERE m.channel_id=? AND m.member_id<>?`,
      channelId,
      viewerId,
    );
    return {
      name: peer?.name,
      canMessage:
        !!peer &&
        (peer.agent_id
          ? !peer.owner_id ||
            peer.owner_id === viewerId ||
            shared(viewerId, peer.id)
          : canContact(viewerId, peer.id)),
    };
  }
  function handleFor(id) {
    let row = get("SELECT handle FROM public_accounts WHERE user_id=?", id);
    if (!row) {
      run(
        "INSERT OR IGNORE INTO public_accounts VALUES(?,?)",
        id,
        "tb_" + randomBytes(6).toString("hex"),
      );
      row = get("SELECT handle FROM public_accounts WHERE user_id=?", id);
    }
    return row.handle;
  }
  function person(id) {
    const row = get(
      "SELECT u.id,COALESCE(p.display_name,u.name) name,CASE WHEN p.avatar_id IS NOT NULL THEN '/api/avatars/'||p.avatar_id END avatarUrl FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?",
      id,
    );
    return row
      ? { ...row, kind: "human", role: "", account: handleFor(id) }
      : null;
  }
  function snapshot(user) {
    const contacts = all(
      "SELECT CASE WHEN user_a=? THEN user_b ELSE user_a END id FROM friendships WHERE user_a=? OR user_b=? ORDER BY created DESC",
      user.id,
      user.id,
      user.id,
    ).map((row) => person(row.id));
    const requests = all(
      "SELECT * FROM friend_requests WHERE (sender_id=? OR recipient_id=?) AND state='pending' ORDER BY created DESC LIMIT 100",
      user.id,
      user.id,
    ).map((row) => ({
      ...row,
      person: person(
        row.sender_id === user.id ? row.recipient_id : row.sender_id,
      ),
    }));
    return {
      account: handleFor(user.id),
      friends: contacts,
      incoming: requests.filter((row) => row.recipient_id === user.id),
      outgoing: requests.filter((row) => row.sender_id === user.id),
    };
  }
  async function handle({ path, method, user, req, res, readJson, json }) {
    if (path === "/api/social" && method === "GET") {
      json(res, snapshot(user));
      return true;
    }
    if (path === "/api/friends/code" && method === "POST") {
      throttle(user.id);
      const token = randomBytes(24).toString("base64url"),
        expires = clock() + 86400000;
      run(
        "INSERT INTO friend_codes VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,expires=excluded.expires",
        user.id,
        hash(token),
        expires,
      );
      json(res, {
        content: "tb-friend:v1:" + token,
        expires,
        account: handleFor(user.id),
      });
      return true;
    }
    if (path === "/api/friends/lookup" && method === "POST") {
      throttle(user.id);
      const body = await readJson(req);
      need(
        typeof body.query === "string" && body.query.trim().length <= 300,
        "请输入账号或好友码",
      );
      const query = body.query.trim();
      let target;
      if (query.startsWith("tb-friend:v1:")) {
        need(/^tb-friend:v1:[A-Za-z0-9_-]{32}$/.test(query), "好友码无效");
        target = get(
          "SELECT user_id id FROM friend_codes WHERE token_hash=? AND expires>?",
          hash(query.slice(13)),
          clock(),
        );
      } else if (/^tb_[a-f0-9]{12}$/.test(query))
        target = get(
          "SELECT user_id id FROM public_accounts WHERE handle=?",
          query,
        );
      else
        target =
          get(
            "SELECT u.id FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE p.email=? AND p.email_verified=1",
            query.toLowerCase(),
          ) || get("SELECT id FROM users WHERE name=?", query);
      need(
        target && target.id !== user.id,
        "未找到可添加的账号，或好友码已失效",
        404,
      );
      run(
        "INSERT INTO contact_profile_views VALUES(?,?,?) ON CONFLICT(viewer_id,target_id) DO UPDATE SET expires=excluded.expires",
        user.id,
        target.id,
        clock() + 600000,
      );
      json(res, {
        person: person(target.id),
        friend: friends(user.id, target.id),
        pending:
          get(
            "SELECT id,sender_id,recipient_id FROM friend_requests WHERE state='pending' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))",
            user.id,
            target.id,
            target.id,
            user.id,
          ) || null,
      });
      return true;
    }
    if (path === "/api/friends/requests" && method === "POST") {
      throttle(user.id);
      const body = await readJson(req);
      need(
        typeof body.userId === "string" &&
          body.userId !== user.id &&
          get("SELECT 1 FROM users WHERE id=?", body.userId),
        "好友账号无效",
      );
      const result = transaction(() => {
        if (friends(user.id, body.userId)) return { friend: true };
        const old = get(
          "SELECT * FROM friend_requests WHERE state='pending' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))",
          user.id,
          body.userId,
          body.userId,
          user.id,
        );
        if (old)
          return {
            id: old.id,
            state: old.state,
            incoming: old.recipient_id === user.id,
          };
        const id = randomUUID();
        run(
          "INSERT INTO friend_requests VALUES(?,?,?,'pending',?,?)",
          id,
          user.id,
          body.userId,
          clock(),
          clock(),
        );
        return { id, state: "pending", incoming: false };
      });
      changed();
      json(res, result);
      return true;
    }
    const request = /^\/api\/friends\/requests\/([^/]+)$/.exec(path);
    if (request && method === "PATCH") {
      throttle(user.id);
      const body = await readJson(req);
      need(
        ["accept", "reject", "cancel"].includes(body.action),
        "好友申请操作无效",
      );
      transaction(() => {
        const row = get("SELECT * FROM friend_requests WHERE id=?", request[1]);
        need(
          row &&
            (body.action === "cancel"
              ? row.sender_id === user.id
              : row.recipient_id === user.id),
          "无权处理此好友申请",
          404,
        );
        if (
          row.state === "accepted" &&
          body.action === "accept" &&
          friends(row.sender_id, row.recipient_id)
        )
          return;
        need(row.state === "pending", "好友申请已处理", 409);
        if (body.action === "accept")
          run(
            "INSERT OR IGNORE INTO friendships VALUES(?,?,?)",
            ...ordered(row.sender_id, row.recipient_id),
            clock(),
          );
        run(
          "UPDATE friend_requests SET state=?,updated=? WHERE id=?",
          body.action === "accept"
            ? "accepted"
            : body.action === "reject"
              ? "rejected"
              : "cancelled",
          clock(),
          row.id,
        );
      });
      changed();
      json(res, { ok: true });
      return true;
    }
    const remove = /^\/api\/friends\/([^/]+)$/.exec(path);
    if (remove && method === "DELETE") {
      run(
        "DELETE FROM friendships WHERE user_a=? AND user_b=?",
        ...ordered(user.id, remove[1]),
      );
      changed();
      json(res, { ok: true });
      return true;
    }
    return false;
  }
  return {
    handle,
    snapshot,
    person,
    canContact,
    directPeer,
    friends,
    canViewProfile: (viewer, target) =>
      canContact(viewer, target) ||
      !!get(
        "SELECT 1 FROM friend_requests WHERE state='pending' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))",
        viewer,
        target,
        target,
        viewer,
      ) ||
      !!get(
        "SELECT 1 FROM contact_profile_views WHERE viewer_id=? AND target_id=? AND expires>?",
        viewer,
        target,
        clock(),
      ),
  };
}
