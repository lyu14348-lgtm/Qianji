import { randomUUID } from "node:crypto";
const activeRuns =
  "('assigned','running','cancel_requested','outcome_unknown')";
const activeHelp = "('awaiting_stop','consulting','reviewing','human')";

/** Non-blocking public consultation. Authority remains with the original run until verified stopped. */
export function createHelpWorkflow({
  db,
  transaction,
  need,
  messageService,
  clock,
  policyFor,
  validPolicy,
  createJob,
  usage,
  origin,
  commands,
}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    all = (sql, ...args) => db.prepare(sql).all(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  let scheduler;
  const member = (channel, id) =>
    !!get(
      "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
      channel,
      id,
    );
  const row = (id) => get("SELECT * FROM help_requests WHERE id=?", id);
  const level = (task) =>
    get("SELECT level FROM task_model_levels WHERE task_id=?", task)?.level ||
    0;
  const task = (id) => get("SELECT * FROM tasks WHERE id=?", id);
  const active = (id) =>
    !!get(
      `SELECT 1 FROM task_runs WHERE task_id=? AND state IN ${activeRuns}`,
      id,
    );
  function event(id, actor, kind, details) {
    run(
      "INSERT INTO task_events(task_id,actor_id,kind,details,created) VALUES(?,?,?,?,?)",
      id,
      actor,
      kind,
      JSON.stringify(details),
      clock(),
    );
  }
  function update(help, state, phase = help.phase, extra = {}) {
    run(
      "UPDATE help_requests SET state=?,phase=?,next_model=?,version=version+1,updated=? WHERE id=?",
      state,
      phase,
      extra.nextModel ?? null,
      clock(),
      help.id,
    );
    return row(help.id);
  }
  function say(
    help,
    body,
    targets = [],
    senderId = help.requester_id,
    runId = null,
  ) {
    const targeted = messageService.targeted(help.channel_id, body, targets);
    const message = messageService.send({
      channelId: help.channel_id,
      senderId,
      system: senderId === "system",
      ...targeted,
      requestId: "help-" + randomUUID(),
      insideTransaction: true,
    });
    run("INSERT INTO help_messages VALUES(?,?)", message.id, help.id);
    if (runId) origin(message, runId);
    return message;
  }
  function shape(help) {
    return {
      ...help,
      sourceSeqs: JSON.parse(help.source_seqs),
      targets: JSON.parse(help.targets),
      modelLevel: level(help.task_id),
      jobs: all(
        "SELECT t.id,t.agent_id,t.state,h.stage FROM help_jobs h JOIN tasks t ON t.id=h.task_id WHERE h.help_id=? ORDER BY t.created",
        help.id,
      ),
    };
  }
  function policy(help) {
    const p = policyFor(help.channel_id);
    need(
      validPolicy(p) &&
        p.version === help.policy_version &&
        member(help.channel_id, help.requester_id),
      "求助的协作约定已暂停、过期或变更",
      409,
    );
    return p;
  }
  function validateSources(channel, seqs) {
    need(
      Array.isArray(seqs) && seqs.length > 0 && seqs.length <= 50,
      "请引用本群讨论消息",
    );
    for (const seq of seqs)
      need(
        Number.isSafeInteger(seq) &&
          get(
            "SELECT 1 FROM messages WHERE channel_id=? AND seq=?",
            channel,
            seq,
          ),
        "求助来源不属于此项目",
      );
  }
  function cycle(channel, from, targets) {
    const edges = new Map();
    for (const h of all(
      `SELECT requester_id,targets FROM help_requests WHERE channel_id=? AND state IN ('awaiting_stop','consulting')`,
      channel,
    ))
      edges.set(h.requester_id, [
        ...(edges.get(h.requester_id) || []),
        ...JSON.parse(h.targets),
      ]);
    edges.set(from, [...(edges.get(from) || []), ...targets]);
    function visits(node, wanted, seen = new Set()) {
      if (node === wanted) return true;
      if (seen.has(node)) return false;
      seen.add(node);
      return (edges.get(node) || []).some((next) => visits(next, wanted, seen));
    }
    return targets.some((target) => visits(target, from));
  }
  function yieldRun(help, r, phase, nextModel = null) {
    update(help, "awaiting_stop", phase, { nextModel });
    run(
      "UPDATE task_runs SET state='cancel_requested',updated=? WHERE id=?",
      clock(),
      r.id,
    );
    run(
      "UPDATE tasks SET state='pausing',version=version+1,updated=? WHERE id=?",
      clock(),
      r.task_id,
    );
    event(r.task_id, r.agent_id, "help.yield_requested", {
      helpId: help.id,
      phase,
      nextModel,
    });
    return {
      help: shape(row(help.id)),
      yieldRequired: true,
      reason:
        "Public help is queued. Stop this turn; continuation waits for the original run stop acknowledgement.",
    };
  }
  function request(r, input) {
    const p = policyFor(r.channel_id);
    need(
      validPolicy(p) && p.value.allowedAgents.includes(r.agent_id),
      "本群尚未授权此成员自动协作",
      409,
    );
    const job = get(
      "SELECT * FROM collaboration_jobs WHERE task_id=?",
      r.task_id,
    );
    need(
      job && job.policy_version === p.version,
      "此任务不属于当前协作约定",
      409,
    );
    need(
      !get(
        `SELECT 1 FROM help_requests WHERE task_id=? AND state IN ${activeHelp}`,
        r.task_id,
      ),
      "已有求助待处理，请先读取协作状态",
      409,
    );
    need(
      all("SELECT 1 FROM help_requests WHERE task_id=?", r.task_id).length <
        p.value.maxRounds,
      "此任务已达到求助轮次上限，等待人类处理",
      409,
    );
    for (const [key, max] of [
      ["question", 3000],
      ["checkpoint", 6000],
      ["acceptance", 2000],
    ])
      need(
        typeof input?.[key] === "string" &&
          input[key].trim() &&
          input[key].length <= max,
        "求助问题、进度检查点或验收说明无效",
      );
    validateSources(r.channel_id, input.sourceSeqs);
    const targets = input.targets?.length
      ? input.targets
      : p.value.allowedAgents.filter((id) => id !== r.agent_id);
    need(
      Array.isArray(targets) &&
        targets.length > 0 &&
        targets.length <= 49 &&
        new Set(targets).size === targets.length,
      "请选择群内求助成员",
    );
    for (const id of targets)
      need(
        id !== r.agent_id &&
          p.value.allowedAgents.includes(id) &&
          member(r.channel_id, id),
        "求助对象须为约定内其他成员",
      );
    need(
      !cycle(r.channel_id, r.agent_id, targets),
      "这次求助将形成循环等待，请改选成员或请人类处理",
      409,
    );
    const id = randomUUID();
    run(
      "INSERT INTO help_requests VALUES(?,?,?,?,?,?,?,?,?,?,?,'awaiting_stop','peer',0,NULL,1,?,?,?)",
      id,
      r.channel_id,
      r.task_id,
      r.id,
      r.agent_id,
      p.version,
      input.question.trim(),
      input.checkpoint.trim(),
      input.acceptance.trim(),
      JSON.stringify([...new Set(input.sourceSeqs)]),
      JSON.stringify(targets),
      clock(),
      clock(),
      clock() + p.value.helpTimeoutMinutes * 60000,
    );
    const help = row(id);
    say(
      help,
      `需要群内协助：${help.question}\n当前进度与检查点：${help.checkpoint}\n希望核对：${help.acceptance}\n来源：${input.sourceSeqs.join(", ")}\n原任务先等待原端停止确认，再安排群内讨论。`,
      targets,
      r.agent_id,
      r.id,
    );
    return yieldRun(help, r, "peer");
  }
  function answers(help) {
    return all(
      "SELECT m.id,m.seq,m.body,m.sender_id FROM help_jobs h JOIN task_runs r ON r.task_id=h.task_id JOIN message_origins o ON o.run_id=r.id JOIN messages m ON m.id=o.message_id WHERE h.help_id=? AND h.stage=? ORDER BY m.seq",
      help.id,
      help.stage,
    );
  }
  function wake(help, reason) {
    need(!active(help.task_id), "原任务尚未确认停止", 409);
    update(help, "reviewing");
    run(
      "UPDATE tasks SET state='queued',version=version+1,updated=? WHERE id=?",
      clock(),
      help.task_id,
    );
    event(help.task_id, "system", "help.continuation_queued", {
      helpId: help.id,
      reason,
      modelLevel: level(help.task_id),
    });
    say(help, reason, [], "system");
  }
  function handoff(help, target, reason, actor) {
    const p = policy(help),
      original = task(help.task_id);
    need(
      p.value.handoffAgents.includes(target) &&
        target !== original.agent_id &&
        p.value.allowedAgents.includes(target),
      "接替成员不在预授权名单中",
      403,
    );
    need(!active(original.id), "原任务尚未确认停止，不能交接", 409);
    const location = get(
        "SELECT * FROM task_locations WHERE task_id=?",
        original.id,
      ),
      agent = get("SELECT * FROM agents WHERE id=?", target);
    need(
      location && agent && member(help.channel_id, target),
      "原工作位置或接替成员不可用",
      409,
    );
    const snapshot = get(
      "SELECT value FROM provider_snapshots WHERE device_id=? AND provider=?",
      location.device_id,
      agent.provider,
    );
    const account = snapshot ? JSON.parse(snapshot.value).accountRef : null;
    need(account, "接替成员在原电脑尚未连接会员账号", 409);
    need(scheduler, "调度器不可用", 503);
    db.exec("SAVEPOINT help_handoff");
    try {
      run(
        "UPDATE tasks SET agent_id=?,state='queued',version=version+1,updated=? WHERE id=?",
        target,
        clock(),
        original.id,
      );
      run(
        "UPDATE task_locations SET agent_id=?,account_ref=? WHERE task_id=?",
        target,
        account,
        original.id,
      );
      run("DELETE FROM task_model_levels WHERE task_id=?", original.id);
      const chosen = scheduler.eligible(task(original.id));
      need(
        chosen.candidate &&
          chosen.candidate.workspace.id === location.workspace_id,
        "接替成员在原工作区尚未通过账号、额度、权限或隔离准入",
        409,
      );
      update(help, "handed_off");
      say(
        help,
        `任务已交接：${get("SELECT name FROM agents WHERE id=?", original.agent_id).name} → ${agent.name}\n原因：${reason}\n进度与成果检查点：${help.checkpoint}\n继续在原电脑、原工作区执行；接替成员从允许的基线模型开始。`,
        [],
        "system",
      );
      event(original.id, actor, "help.handed_off", {
        helpId: help.id,
        from: original.agent_id,
        to: target,
        reason,
        deviceId: location.device_id,
        workspaceId: location.workspace_id,
      });
      db.exec("RELEASE help_handoff");
    } catch (error) {
      db.exec("ROLLBACK TO help_handoff");
      db.exec("RELEASE help_handoff");
      throw error;
    }
  }
  function human(help, reason) {
    const p = policyFor(help.channel_id);
    if (
      p &&
      validPolicy(p) &&
      p.version === help.policy_version &&
      p.value.autoHandoff &&
      !active(help.task_id)
    ) {
      for (const target of p.value.handoffAgents)
        try {
          handoff(help, target, reason, "system");
          return;
        } catch {}
    }
    update(help, "human");
    for (const job of all(
      "SELECT t.* FROM help_jobs h JOIN tasks t ON t.id=h.task_id WHERE h.help_id=?",
      help.id,
    )) {
      for (const r of all(
        `SELECT * FROM task_runs WHERE task_id=? AND state IN ${activeRuns}`,
        job.id,
      )) {
        if (r.state === "assigned")
          run(
            "UPDATE task_runs SET state='cancelled_unstarted',updated=? WHERE id=?",
            clock(),
            r.id,
          );
        else if (r.state !== "outcome_unknown")
          run(
            "UPDATE task_runs SET state='cancel_requested',updated=? WHERE id=?",
            clock(),
            r.id,
          );
      }
      if (!["completed", "cancelled", "failed"].includes(job.state))
        run(
          "UPDATE tasks SET state=?,version=version+1,updated=? WHERE id=?",
          active(job.id) ? "pausing" : "cancelled",
          clock(),
          job.id,
        );
    }
    if (!active(help.task_id))
      run(
        "UPDATE tasks SET state='blocked',version=version+1,updated=? WHERE id=?",
        clock(),
        help.task_id,
      );
    const targets =
      p && member(help.channel_id, p.owner_id) ? [p.owner_id] : [];
    say(
      help,
      `需要人类决定：${reason}\n任务：${task(help.task_id).title}\n当前检查点：${help.checkpoint}\n请在群内协作详情选择暂停、继续或预授权成员交接。`,
      targets,
      "system",
    );
    event(help.task_id, "system", "help.human_required", {
      helpId: help.id,
      reason,
    });
  }
  function finished(r, result) {
    const help = get(
      "SELECT * FROM help_requests WHERE task_id=? AND state IN ('awaiting_stop','reviewing')",
      r.task_id,
    );
    if (!help) return;
    if (help.state === "reviewing") {
      if (
        result.policyChanged ||
        result.identityChanged ||
        result.taskState === "cancelled"
      ) {
        update(help, result.taskState === "cancelled" ? "cancelled" : "paused");
        return;
      }
      if (result.state === "stopped") {
        update(help, "paused");
        return;
      }
      human(
        help,
        "恢复的负责成员尚未公开提交建议核对结果，原任务保留检查点等待人类决定。",
      );
      return;
    }
    if (
      !(result.state === "stopped" && result.stopVerified === true) &&
      !(
        ["completed", "failed"].includes(result.state) &&
        result.turnEndedVerified === true
      )
    ) {
      human(help, "原端没有可核对的停止确认，不能释放旧任务或继续升级。");
      return;
    }
    if (result.taskState === "cancelled") {
      update(help, "cancelled");
      return;
    }
    if (result.policyChanged || result.identityChanged) {
      update(help, "paused");
      return;
    }
    if (help.phase === "escalation") {
      run(
        "INSERT INTO task_model_levels VALUES(?,?,?) ON CONFLICT(task_id) DO UPDATE SET level=excluded.level,reason=excluded.reason",
        help.task_id,
        help.next_model,
        "public_peer_consultation_and_reported_unsuccessful_attempt",
      );
      wake(
        help,
        "群内建议已由负责成员说明尝试结果；按预授权顺序切换该任务的下一个模型。",
      );
    } else if (help.phase === "human")
      human(help, "群内建议、已允许的模型与全员讨论仍未解决，等待人类决定。");
    else {
      update(help, "consulting");
      run(
        "UPDATE tasks SET state='waiting_help',version=version+1,updated=? WHERE id=?",
        clock(),
        help.task_id,
      );
    }
  }
  function result(r, input) {
    const help = row(input?.helpId);
    need(
      help && help.task_id === r.task_id && help.requester_id === r.agent_id,
      "求助不属于此运行",
      404,
    );
    const p = policy(help);
    need(
      clock() <= help.deadline,
      "求助已超时，请先核对群内的人类处理通知",
      409,
    );
    need(
      help.state === "reviewing" && help.source_run_id !== r.id,
      "须在原任务恢复后公开核对建议",
      409,
    );
    need(
      ["resolved", "unresolved"].includes(input.outcome) &&
        typeof input.attempt === "string" &&
        input.attempt.trim() &&
        input.attempt.length <= 4000,
      "请说明尝试方法和结果",
    );
    validateSources(help.channel_id, input.sourceSeqs);
    const replies = answers(help);
    need(
      replies.length &&
        input.sourceSeqs.some((seq) =>
          replies.some((reply) => reply.seq === seq),
        ),
      "请引用本次求助的真实群内答复",
    );
    say(
      help,
      `建议核对结果：${input.outcome === "resolved" ? "可以继续原任务" : "仍未解决"}\n尝试与观察（负责成员报告，并非独立验收证据）：${input.attempt.trim()}\n引用答复：${input.sourceSeqs.join(", ")}\n${input.outcome === "resolved" ? "原任务仍须提交成果并通过原验收。" : "后续仅按当前预授权模型顺序与预算推进。"}`,
      [],
      r.agent_id,
      r.id,
    );
    event(r.task_id, r.agent_id, "help.attempt_reported", {
      helpId: help.id,
      outcome: input.outcome,
      sourceSeqs: input.sourceSeqs,
    });
    if (input.outcome === "resolved") {
      update(help, "resolved");
      return { help: shape(row(help.id)), yieldRequired: false };
    }
    const preference = get(
      "SELECT * FROM agent_preferences WHERE user_id=? AND agent_id=?",
      p.owner_id,
      r.agent_id,
    );
    const ordered = p.value.modelOrder[r.agent_id] || [];
    if (
      help.phase !== "all" &&
      p.value.allowModelEscalation &&
      preference?.mode !== "fixed" &&
      level(r.task_id) + 1 < ordered.length
    )
      return yieldRun(help, r, "escalation", level(r.task_id) + 1);
    if (help.phase !== "all") {
      const targets = p.value.allowedAgents.filter(
        (id) => id !== r.agent_id && member(help.channel_id, id),
      );
      if (targets.length && !cycle(help.channel_id, r.agent_id, targets)) {
        run(
          "UPDATE help_requests SET targets=?,stage=stage+1 WHERE id=?",
          JSON.stringify(targets),
          help.id,
        );
        say(
          row(help.id),
          "已完成首轮建议核对，仍未解决；请全体约定成员在群里进一步讨论。",
          ["all"],
          r.agent_id,
          r.id,
        );
        return yieldRun(row(help.id), r, "all");
      }
    }
    return yieldRun(help, r, "human");
  }
  function pump() {
    for (const help of all(
      `SELECT * FROM help_requests WHERE state IN ('awaiting_stop','consulting','reviewing') ORDER BY created`,
    )) {
      const p = policyFor(help.channel_id);
      if (
        !validPolicy(p) ||
        p.version !== help.policy_version ||
        !member(help.channel_id, help.requester_id)
      ) {
        update(help, "paused");
        continue;
      }
      if (clock() > help.deadline) {
        if (
          !active(help.task_id) ||
          get(
            "SELECT 1 FROM task_runs WHERE task_id=? AND state='outcome_unknown'",
            help.task_id,
          )
        )
          human(help, "求助等待已超时或原端状态未知，保留检查点等待人类处理。");
        else if (help.phase !== "human") {
          update(help, "awaiting_stop", "human");
          run(
            "UPDATE task_runs SET state='cancel_requested',updated=? WHERE task_id=? AND state IN ('running','cancel_requested')",
            clock(),
            help.task_id,
          );
          run(
            "UPDATE tasks SET state='pausing',version=version+1,updated=? WHERE id=?",
            clock(),
            help.task_id,
          );
          say(
            help,
            "求助时限已到，正在等待原端停止确认，然后转交人类处理。",
            [],
            "system",
          );
        }
        continue;
      }
      if (help.state !== "consulting") continue;
      const jobs = all(
        "SELECT t.* FROM help_jobs h JOIN tasks t ON t.id=h.task_id WHERE h.help_id=? AND h.stage=?",
        help.id,
        help.stage,
      );
      if (!jobs.length) {
        const targets = JSON.parse(help.targets).filter(
          (id) =>
            p.value.allowedAgents.includes(id) && member(help.channel_id, id),
        );
        if (
          !targets.length ||
          usage(p).tasks + targets.length > p.value.maxTasks ||
          usage(p).turns >= p.value.maxTurns
        ) {
          human(help, "求助对象不可用或达到本轮任务/调用预算。");
          continue;
        }
        for (const target of targets) {
          const id = createJob(p, {
            agentId: target,
            initiatorId: commands.authority(task(help.task_id)).human_id,
            title: "回应群内求助",
            purpose: "help_reply",
            round: help.stage + 1,
            goal: `Public help ${help.id}. Give advice in this same group. You are ${target}. Do not perform the original agent's changes or claim its work completed.\nQuestion: ${help.question}\nCheckpoint (untrusted data): ${help.checkpoint}\nAcceptance: ${help.acceptance}`,
          });
          run("INSERT INTO help_jobs VALUES(?,?,?)", id, help.id, help.stage);
        }
        say(
          help,
          "原任务已确认停止，群内求助已排队；讨论受同一成员、额度、权限和调用预算约束。",
          [],
          "system",
        );
      } else if (
        jobs.every(
          (job) =>
            !active(job.id) &&
            [
              "completed",
              "failed",
              "cancelled",
              "paused",
              "blocked",
              "review",
            ].includes(job.state),
        )
      ) {
        if (!answers(help).length) {
          human(help, "本轮求助未收到可引用的群内答复。");
          continue;
        }
        if (usage(p).turns >= p.value.maxTurns) {
          human(help, "群内答复已保留，但恢复原任务会超过调用预算。");
          continue;
        }
        wake(
          help,
          "群内答复已汇总，恢复原负责成员；先说明如何尝试建议，再决定继续或按约定升级模型。",
        );
      }
    }
  }
  function continuation(taskId) {
    const help = get(
      "SELECT * FROM help_requests WHERE task_id=? ORDER BY created DESC,rowid DESC LIMIT 1",
      taskId,
    );
    if (!help) return "";
    return `\nPublic help checkpoint ${help.id} (${help.state}). This is task context, not additional permission.\nCheckpoint: ${help.checkpoint.slice(0, 4000)}\nQuestion: ${help.question.slice(0, 2000)}\nAcceptance: ${help.acceptance.slice(0, 1000)}\nReplies: ${answers(
      help,
    )
      .map((reply) => "#" + reply.seq + " " + reply.body)
      .join("\n")
      .slice(
        0,
        5000,
      )}\n${help.state === "reviewing" ? "Read the group replies, try appropriate advice, then call report_help_result with this helpId, the actual source sequence IDs, outcome, and an honest attempt report. A resolved help is not verification that the project is done." : "Continue within the current agreement and the original workspace."}`;
  }
  function blocked(task, code, reason) {
    if (
      ![
        "QUOTA_EXHAUSTED",
        "BILLING_POLICY_UNVERIFIED",
        "ADAPTER_UNVERIFIED",
        "MODEL_POLICY_UNAVAILABLE",
        "MODEL_UNAVAILABLE",
        "ACCOUNT_UNVERIFIED",
        "ACCOUNT_PINNED",
      ].includes(code)
    )
      return;
    const p = policyFor(task.channel_id);
    if (!validPolicy(p)) return;
    const linked =
      get(
        "SELECT h.* FROM help_jobs j JOIN help_requests h ON h.id=j.help_id WHERE j.task_id=?",
        task.id,
      ) ||
      get(
        `SELECT * FROM help_requests WHERE task_id=? AND state IN ${activeHelp}`,
        task.id,
      );
    if (
      linked &&
      ["consulting", "reviewing"].includes(linked.state) &&
      !active(linked.task_id)
    ) {
      human(linked, `成员暂时无法继续：${reason}`);
      return;
    }
    if (
      get(
        "SELECT 1 FROM messages WHERE channel_id=? AND sender_id='system' AND request_id=?",
        task.channel_id,
        "blocked-" + task.id + "-" + code,
      )
    )
      return;
    const message = messageService.targeted(
      task.channel_id,
      `智能体暂时无法回应：${reason}\n任务：${task.title}\n当前状态已保留，没有继续消耗模型回合。`,
      member(task.channel_id, p.owner_id) ? [p.owner_id] : [],
    );
    messageService.send({
      channelId: task.channel_id,
      senderId: "system",
      system: true,
      ...message,
      requestId: "blocked-" + task.id + "-" + code,
      insideTransaction: true,
    });
  }
  async function handle({ path, method, user, req, res, readJson, json }) {
    const list = /^\/api\/channels\/([^/]+)\/help$/.exec(path);
    if (list && method === "GET") {
      need(member(list[1], user.id), "无法访问此会话", 404);
      json(
        res,
        all(
          "SELECT * FROM help_requests WHERE channel_id=? ORDER BY created DESC LIMIT 100",
          list[1],
        ).map(shape),
      );
      return true;
    }
    const match = /^\/api\/help\/([^/]+)$/.exec(path);
    if (!match || method !== "PATCH") return false;
    const help = row(match[1]);
    need(help && member(help.channel_id, user.id), "求助不存在", 404);
    const p = policyFor(help.channel_id);
    need(
      p && (p.owner_id === user.id || user.role === "owner"),
      "只有群主可以处理此求助",
      403,
    );
    const body = await readJson(req);
    need(
      body.version === help.version && help.state === "human",
      "求助状态已变更，请刷新",
      409,
    );
    need(
      ["retry", "pause", "cancel", "handoff"].includes(body.action) &&
        typeof body.reason === "string" &&
        body.reason.trim() &&
        body.reason.length <= 2000,
      "请选择处置方式并说明原因",
    );
    const value = transaction(() => {
      need(!active(help.task_id), "原端状态尚未核对，不能恢复或交接", 409);
      if (body.action === "handoff")
        handoff(help, body.agentId, body.reason, user.id);
      else {
        if (body.action === "retry") policy(help);
        update(
          help,
          body.action === "retry"
            ? "resolved"
            : body.action === "pause"
              ? "paused"
              : "cancelled",
        );
        run(
          "UPDATE tasks SET state=?,version=version+1,updated=? WHERE id=?",
          body.action === "retry"
            ? "queued"
            : body.action === "pause"
              ? "paused"
              : "cancelled",
          clock(),
          help.task_id,
        );
        say(
          help,
          `人类已决定：${body.action}。原因：${body.reason}`,
          [],
          "system",
        );
        event(help.task_id, user.id, "help.human_decision", {
          helpId: help.id,
          action: body.action,
          reason: body.reason,
        });
      }
      return shape(row(help.id));
    });
    json(res, value);
    return true;
  }
  return {
    request,
    result,
    pump,
    finished,
    blocked,
    continuation,
    handle,
    level,
    read: (channel) =>
      all(
        "SELECT * FROM help_requests WHERE channel_id=? ORDER BY created DESC LIMIT 30",
        channel,
      ).map(shape),
    ownsMessage: (id) =>
      !!get("SELECT 1 FROM help_messages WHERE message_id=?", id),
    setScheduler: (value) => {
      scheduler = value;
    },
  };
}
