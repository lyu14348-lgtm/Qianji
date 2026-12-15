import { randomUUID, createHash } from "node:crypto";
import { discussionDeliveryStatus } from "./discussions.mjs";
const hash = (value) => createHash("sha256").update(value).digest("hex");
export function typedMentions(body, names, need) {
  const labels = names
    .flatMap((m) => [
      { id: m.id, label: m.name },
      ...(m.provider === "antigravity" ? [{ id: m.id, label: "反重力" }] : []),
    ])
    .sort((a, b) => b.label.length - a.label.length);
  const result = [];
  for (const match of body.matchAll(/(?<![a-zA-Z0-9._+\-])[@＠]/gu)) {
    const start = match.index + match[0].length - 1;
    if (start < (result.at(-1)?.end || 0)) continue;
    const tail = body.slice(start + 1);
    if (/^(?:所有人|all|everyone)(?![a-z0-9_])/iu.test(tail)) continue;
    const options = labels.filter(
      ({ label }) =>
        tail.slice(0, label.length).toLowerCase() === label.toLowerCase() &&
        !/^[a-zA-Z0-9_-]/u.test(tail.slice(label.length)),
    );
    need(options.length, "未找到 @ 的成员，请从本会话成员列表选择", 409);
    const selected = options[0];
    need(
      !options.some(
        (x) => x.label.length === selected.label.length && x.id !== selected.id,
      ),
      "有多位同名成员，请从列表选择要 @ 的对象",
      409,
    );
    result.push({
      kind: "member",
      memberId: selected.id,
      start,
      end: start + 1 + selected.label.length,
    });
    need(result.length <= 50, "提及过多");
  }
  return result;
}

