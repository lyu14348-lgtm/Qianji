import { createHash, randomUUID } from "node:crypto";
const nativeProviders = new Set(["codex", "antigravity", "qoder"]);
const hash = (...a) =>
  createHash("sha256").update(JSON.stringify(a)).digest("hex");
const scrub = (s) =>
  String(s || "")
    .replace(
      /(?:密码|验证码|动态码|口令|password|otp|access[_ -]?token|bearer)\s*[:：=为是 ]*\S+/gi,
      "[已省略]",
    )
    .replace(/\s+/g, " ")
    .trim();
const clip = (s, n = 158) => {
  const t = scrub(s);
  // Long turns often end with the user's constraint or the agent's decision.
  // Scrub the entire message before taking either excerpt.
  if (t.length <= n) return t;
  const tail = Math.floor(n / 3);
  return t.slice(0, n - tail - 1) + "…" + t.slice(-tail);
};
export function createWorkSessions({
  db,
  transaction,
  need,
  changed,
  computerAccess,
}) {
  const get = (s, ...a) => db.prepare(s).get(...a),
    all = (s, ...a) => db.prepare(s).all(...a),
    run = (s, ...a) => db.prepare(s).run(...a);
  db.exec(`
 CREATE TABLE IF NOT EXISTS work_scopes(scope TEXT PRIMARY KEY,current_id TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS work_threads(id TEXT PRIMARY KEY,scope TEXT NOT NULL,title TEXT NOT NULL,notes TEXT NOT NULL DEFAULT '',summary TEXT NOT NULL DEFAULT '',compact INTEGER NOT NULL DEFAULT 0,turns INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL,start_seq INTEGER NOT NULL,nonce TEXT NOT NULL,link TEXT NOT NULL DEFAULT '',link_key TEXT NOT NULL DEFAULT '',native INTEGER NOT NULL DEFAULT 0,checkpoint INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS work_threads_scope ON work_threads(scope,updated);
 CREATE TABLE IF NOT EXISTS work_choices(job_id TEXT PRIMARY KEY,thread_id TEXT NOT NULL,scope TEXT NOT NULL,requester TEXT NOT NULL,source TEXT NOT NULL,answer TEXT,workspace TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS work_thread_jobs ON work_choices(thread_id);
 CREATE INDEX IF NOT EXISTS work_sources ON work_choices(source);
 CREATE INDEX IF NOT EXISTS work_answers ON work_choices(answer);
 CREATE TABLE IF NOT EXISTS work_notes(id TEXT PRIMARY KEY,body TEXT NOT NULL,version INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS work_roster_versions(channel_id TEXT PRIMARY KEY,version INTEGER NOT NULL);
 CREATE TRIGGER IF NOT EXISTS work_member_enter AFTER INSERT ON channel_members BEGIN
   INSERT INTO work_roster_versions VALUES(NEW.channel_id,1) ON CONFLICT(channel_id) DO UPDATE SET version=version+1;
 END;
 CREATE TRIGGER IF NOT EXISTS work_member_leave AFTER DELETE ON channel_members BEGIN
   INSERT INTO work_roster_versions VALUES(OLD.channel_id,1) ON CONFLICT(channel_id) DO UPDATE SET version=version+1;
 END;
 `);
  function create(scope, title, start) {
    const id = randomUUID();
    run(
      "INSERT INTO work_threads(id,scope,title,updated,start_seq,nonce) VALUES(?,?,?,?,?,?)",
      id,
      scope,
      title,
      Date.now(),
      start,
      randomUUID(),
    );
    run(
      "INSERT INTO work_scopes(scope,current_id) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET current_id=excluded.current_id",
      scope,
      id,
    );
    return id;
  }
  function getScope(uid, c, a, w) {
    const scope = hash(uid, c, a, w);
    let row = get("SELECT * FROM work_scopes WHERE scope=?", scope);
    if (!row)
      row = { scope, current_id: create(scope, "默认会话", 0), version: 0 };
    return row;
  }
  function info(uid, c, a, w) {
    const row = get(
      `SELECT s.owner_id,ch.kind,ch.name channel_name,g.provider,ac.owner_id agent_owner
   FROM channels ch JOIN channel_settings s ON s.channel_id=ch.id AND s.dissolved=0
   JOIN channel_members m ON m.channel_id=ch.id AND m.member_id=?
   JOIN channel_members member ON member.channel_id=ch.id AND member.member_id=?
   JOIN agents g ON g.id=member.member_id LEFT JOIN agent_catalog ac ON ac.agent_id=g.id
   WHERE ch.id=?`,
      uid,
      a,
      c,
    );
    need(row, "会话或成员不可用", 404);
    const group = row.kind === "group";
    const personal =
      !group &&
      row.owner_id === uid &&
      (!row.agent_owner || row.agent_owner === uid);
    const sel = w
      ? computerAccess.select({ channel_id: c, sender_id: uid }, a, {
          agentId: a,
          workspaceId: w,
          grantVersion: get(
            "SELECT version FROM agent_access WHERE workspace_id=? AND agent_id=?",
            w,
            a,
          )?.version,
        })
      : null;
    const project = group ? c : sel?.channel_id;
    const canEditShared =
      !!project &&
      get(
        "SELECT owner_id FROM channel_settings WHERE channel_id=? AND dissolved=0",
        project,
      )?.owner_id === uid;
    const keyP = "user/" + uid,
      keyG = project ? "channel/" + project : null;
    const p = personal && get("SELECT * FROM work_notes WHERE id=?", keyP),
      g = keyG && get("SELECT * FROM work_notes WHERE id=?", keyG);
    const local = getScope(uid, c, a, w);
    const revision = Number.parseInt(
      hash(
        local.scope,
        local.version,
        p?.version,
        g?.version,
        sel?.version,
      ).slice(0, 12),
      16,
    );
    const canResume =
      !!sel &&
      sel.owner_id === uid &&
      (group || personal) &&
      nativeProviders.has(row.provider);
    const roster = all(
      "SELECT member_id FROM channel_members WHERE channel_id=? ORDER BY member_id",
      c,
    ).map((x) => x.member_id);
    // A member leaving and rejoining must not silently restore consent.
    // Existing private and pre-migration keys retain their original format.
    const epoch =
      group &&
      get("SELECT version FROM work_roster_versions WHERE channel_id=?", c)
        ?.version;
    const nativeKey = (t) =>
      hash(
        t.id,
        t.nonce,
        local.scope,
        sel?.installation_id,
        sel?.grant_id,
        sel?.version,
        row.provider,
        roster,
        ...(epoch ? [epoch] : []),
      );
    return {
      ...local,
      group,
      personal,
      canEditShared,
      project,
      keyP,
      keyG,
      revision,
      canResume,
      nativeKey,
      provider: row.provider,
      channelName: row.channel_name,
      agentName: sel?.agent_name,
      workspaceName: sel?.name,
      localId: sel?.local_id,
      installationId: sel?.installation_id,
      personalNotes: p?.body || "",
      sharedNotes: g?.body || "",
    };
  }
  function list(x) {
    const sessions = all(
      "SELECT * FROM work_threads WHERE scope=? ORDER BY updated DESC,rowid DESC",
      x.scope,
    ).map((t) => ({
      id: t.id,
      title: t.title,
      updated: t.updated,
      notes: t.notes,
      summary: t.summary,
      turns: t.turns,
      compactCount: t.compact,
      native: !!t.native && x.canResume && t.link_key === x.nativeKey(t),
      linked: !!t.link,
      stale: !!t.link && t.link_key !== x.nativeKey(t),
      ...(x.canResume ? { nativeKey: x.nativeKey(t) } : {}),
    }));
    return {
      currentId: x.current_id,
      provider: x.provider,
      sessions,
      group: x.group,
      revision: x.revision,
      canEditShared: x.canEditShared,
      canEditPersonal: x.personal,
      sharedNotes: x.sharedNotes,
      personalNotes: x.personalNotes,
      ...(x.canResume ? { installationId: x.installationId } : {}),
    };
  }
  function pin(jobId, message, agentId, selected) {
    const root = get(
      "SELECT m.sender_id FROM discussion_lineage l JOIN messages m ON m.id=l.root_id WHERE l.message_id=?",
      message.id,
    );
    const uid = root?.sender_id || message.sender_id;
    const w = selected?.workspace_id || "";
    const x = getScope(uid, message.channel_id, agentId, w);
    run(
      "INSERT OR IGNORE INTO work_choices VALUES(?,?,?,?,?,NULL,?)",
      jobId,
      x.current_id,
      x.scope,
      uid,
      message.id,
      w,
    );
  }
  function anchor(row) {
    return (
      get(
        "SELECT m.seq FROM discussion_lineage l JOIN messages m ON m.id=l.root_id AND m.channel_id=? WHERE l.message_id=?",
        row.channel_id,
        row.id,
      )?.seq ?? row.seq
    );
  }
  // A queued turn can see replies to this or an earlier request, including
  // replies that arrived after the user sent it. Never mark a newer human
  // request read, nor carry that request's replies into this turn. Handoffs
  // use the original owner's turn, not the timestamp of the referring agent.
  function history(source, root) {
    const through = root?.seq ?? anchor(source);
    return all(
      `SELECT m.* FROM messages m
       LEFT JOIN work_choices c ON c.answer=m.id
       LEFT JOIN discussion_lineage l ON l.message_id=c.source
       LEFT JOIN messages origin ON origin.id=COALESCE(l.root_id,c.source)
       WHERE m.channel_id=? AND m.id<>? AND m.id IS NOT ?
       AND COALESCE(origin.seq,m.seq)<=?
       ORDER BY m.seq DESC LIMIT 96`,
      source.channel_id,
      source.id,
      root?.id || null,
      through,
    );
  }
  function visible(session, row) {
    if (
      /^(?:(?:access|operation)-request|failure|private-receipt)-/.test(
        row.request_id || "",
      )
    )
      return false;
    // Avoid copying private chat history into another work session, even after deletion.
    const thread = get(
      `SELECT scope,start_seq,
        (SELECT workspace FROM work_choices WHERE thread_id=t.id LIMIT 1) workspace
       FROM work_threads t WHERE id=?`,
      session.id,
    );
    if (!thread || row.seq <= thread.start_seq) return false;
    const choices = all(
      `SELECT scope,thread_id,workspace FROM work_choices
       WHERE source=? OR answer=? OR source IN (
         SELECT COALESCE(l.root_id,c.source) FROM work_choices c
         LEFT JOIN discussion_lineage l ON l.message_id=c.source WHERE c.answer=?
       )`,
      row.id,
      row.id,
      row.id,
    );
    if (!choices.length) return thread.start_seq === 0 || session.group;
    if (choices.some((x) => x.thread_id === session.id)) return true;
    if (choices.some((x) => x.scope === thread.scope)) return false;
    // Public chat stays available to peers, but a task pinned to a different
    // computer/folder must not enter this project's model context. A peer's
    // reply inherits the original question's session boundary too.
    return (
      session.group &&
      choices.every((x) => !x.workspace || x.workspace === thread.workspace)
    );
  }
  function pairs(id, limit = 12, before = Number.MAX_SAFE_INTEGER) {
    return all(
      `SELECT m.seq,m.body q,r.body a FROM work_choices c JOIN messages m ON m.id=c.source
   JOIN messages r ON r.id=c.answer WHERE c.thread_id=? AND m.seq<? ORDER BY m.seq DESC LIMIT ?`,
      id,
      before,
      limit,
    ).reverse();
  }
  function digest(t) {
    const rows = pairs(t.id, 24).filter((x) => x.seq > t.checkpoint);
    if (!rows.length) return;
    const lines = rows.map(
      (r) => "#" + r.seq + " " + clip(r.q, 100) + " → " + clip(r.a, 136),
    );
    const past = [...t.summary.split("\n").filter(Boolean), ...lines];
    const summary =
      past.length > 1
        ? [past[0], ...past.slice(1).slice(-7)].join("\n")
        : past.join("");
    run(
      "UPDATE work_threads SET summary=?,checkpoint=?,compact=compact+1,updated=? WHERE id=?",
      summary,
      rows.at(-1)?.seq || t.checkpoint,
      Date.now(),
      t.id,
    );
  }
  function finish(job, replyId, status) {
    if (
      !replyId ||
      !get(
        "SELECT id FROM messages WHERE id=? AND channel_id=? AND sender_id=?",
        replyId,
        job.channel_id,
        job.agent_id,
      )
    )
      return;
    const choice = get(
      "SELECT * FROM work_choices WHERE job_id=? AND answer IS NULL",
      job.id,
    );
    if (!choice) return;
    const t = get("SELECT * FROM work_threads WHERE id=?", choice.thread_id);
    if (!t) return;
    run("UPDATE work_choices SET answer=? WHERE job_id=?", replyId, job.id);
    run(
      "UPDATE work_threads SET turns=turns+1,updated=? WHERE id=?",
      Date.now(),
      t.id,
    );
    if (
      status?.native === true &&
      choice.workspace &&
      job.owner_id === choice.requester &&
      get(
        "SELECT 1 FROM messages WHERE id=? AND sender_id=?",
        choice.source,
        choice.requester,
      )
    ) {
      let x;
      try {
        x = info(
          choice.requester,
          job.channel_id,
          job.agent_id,
          choice.workspace,
        );
      } catch (e) {
        if (e.status === 404 || e.status === 409) return;
        throw e;
      }
      if (x.canResume && (!t.link || t.link_key === x.nativeKey(t)))
        run(
          "UPDATE work_threads SET native=1,link_key=? WHERE id=?",
          x.nativeKey(t),
          t.id,
        );
    }
    if ((t.turns + 1) % 8 === 0) digest(t);
  }

  function forJob(job, sourceRow, access) {
    const choice = get("SELECT * FROM work_choices WHERE job_id=?", job.id);
    if (!choice) return undefined;
    const t = get("SELECT * FROM work_threads WHERE id=?", choice.thread_id);
    if (!t) return undefined;
    const x = info(
      choice.requester,
      job.channel_id,
      job.agent_id,
      choice.workspace,
    );
    const own =
      job.owner_id === choice.requester &&
      sourceRow.sender_id === choice.requester;
    const canResume =
      own &&
      x.canResume &&
      !!access &&
      access.workspaceId === choice.workspace &&
      access.ownerId === choice.requester;
    if (t.link && own)
      need(
        canResume && t.link_key === x.nativeKey(t),
        "本机关联已失效，请在原电脑上重新确认",
        409,
      );
    const allowPersonal = own && x.personal;
    const before = anchor(sourceRow);
    // A handoff may have waited for another agent while this thread advanced.
    // Never use a cached digest containing a newer request in an older turn.
    const includeDigest = t.checkpoint < before;
    const recent = pairs(t.id, 8, before).filter(
      (r) => !includeDigest || r.seq > t.checkpoint,
    );
    const memory = [
      x.sharedNotes && "项目共享记录 " + scrub(x.sharedNotes),
      allowPersonal && x.personalNotes && "本人偏好 " + scrub(x.personalNotes),
      own && t.notes && "会话笔记 " + scrub(t.notes),
      includeDigest && t.summary,
      ...recent.map(
        (r) => "#" + r.seq + " " + clip(r.q, 96) + " → " + clip(r.a, 132),
      ),
    ]
      .filter(Boolean)
      .join("\n");
    return {
      id: t.id,
      title: t.title,
      group: x.group,
      nativeKey: x.nativeKey(t),
      canResume,
      nativeExpected: !!t.native && t.link_key === x.nativeKey(t),
      ...(t.link && own ? { nativeThread: t.link } : {}),
      compactCount: t.compact,
      // Three full 1800-character notes, an eight-turn digest and all turns
      // since that digest fit together without clipping the latest decisions.
      memory: memory.slice(0, 9600),
    };
  }
  function currentLinkValid(job) {
    // Membership and grants can change while a provider is composing a reply.
    // Check the pinned link again inside the transaction that would publish it.
    const row = get(
      `SELECT t.*,c.workspace,c.requester FROM work_choices c
      JOIN work_threads t ON t.id=c.thread_id
      JOIN messages m ON m.id=c.source AND m.sender_id=c.requester
      WHERE c.job_id=? AND t.link<>''`,
      job.id,
    );
    if (!row) return true;
    try {
      const x = info(
        row.requester,
        job.channel_id,
        job.agent_id,
        row.workspace,
      );
      return (
        x.canResume &&
        job.owner_id === row.requester &&
        row.link_key === x.nativeKey(row)
      );
    } catch (error) {
      if ([403, 404, 409].includes(error.status)) return false;
      throw error;
    }
  }
  function edit(uid, b) {
    const { channelId: c, agentId: a, workspaceId: w = "", action } = b;
    need(
      [c, a, w].every((k) => typeof k === "string" && k.length < 140),
      "会话参数无效",
    );
    const x = info(uid, c, a, w);
    if (action === undefined) return list(x);
    need(x.revision === b.revision, "会话已更新，请刷新后重试", 409);
    const id = b.id,
      t =
        typeof id === "string" &&
        get("SELECT * FROM work_threads WHERE scope=? AND id=?", x.scope, id);
    const clean = (s, n = 1800) => {
      need(
        typeof s === "string" && s.length <= n && (n !== 50 || s.trim()),
        "记忆内容过长或名称为空",
      );
      need(
        !/(?:密码|验证码|口令|password|bearer|token|otp)\s*[:：=为是 ]+\S+/i.test(
          s,
        ),
        "请勿将口令或验证码存入记忆",
      );
      return s.trim();
    };
    const setNote = (key, value) =>
      run(
        "INSERT INTO work_notes VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET body=excluded.body,version=version+1",
        key,
        clean(value),
      );
    if (action === "create") {
      need(
        get("SELECT COUNT(*) n FROM work_threads WHERE scope=?", x.scope).n <
          40,
        "最多保留40个会话",
      );
      create(
        x.scope,
        clean(b.title, 50),
        get("SELECT COALESCE(MAX(seq),0) n FROM messages").n,
      );
    } else {
      need(t, "找不到该工作会话", 404);
      if (action === "select") {
        run("UPDATE work_scopes SET current_id=? WHERE scope=?", id, x.scope);
      } else if (action === "save") {
        run(
          "UPDATE work_threads SET title=?,notes=?,updated=? WHERE id=?",
          clean(b.title ?? t.title, 50),
          clean(b.notes ?? t.notes),
          Date.now(),
          id,
        );
        if (b.sharedNotes !== undefined) {
          need(x.canEditShared, "只有项目负责人可以修改共享记忆", 403);
          setNote(x.keyG, b.sharedNotes);
        }
        if (b.personalNotes !== undefined) {
          need(x.personal, "个人记忆只在本人私信使用", 403);
          setNote(x.keyP, b.personalNotes);
        }
      } else {
        need(
          !get(
            "SELECT 1 FROM work_choices c JOIN discussion_jobs j ON j.id=c.job_id WHERE c.thread_id=? AND j.state IN ('waiting_device','running') AND j.updated>?",
            id,
            Date.now() - 610000,
          ),
          "任务尚未结束，请稍后再试",
          409,
        );
        if (action === "compact") digest(t);
        else if (action === "delete") {
          need(
            id !== x.current_id && !t.link,
            "请先切换会话并解除本机关联",
            409,
          );
          run("DELETE FROM work_threads WHERE id=?", id);
        } else if (action === "bind" || action === "unlink") {
          need(
            x.canResume && b.nativeKey === x.nativeKey(t),
            "仅电脑所有者可以关联已授权智能体的本机对话",
            403,
          );
          if (action === "bind") {
            need(
              !x.group || b.confirmGroup === true,
              "请在电脑端确认将此对话专用于该群",
              403,
            );
            need(
              typeof b.nativeThread === "string" &&
                /^[a-zA-Z0-9_-]{24,150}$/.test(b.nativeThread) &&
                !t.link,
              "请在电脑端重新选择对话",
            );
            run(
              "UPDATE work_threads SET link=?,link_key=?,native=0 WHERE id=?",
              b.nativeThread,
              b.nativeKey,
              id,
            );
          } else
            run(
              "UPDATE work_threads SET link='',link_key='',nonce=?,native=0 WHERE id=?",
              randomUUID(),
              id,
            );
        } else need(false, "不支持的会话操作");
      }
    }
    run("UPDATE work_scopes SET version=version+1 WHERE scope=?", x.scope);
    return list(info(uid, c, a, w));
  }
  async function handle({ path, method, req, res, user, url, readJson, json }) {
    // The desktop asks for the actual target of its native confirmation.
    // Never send local thread ids or titles to this endpoint.
    if (path === "/api/computer/work-session" && method === "POST") {
      const b = await readJson(req);
      need(
        [
          b?.id,
          b?.channelId,
          b?.workspaceId,
          b?.agentId,
          b?.installationId,
        ].every((k) => typeof k === "string" && /^[\w-]{1,140}$/.test(k)),
        "会话参数无效",
      );
      const x = info(user.id, b.channelId, b.agentId, b.workspaceId);
      const t = get(
        "SELECT * FROM work_threads WHERE id=? AND scope=?",
        b.id,
        x.scope,
      );
      need(
        t && x.canResume && b.installationId === x.installationId && !t.link,
        "当前电脑、授权或会话已变化",
        403,
      );
      json(res, {
        provider: x.provider,
        group: x.group,
        nativeKey: x.nativeKey(t),
        agentName: x.agentName,
        channelName: x.channelName,
        workspaceName: x.workspaceName,
        ownerId: user.id,
        localId: x.localId,
      });
      return true;
    }
    if (path === "/api/work-sessions") {
      need(["GET", "POST"].includes(method), "不支持的请求", 405);
      const b =
        method === "GET"
          ? {
              channelId: url.searchParams.get("channelId"),
              agentId: url.searchParams.get("agentId"),
              workspaceId: url.searchParams.get("workspaceId") || "",
            }
          : await readJson(req);
      if (method === "POST") need(typeof b?.action === "string", "请选择操作");
      const result = transaction(() => edit(user.id, b));
      if (method === "POST") changed();
      json(res, result);
      return true;
    }
    const route = /^\/api\/computer\/runs\/([a-f0-9-]+)\/session$/.exec(path);
    if (!route || method !== "POST") return false;
    const b = await readJson(req);
    const { job, access } = computerAccess.authorizeRun(route[1], user, b);
    const source = get("SELECT * FROM messages WHERE id=?", job.message_id);
    json(res, {
      session: forJob(job, source, access),
      access,
      channelId: job.channel_id,
      agentId: job.agent_id,
      requesterId: source.sender_id,
      sourceMessageId: source.id,
      sourceBody: source.body,
      provider: get("SELECT provider FROM agents WHERE id=?", job.agent_id)
        .provider,
    });
    return true;
  }
  return { pin, forJob, finish, currentLinkValid, visible, history, handle };
}
