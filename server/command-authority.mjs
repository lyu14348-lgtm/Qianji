export function createCommandAuthority({
  db,
  transaction,
  need,
  changed,
  messageService,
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
  function authority(task) {
    return (
      get("SELECT * FROM task_authorities WHERE task_id=?", task.id) || {
        human_id: task.creator_id,
        access_mode: get(
          "SELECT 1 FROM collaboration_jobs WHERE task_id=?",
          task.id,
        )
          ? "discussion"
          : "execution",
        source_message_id: null,
      }
    );
  }
  function decision(workspace, human) {
    const row = get(
      "SELECT w.*,d.user_id owner_id FROM workspaces w JOIN devices d ON d.id=w.device_id WHERE w.id=?",
      workspace,
    );
    if (!row || !member(row.channel_id, human))
      return { allowed: false, version: 0 };
    if (row.owner_id === human) return { allowed: true, version: 0 };
    const grant = get(
      "SELECT * FROM command_grants WHERE workspace_id=? AND member_id=?",
      workspace,
      human,
    );
    return { allowed: grant?.enabled === 1, version: grant?.version || 0 };
  }
  function canPlan(channel, human) {
    if (typeof human !== "string") return false;
    if (!member(channel, human)) return false;
    const workspaces = all(
      "SELECT id FROM workspaces WHERE channel_id=?",
      channel,
    );
    return (
      (!workspaces.length &&
        get("SELECT owner_id FROM channel_settings WHERE channel_id=?", channel)
          ?.owner_id === human) ||
      workspaces.some((row) => decision(row.id, human).allowed)
    );
  }
  function register(taskId, human, mode, source = null) {
    need(["discussion", "execution"].includes(mode), "任务权限类型无效");
    run(
      "INSERT INTO task_authorities VALUES(?,?,?,?)",
      taskId,
      human,
      mode,
      source,
    );
  }
  function allowed(task, workspace) {
    const current = authority(task);
    if (!member(task.channel_id, current.human_id))
      return { allowed: false, version: 0 };
    return current.access_mode === "discussion"
      ? { allowed: true, version: 0 }
      : decision(workspace, current.human_id);
  }
  function reserve(task, runId, workspace) {
    const a = authority(task),
      d = allowed(task, workspace);
    need(d.allowed, "发起者没有此电脑的操作授权", 403);
    run(
      "INSERT INTO run_authorities VALUES(?,?,?,?)",
      runId,
      a.human_id,
      a.access_mode,
      d.version,
    );
  }
  function validateRun(runId, workspace, channel) {
    const a = get("SELECT * FROM run_authorities WHERE run_id=?", runId);
    need(
      a && member(channel, a.human_id),
      "任务发起者或执行权限需要重新核对",
      409,
    );
    if (a.access_mode === "execution") {
      const current = decision(workspace, a.human_id);
      need(
        current.allowed && current.version === a.command_version,
        "电脑所有人已撤销或更改操作授权",
        409,
      );
    }
    return a;
  }
  function fromMessage(message, owner) {
    if (
      get("SELECT 1 FROM actors WHERE id=? AND kind='human'", message.sender_id)
    )
      return message.sender_id;
    return (
      get(
        "SELECT a.human_id FROM message_origins o JOIN run_authorities a ON a.run_id=o.run_id WHERE o.message_id=?",
        message.id,
      )?.human_id || null
    );
  }
  function stopRevoked(workspace, human) {
    for (const row of all(
      "SELECT r.* FROM task_runs r JOIN run_authorities a ON a.run_id=r.id WHERE r.workspace_id=? AND a.human_id=? AND a.access_mode='execution' AND r.state IN ('assigned','running','cancel_requested','outcome_unknown')",
      workspace,
      human,
    )) {
      if (row.state === "assigned")
        run(
          "UPDATE task_runs SET state='cancelled_unstarted',updated=? WHERE id=?",
          clock(),
          row.id,
        );
      else if (row.state !== "outcome_unknown")
        run(
          "UPDATE task_runs SET state='cancel_requested',updated=? WHERE id=?",
          clock(),
          row.id,
        );
      run(
        "UPDATE tasks SET state=?,version=version+1,updated=? WHERE id=?",
        row.state === "assigned" || row.state === "outcome_unknown"
          ? "blocked"
          : "pausing",
        clock(),
        row.task_id,
      );
    }
  }
  function shape(channel, user) {
    need(member(channel, user.id), "无法访问此项目", 404);
    return all(
      "SELECT w.id,w.name,w.device_id,d.name device_name,d.user_id owner_id FROM workspaces w JOIN devices d ON d.id=w.device_id WHERE w.channel_id=?",
      channel,
    ).map((w) => ({
      ...w,
      canManage: w.owner_id === user.id,
      members: all(
        "SELECT u.id,COALESCE(p.display_name,u.name) name FROM channel_members m JOIN users u ON u.id=m.member_id LEFT JOIN user_profiles p ON p.user_id=u.id WHERE m.channel_id=?",
        channel,
      ).map((u) => ({
        ...u,
        ...decision(w.id, u.id),
        isOwner: u.id === w.owner_id,
      })),
    }));
  }
  async function handle({ path, method, user, req, res, readJson, json }) {
    const list = /^\/api\/channels\/([^/]+)\/command-permissions$/.exec(path);
    if (list && method === "GET") {
      json(res, shape(list[1], user));
      return true;
    }
    const edit = /^\/api\/workspaces\/([^/]+)\/commanders$/.exec(path);
    if (!edit || method !== "PUT") return false;
    const w = get(
      "SELECT w.*,d.user_id owner_id FROM workspaces w JOIN devices d ON d.id=w.device_id WHERE w.id=?",
      edit[1],
    );
    need(
      w && w.owner_id === user.id && member(w.channel_id, user.id),
      "只有这台电脑的所有人可以授权，群主或平台管理员不能代替",
      403,
    );
    const body = await readJson(req);
    need(
      typeof body.memberId === "string" &&
        body.memberId !== user.id &&
        typeof body.allowed === "boolean" &&
        Number.isInteger(body.version) &&
        member(w.channel_id, body.memberId) &&
        get("SELECT 1 FROM users WHERE id=?", body.memberId),
      "请选择本群的人类成员",
    );
    transaction(() => {
      const old = get(
        "SELECT version FROM command_grants WHERE workspace_id=? AND member_id=?",
        w.id,
        body.memberId,
      );
      need((old?.version || 0) === body.version, "授权状态已更新，请刷新", 409);
      run(
        "INSERT INTO command_grants VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,member_id) DO UPDATE SET enabled=excluded.enabled,version=excluded.version,granted_by=excluded.granted_by,updated=excluded.updated",
        w.id,
        body.memberId,
        body.allowed ? 1 : 0,
        body.version + 1,
        user.id,
        clock(),
      );
      if (!body.allowed) stopRevoked(w.id, body.memberId);
      const actor = get(
        "SELECT COALESCE(p.display_name,u.name) name FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?",
        body.memberId,
      );
      messageService.notice(
        w.channel_id,
        `电脑所有人已${body.allowed ? "允许" : "撤销"} ${actor.name} 对“${w.name}”工作区的操作权限。群聊讨论权限不受影响。`,
        "commander-" + w.id + "-" + body.memberId + "-" + (body.version + 1),
      );
      run(
        "INSERT INTO events(kind,entity_id,created) VALUES(?,?,?)",
        body.allowed ? "command.granted" : "command.revoked",
        w.id,
        new Date(clock()).toISOString(),
      );
    });
    changed();
    json(res, shape(w.channel_id, user));
    return true;
  }
  return {
    authority,
    decision,
    canPlan,
    register,
    allowed,
    reserve,
    validateRun,
    fromMessage,
    handle,
  };
}