/** All caller identities come from authenticated sessions or verified run bindings. */
export function createMessageService({
  db,
  transaction,
  need,
  clock = Date.now,
}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    all = (sql, ...args) => db.prepare(sql).all(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  const member = (channel, id) =>
    !!get(
      "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
      channel,
      id,
    );
  function shape(row) {
    return {
      ...row,
      senderKind:
        get("SELECT kind FROM actors WHERE id=?", row.sender_id)?.kind ||
        "unknown",
      mentions: JSON.parse(row.mentions),
      attachments: JSON.parse(row.attachments).map((id) =>
        get("SELECT id,name,size,sha256 FROM files WHERE id=?", id),
      ),
      deliveries: all(
        "SELECT member_id memberId,status FROM deliveries WHERE message_id=?",
        row.id,
      ).map((delivery) => ({
        ...delivery,
        status: discussionDeliveryStatus(
          db,
          row.id,
          delivery.memberId,
          delivery.status,
          clock,
        ),
      })),
      reads: all(
        "SELECT member_id memberId,read_at readAt FROM message_reads WHERE message_id=?",
        row.id,
      ),
    };
  }
  // Pasted text and older clients can omit structured mention ranges. Resolve
  // exact names within this conversation only. Never guess between namesakes
  // or turn an unstructured @all into notifications for the whole project.
  function inferMentions(channelId, body) {
    if (!/[@＠]/u.test(body)) return [];
    const names = all(
      `SELECT m.member_id id,COALESCE(p.display_name,u.name,a.name) name,a.provider
        FROM channel_members m LEFT JOIN users u ON u.id=m.member_id
        LEFT JOIN user_profiles p ON p.user_id=m.member_id
        LEFT JOIN agents a ON a.id=m.member_id WHERE m.channel_id=?`,
      channelId,
    ).filter((row) => row.name);
    return typedMentions(body, names, need);
  }
  function send({
    channelId,
    senderId,
    body,
    mentions = [],
    attachments = [],
    requestId,
    computerTarget,
    discussionOnly = false,
    system = false,
    insideTransaction = false,
  }) {
    const channel = get("SELECT * FROM channels WHERE id=?", channelId);
    need(
      channel &&
        ((system && senderId === "system") || member(channelId, senderId)),
      "无法访问此会话",
      404,
    );
    need(
      typeof requestId === "string" &&
        requestId.length >= 8 &&
        requestId.length <= 100,
      "缺少请求编号",
    );
    need(
      system ||
        !get(
          "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
          channelId,
        ),
      "项目群已解散，无法继续发消息",
      409,
    );
    need(typeof body === "string" && body.length <= 16000, "消息最多16000字");
    need(
      Array.isArray(mentions) &&
        mentions.length <= 50 &&
        Array.isArray(attachments) &&
        attachments.length <= 10,
      "消息内容无效",
    );
    need(body.trim() || attachments.length, "请输入内容或选择文件");
    need(
      typeof discussionOnly === "boolean" &&
        !(discussionOnly && computerTarget),
      "仅讨论时不能指定执行目标",
    );
    if (computerTarget !== undefined)
      need(
        computerTarget &&
          typeof computerTarget.agentId === "string" &&
          typeof computerTarget.workspaceId === "string" &&
          Number.isSafeInteger(computerTarget.grantVersion) &&
          computerTarget.grantVersion > 0,
        "执行目标无效，请重新选择",
      );
    const fingerprint = hash(
      JSON.stringify([
        body,
        mentions,
        attachments,
        ...(computerTarget
          ? [
              [
                computerTarget.agentId,
                computerTarget.workspaceId,
                computerTarget.grantVersion,
              ],
            ]
          : []),
        ...(discussionOnly ? ["discussionOnly"] : []),
      ]),
    );
    const old = get(
      "SELECT * FROM messages WHERE sender_id=? AND channel_id=? AND request_id=?",
      senderId,
      channelId,
      requestId,
    );
    if (old) {
      need(
        old.fingerprint === fingerprint,
        "同一请求编号不能发送不同内容",
        409,
      );
      return { ...shape(old), deduplicated: true };
    }
    const targets = new Set(),
      ranges = [];
    const infer =
      channel.kind === "group" &&
      !mentions.length &&
      get("SELECT 1 FROM users WHERE id=?", senderId);
    if (infer) mentions = inferMentions(channelId, body);
    for (const mention of mentions) {
      need(
        mention &&
          ["member", "all"].includes(mention.kind) &&
          Number.isInteger(mention.start) &&
          Number.isInteger(mention.end) &&
          mention.start >= 0 &&
          mention.end > mention.start &&
          mention.end <= body.length,
        "提及格式无效",
      );
      need(
        !ranges.some(([a, b]) => mention.start < b && mention.end > a),
        "提及不可重叠",
      );
      ranges.push([mention.start, mention.end]);
      if (mention.kind === "all") {
        need(channel.kind === "group", "私信不能@所有人");
        need(
          ["@所有人", "@Everyone", "@all", "@everyone"].includes(
            body.slice(mention.start, mention.end),
          ),
          "提及文字不匹配",
        );
        for (const m of all(
          "SELECT member_id FROM channel_members WHERE channel_id=?",
          channelId,
        ))
          targets.add(m.member_id);
      } else {
        need(
          typeof mention.memberId === "string" &&
            member(channelId, mention.memberId),
          "提及成员已离开或无权访问",
        );
        const m =
          get(
            "SELECT COALESCE(p.display_name,u.name) name FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?",
            mention.memberId,
          ) || get("SELECT name FROM agents WHERE id=?", mention.memberId);
        need(
          m &&
            (infer || body.slice(mention.start, mention.end) === "@" + m.name),
          "成员名称已改变，请重新选择",
        );
        targets.add(mention.memberId);
      }
    }
    need(new Set(attachments).size === attachments.length, "附件不可重复");
    for (const id of attachments)
      need(
        typeof id === "string" &&
          get("SELECT 1 FROM files WHERE id=? AND channel_id=?", id, channelId),
        "附件不可访问",
      );
    targets.delete(senderId);
    if (channel.kind === "direct")
      for (const m of all(
        "SELECT member_id FROM channel_members WHERE channel_id=? AND member_id<>?",
        channelId,
        senderId,
      ))
        targets.add(m.member_id);
    const id = randomUUID(),
      created = new Date(clock()).toISOString();
    const commit = () => {
      run(
        "INSERT INTO messages(id,channel_id,sender_id,body,mentions,attachments,request_id,fingerprint,created) VALUES(?,?,?,?,?,?,?,?,?)",
        id,
        channelId,
        senderId,
        body,
        JSON.stringify(mentions),
        JSON.stringify(attachments),
        requestId,
        fingerprint,
        created,
      );
      for (const target of targets) {
        const agent = get("SELECT 1 FROM agents WHERE id=?", target);
        run(
          "INSERT INTO deliveries VALUES(?,?,?)",
          id,
          target,
          agent ? "not_connected" : "platform_received",
        );
        if (!agent)
          run(
            "INSERT INTO notifications VALUES(?,?,?,?,?)",
            randomUUID(),
            target,
            id,
            0,
            created,
          );
      }
      run(
        "INSERT OR IGNORE INTO message_reads(message_id,member_id) SELECT ?,member_id FROM channel_members WHERE channel_id=? AND member_id<>? AND member_id<>'system'",
        id,
        channelId,
        senderId,
      );
      const queuedAt = clock();
      run(
        `INSERT OR IGNORE INTO harmony_push_queue (token_hash,message_id,created,due)
         SELECT p.token_hash,?,?,? FROM harmony_push_devices p
         JOIN message_reads r ON r.member_id=p.user_id AND r.message_id=? AND r.read_at IS NULL
         JOIN sessions s ON s.token=p.session_hash AND s.user_id=p.user_id AND s.expires>?
         WHERE p.user_id<>?`,
        id,
        queuedAt,
        queuedAt + 1500,
        id,
        queuedAt,
        senderId,
      );
      run(
        "INSERT INTO events(kind,entity_id,created) VALUES(?,?,?)",
        "message.accepted",
        id,
        created,
      );
    };
    if (insideTransaction) commit();
    else transaction(commit);
    return shape(get("SELECT * FROM messages WHERE id=?", id));
  }
  const notice = (channelId, body, requestId) =>
    send({
      channelId,
      senderId: "system",
      system: true,
      body,
      requestId,
      insideTransaction: true,
    });
  function targeted(channelId, body, targets) {
    need(
      typeof body === "string" &&
        Array.isArray(targets) &&
        targets.length <= 50,
      "消息内容无效",
    );
    const mentions = [];
    let prefix = "";
    for (const id of new Set(targets)) {
      need(typeof id === "string", "提及格式无效");
      const name =
        id === "all"
          ? "所有人"
          : (
              get(
                "SELECT COALESCE(p.display_name,u.name) name FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?",
                id,
              ) || get("SELECT name FROM agents WHERE id=?", id)
            )?.name;
      need(
        name && (id === "all" || member(channelId, id)),
        "提及成员已离开或无权访问",
      );
      const start = prefix.length;
      prefix += "@" + name + " ";
      mentions.push({
        kind: id === "all" ? "all" : "member",
        ...(id === "all" ? {} : { memberId: id }),
        start,
        end: prefix.length - 1,
      });
    }
    return { body: prefix + (prefix ? "\n" : "") + body, mentions };
  }
  function markRead(channelId, memberId, messageIds) {
    need(member(channelId, memberId), "无法访问此会话", 404);
    need(
      Array.isArray(messageIds) &&
        messageIds.length > 0 &&
        messageIds.length <= 100 &&
        messageIds.every(
          (id) =>
            typeof id === "string" &&
            get(
              "SELECT 1 FROM messages WHERE id=? AND channel_id=?",
              id,
              channelId,
            ),
        ),
      "已读消息范围无效",
    );
    let count = 0;
    for (const id of new Set(messageIds))
      count += run(
        "UPDATE message_reads SET read_at=? WHERE message_id=? AND member_id=? AND read_at IS NULL",
        clock(),
        id,
        memberId,
      ).changes;
    return count;
  }
  function privateMessage({
    agentId,
    recipientId,
    sourceChannelId,
    body,
    requestId,
    insideTransaction = false,
  }) {
    need(
      get("SELECT 1 FROM agents WHERE id=?", agentId) &&
        get("SELECT 1 FROM users WHERE id=?", recipientId) &&
        member(sourceChannelId, agentId) &&
        member(sourceChannelId, recipientId),
      "私信接收方不在来源会话中",
      403,
    );
    const commit = () => {
      let channel = get(
        "SELECT c.id FROM channels c JOIN channel_members a ON a.channel_id=c.id JOIN channel_members h ON h.channel_id=c.id WHERE c.kind='direct' AND a.member_id=? AND h.member_id=?",
        agentId,
        recipientId,
      );
      if (!channel) {
        channel = { id: randomUUID() };
        run(
          "INSERT INTO channels VALUES(?,?,?,?)",
          channel.id,
          get("SELECT name FROM agents WHERE id=?", agentId).name,
          "direct",
          new Date(clock()).toISOString(),
        );
        run("INSERT INTO channel_members VALUES(?,?)", channel.id, agentId);
        run("INSERT INTO channel_members VALUES(?,?)", channel.id, recipientId);
        run(
          "INSERT INTO channel_settings VALUES(?,?,0)",
          channel.id,
          recipientId,
        );
      }
      const sent = send({
        channelId: channel.id,
        senderId: agentId,
        body,
        requestId,
        insideTransaction: true,
      });
      run(
        "UPDATE channel_views SET hidden=0 WHERE user_id=? AND channel_id=?",
        recipientId,
        channel.id,
      );
      return { ok: true, channelId: channel.id, messageId: sent.id };
    };
    return insideTransaction ? commit() : transaction(commit);
  }
  return { send, shape, notice, targeted, markRead, privateMessage };
}
