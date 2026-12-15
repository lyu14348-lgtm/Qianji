import { createHash } from "node:crypto";
const live = "('assigned','running','cancel_requested','outcome_unknown')";
export function createTaskAdoption({
  db,
  transaction,
  need,
  changed,
  messageService,
  clock,
  commands,
  policyFor,
  validPolicy,
  usage,
  channelFor,
}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    all = (sql, ...args) => db.prepare(sql).all(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  const task = (id) =>
    get(
      "SELECT t.*,j.policy_version,j.purpose FROM tasks t JOIN collaboration_jobs j ON j.task_id=t.id WHERE t.id=?",
      id,
    );
  const location = (id) =>
    get(
      "SELECT l.workspace_id,l.device_id,w.name workspace_name,d.name device_name FROM task_locations l JOIN workspaces w ON w.id=l.workspace_id JOIN devices d ON d.id=l.device_id WHERE l.task_id=?",
      id,
    ) || null;
  function reason(t, p, user) {
    if (!validPolicy(p)) return "请先启用尚未到期的协作约定";
    if (t.purpose !== "work" || t.policy_version === p.version)
      return "仅可采纳旧约定下的项目工作任务";
    if (!["paused", "blocked"].includes(t.state))
      return "任务尚未安全暂停，或已经结束";
    if (
      !p.value.allowedAgents.includes(t.agent_id) ||
      !get(
        "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
        t.channel_id,
        t.agent_id,
      )
    )
      return "原负责成员不在新版约定内";
    if (
      get(
        `SELECT 1 FROM task_runs r WHERE r.state IN ${live} AND (r.task_id=? OR r.task_id IN (SELECT j.task_id FROM help_jobs j JOIN help_requests h ON h.id=j.help_id WHERE h.task_id=?)) LIMIT 1`,
        t.id,
        t.id,
      )
    )
      return "原任务或求助成员尚有运行未确认停止";
    const fixed = location(t.id);
    if (
      !commands.canPlan(t.channel_id, user.id) ||
      (fixed && !commands.decision(fixed.workspace_id, user.id).allowed)
    )
      return "你没有原执行电脑的操作权限";
    const used = usage(p);
    if (used.tasks >= p.value.maxTasks || used.turns >= p.value.maxTurns)
      return "新版约定的任务或调用预算不足";
    return null;
  }
  function shape(t, p, user, canManage) {
    const help = get(
      "SELECT checkpoint FROM help_requests WHERE task_id=? ORDER BY created DESC,rowid DESC LIMIT 1",
      t.id,
    );
    const why = canManage ? reason(t, p, user) : "仅项目群管理者可采纳旧任务";
    return {
      id: t.id,
      title: t.title,
      goal: t.goal,
      state: t.state,
      version: t.version,
      agentId: t.agent_id,
      fromPolicyVersion: t.policy_version,
      location: location(t.id),
      checkpoint: help?.checkpoint || "",
      lastOutcome:
        get(
          "SELECT state FROM task_runs WHERE task_id=? ORDER BY created DESC,rowid DESC LIMIT 1",
          t.id,
        )?.state || null,
      eligible: why === null,
      reason: why,
    };
  }
  async function handle({ path, method, user, req, res, readJson, json }) {
    const list = /^\/api\/channels\/([^/]+)\/task-adoptions$/.exec(path);
    if (list && method === "GET") {
      const channel = channelFor(list[1], user),
        p = policyFor(channel.id),
        manage = channel.owner_id === user.id || user.role === "owner";
      const candidates = all(
        "SELECT t.*,j.policy_version,j.purpose FROM tasks t JOIN collaboration_jobs j ON j.task_id=t.id WHERE t.channel_id=? AND j.purpose='work' AND j.policy_version<>? AND t.state NOT IN ('completed','cancelled') ORDER BY t.updated DESC,t.id LIMIT 101",
        channel.id,
        p?.version || 0,
      );
      json(res, {
        policyVersion: p?.version || 0,
        enabled: !!validPolicy(p),
        canManage: manage,
        agreement: p?.value || null,
        candidates: candidates
          .slice(0, 100)
          .map((t) => shape(t, p, user, manage)),
        more: candidates.length > 100,
        history: all(
          "SELECT a.id,a.task_id,a.actor_id,a.from_policy_version,a.to_policy_version,a.checkpoint,a.reason,a.created FROM task_adoptions a JOIN tasks t ON t.id=a.task_id WHERE t.channel_id=? ORDER BY a.created DESC,a.id LIMIT 50",
          channel.id,
        ),
      });
      return true;
    }
    const edit = /^\/api\/tasks\/([^/]+)\/adopt$/.exec(path);
    if (!edit || method !== "POST") return false;
    const t = task(edit[1]);
    need(t, "旧协作任务不存在", 404);
    channelFor(t.channel_id, user, true);
    const body = await readJson(req);
    need(
      body &&
        Number.isInteger(body.version) &&
        Number.isInteger(body.policyVersion) &&
        typeof body.requestId === "string" &&
        /^[a-f0-9-]{36}$/.test(body.requestId) &&
        typeof body.goal === "string" &&
        body.goal.trim() &&
        body.goal.length <= 20000 &&
        typeof body.checkpoint === "string" &&
        body.checkpoint.trim() &&
        body.checkpoint.length <= 8000 &&
        typeof body.reason === "string" &&
        body.reason.trim() &&
        body.reason.length <= 1000 &&
        body.confirm === true,
      "请核对新目标、已有进度、采纳原因和版本后确认",
    );
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          taskId: t.id,
          version: body.version,
          policyVersion: body.policyVersion,
          goal: body.goal,
          checkpoint: body.checkpoint,
          reason: body.reason,
          confirm: true,
        }),
      )
      .digest("hex");
    const result = transaction(() => {
      const prior = get(
        "SELECT * FROM task_adoptions WHERE id=?",
        body.requestId,
      );
      if (prior) {
        need(
          prior.actor_id === user.id &&
            prior.task_id === t.id &&
            prior.fingerprint === fingerprint,
          "请求编号已用于不同的采纳决定",
          409,
        );
        return { id: t.id, adoptionId: prior.id, replayed: true };
      }
      const current = task(t.id),
        p = policyFor(t.channel_id);
      need(
        current.version === body.version && p?.version === body.policyVersion,
        "任务或协作约定已更新，请重新核对",
        409,
      );
      const why = reason(current, p, user);
      need(!why, why || "无法采纳任务", 409);
      const continuingGoal =
        body.goal +
        "\nHuman-reviewed progress (not independently verified):\n" +
        body.checkpoint +
        "\nCurrent agreement constraints:\n" +
        p.value.constraints;
      need(
        continuingGoal.length <= 20000,
        "目标、进度和约定约束合计过长，请精简后再提交",
      );
      const oldAuthority = commands.authority(current);
      run(
        "INSERT INTO task_adoptions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        body.requestId,
        t.id,
        user.id,
        current.policy_version,
        p.version,
        current.version,
        body.goal,
        body.checkpoint,
        body.reason,
        current.goal,
        fingerprint,
        clock(),
      );
      run(
        "UPDATE collaboration_jobs SET policy_version=?,round=0 WHERE task_id=?",
        p.version,
        t.id,
      );
      run(
        "UPDATE task_authorities SET human_id=?,access_mode='execution',source_message_id=NULL WHERE task_id=?",
        user.id,
        t.id,
      );
      if (!get("SELECT 1 FROM task_authorities WHERE task_id=?", t.id))
        commands.register(t.id, user.id, "execution");
      run("DELETE FROM task_model_levels WHERE task_id=?", t.id);
      run(
        "UPDATE help_requests SET state='paused',next_model=NULL,version=version+1,updated=? WHERE task_id=? AND state IN ('awaiting_stop','consulting','reviewing','human')",
        clock(),
        t.id,
      );
      run(
        "UPDATE tasks SET state='cancelled',version=version+1,updated=? WHERE id IN (SELECT j.task_id FROM help_jobs j JOIN help_requests h ON h.id=j.help_id WHERE h.task_id=?) AND state NOT IN ('completed','cancelled')",
        clock(),
        t.id,
      );
      run(
        "UPDATE tasks SET goal=?,state='queued',version=version+1,updated=? WHERE id=?",
        continuingGoal,
        clock(),
        t.id,
      );
      run("DELETE FROM task_blockers WHERE task_id=?", t.id);
      run(
        "INSERT INTO task_events(task_id,actor_id,kind,details,created) VALUES(?,?,'collaboration.task_adopted',?,?)",
        t.id,
        user.id,
        JSON.stringify({
          adoptionId: body.requestId,
          fromPolicyVersion: current.policy_version,
          toPolicyVersion: p.version,
          oldAuthority,
          reason: body.reason,
          checkpoint: body.checkpoint,
        }),
        clock(),
      );
      messageService.notice(
        t.channel_id,
        `人类已将“${current.title}”从协作约定 v${current.policy_version} 纳入 v${p.version}。\n原因：${body.reason}\n已核对的进度（不等于独立验收）：${body.checkpoint}\n继续目标：${body.goal}\n保留原执行位置和依赖，重新核对模型、额度与电脑授权。`,
        "task-adopted-" + body.requestId,
      );
      return { id: t.id, adoptionId: body.requestId, replayed: false };
    });
    changed();
    json(res, result);
    return true;
  }
  return { handle };
}
