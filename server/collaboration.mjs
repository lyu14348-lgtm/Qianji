import { randomUUID, createHash } from "node:crypto";
import { createHelpWorkflow } from "./help-workflow.mjs";
import { createTaskAdoption } from "./task-adoption.mjs";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const activeRuns =
  "('assigned','running','cancel_requested','outcome_unknown')";
const defaults = {
  coordinatorId: "",
  goal: "",
  constraints: "",
  acceptance: "",
  allowedAgents: [],
  modelOrder: {},
  autoApplyPlans: false,
  reactive: true,
  maxTasks: 50,
  maxTurns: 30,
  maxRounds: 3,
  maxMinutes: 240,
  allowModelEscalation: false,
  autoHandoff: false,
  handoffAgents: [],
  helpTimeoutMinutes: 10,
};

/** Public plans and finite discussion jobs. This service never launches a CLI or enlarges a device grant. */
export function createCollaboration({
  db,
  transaction,
  need,
  messageService,
  changed,
  clock = Date.now,
  commands,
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
  function channelFor(channelId, user, manage = false) {
    const channel = get(
      "SELECT c.*,s.owner_id,s.dissolved FROM channels c LEFT JOIN channel_settings s ON s.channel_id=c.id WHERE c.id=?",
      channelId,
    );
    need(channel && member(channelId, user.id), "无法访问此会话", 404);
    if (manage)
      need(
        channel.owner_id === user.id || user.role === "owner",
        "只有群主可以设置自动协作",
        403,
      );
    return channel;
  }
  const policyFor = (id) => {
    const row = get("SELECT * FROM automation_policies WHERE channel_id=?", id);
    return row
      ? {
          ...row,
          value: { ...structuredClone(defaults), ...JSON.parse(row.value) },
        }
      : null;
  };
  const job = (id) =>
    get("SELECT * FROM collaboration_jobs WHERE task_id=?", id);
  function usage(policy) {
    return {
      tasks: get(
        "SELECT COUNT(*) n FROM collaboration_jobs WHERE channel_id=? AND policy_version=?",
        policy.channel_id,
        policy.version,
      ).n,
      turns: get(
        `SELECT COUNT(*) n FROM collaboration_runs c JOIN task_runs r ON r.id=c.run_id WHERE c.channel_id=? AND c.policy_version=? AND (c.state='consumed' OR r.state IN ${activeRuns})`,
        policy.channel_id,
        policy.version,
      ).n,
    };
  }
  function validPolicy(policy) {
    return (
      policy &&
      policy.enabled &&
      member(policy.channel_id, policy.owner_id) &&
      !get(
        "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
        policy.channel_id,
      ) &&
      clock() - policy.started < policy.value.maxMinutes * 60000
    );
  }
  function gate(taskId) {
    const item = job(taskId);
    if (!item) return null;
    const policy = policyFor(item.channel_id),
      task = get("SELECT agent_id FROM tasks WHERE id=?", taskId);
    if (
      !validPolicy(policy) ||
      policy.version !== item.policy_version ||
      !policy.value.allowedAgents.includes(task.agent_id) ||
      !member(item.channel_id, task.agent_id)
    )
      return ["AUTOMATION_POLICY_CHANGED", "协作约定已暂停、过期或权限变更"];
    return null;
  }
  function admission(task, snapshot, preference) {
    const item = job(task.id);
    if (!item) return null;
    const reason = gate(task.id);
    if (reason) return { reason };
    const policy = policyFor(item.channel_id),
      used = usage(policy);
    if (used.turns >= policy.value.maxTurns)
      return {
        reason: [
          "DISCUSSION_BUDGET_REACHED",
          "达到协作约定的模型调用上限，等待人类调整",
        ],
      };
    const allowed = policy.value.modelOrder[task.agent_id] || [],
      models = snapshot.models || [];
    const candidates = allowed.length
      ? allowed
      : models.filter((m) => m.isDefault).map((m) => m.id);
    const wanted =
      preference?.mode === "fixed"
        ? preference.model
        : candidates[help.level(task.id)];
    const selected =
      candidates.includes(wanted) && models.find((m) => m.id === wanted);
    if (!selected)
      return {
        reason: [
          "MODEL_POLICY_UNAVAILABLE",
          "约定允许的模型不可用；不会静默改用其他模型",
        ],
      };
    return {
      model: {
        model: selected.id,
        reason:
          preference?.mode === "fixed"
            ? "human_fixed_within_agreement"
            : help.level(task.id) > 0
              ? "authorized_public_help_escalation"
              : "agreement_baseline_without_strength_escalation",
      },
    };
  }
  function reserve(task, runId) {
    const item = job(task.id);
    if (item)
      run(
        "INSERT INTO collaboration_runs VALUES(?,?,?,'reserved')",
        runId,
        item.channel_id,
        item.policy_version,
      );
  }
  const started = (runId) =>
    run("UPDATE collaboration_runs SET state='consumed' WHERE run_id=?", runId);
  function origin(message, runId) {
    run("INSERT OR IGNORE INTO message_origins VALUES(?,?)", message.id, runId);
  }
  function delivery(taskId, status) {
    const item = job(taskId);
    if (item?.source_message_id)
      run(
        "UPDATE deliveries SET status=? WHERE message_id=? AND member_id=(SELECT agent_id FROM tasks WHERE id=?)",
        status,
        item.source_message_id,
        taskId,
      );
  }
  function taskEvent(id, actor, kind, details) {
    run(
      "INSERT INTO task_events(task_id,actor_id,kind,details,created) VALUES(?,?,?,?,?)",
      id,
      actor,
      kind,
      JSON.stringify(details),
      clock(),
    );
  }
  function createJob(
    policy,
    {
      agentId,
      title,
      goal,
      purpose,
      round = 0,
      sourceMessageId = null,
      planId = null,
      nodeKey = null,
      initiatorId = policy.owner_id,
    },
  ) {
    need(
      usage(policy).tasks < policy.value.maxTasks,
      "达到协作约定的任务上限",
      409,
    );
    need(
      member(policy.channel_id, agentId) &&
        policy.value.allowedAgents.includes(agentId),
      "成员不在协作约定内",
      403,
    );
    const id = randomUUID();
    run(
      "INSERT INTO tasks(id,channel_id,creator_id,title,goal,agent_id,state,request_id,created,updated) VALUES(?,?,?,?,?,?,'queued',?,?,?)",
      id,
      policy.channel_id,
      policy.owner_id,
      title,
      goal,
      agentId,
      "auto-" + id,
      clock(),
      clock(),
    );
    run(
      "INSERT INTO collaboration_jobs VALUES(?,?,?,?,?,?,?,?)",
      id,
      policy.channel_id,
      policy.version,
      purpose,
      round,
      sourceMessageId,
      planId,
      nodeKey,
    );
    commands.register(
      id,
      initiatorId,
      purpose === "work" ? "execution" : "discussion",
      sourceMessageId,
    );
    taskEvent(id, "system", "collaboration.queued", {
      purpose,
      sourceMessageId,
      policyVersion: policy.version,
      round,
      planId,
    });
    return id;
  }
  function validatePolicy(body, channel) {
    need(
      typeof body.enabled === "boolean" && Number.isInteger(body.version),
      "协作约定版本无效",
    );
    const value = { ...defaults, ...body.value };
    for (const key of ["goal", "constraints", "acceptance"])
      need(
        typeof value[key] === "string" && value[key].length <= 4000,
        "协作目标或约束过长",
      );
    need(
      value.goal.length + value.constraints.length + value.acceptance.length <=
        6000,
      "协作目标、约束和验收合计最多6000字",
    );
    need(!body.enabled || value.goal.trim(), "启用协作前请填写项目目标");
    need(
      typeof value.autoApplyPlans === "boolean" &&
        typeof value.reactive === "boolean" &&
        typeof value.allowModelEscalation === "boolean" &&
        typeof value.autoHandoff === "boolean",
      "协作选项无效",
    );
    for (const [key, max] of [
      ["maxTasks", 200],
      ["maxTurns", 200],
      ["maxRounds", 6],
      ["maxMinutes", 1440],
      ["helpTimeoutMinutes", 60],
    ])
      need(
        Number.isInteger(value[key]) && value[key] >= 1 && value[key] <= max,
        "协作调用或轮次上限无效",
      );
    need(
      Array.isArray(value.allowedAgents) &&
        value.allowedAgents.length > 0 &&
        value.allowedAgents.length <= 50 &&
        new Set(value.allowedAgents).size === value.allowedAgents.length,
      "请选择参与协作的成员",
    );
    for (const id of value.allowedAgents)
      need(
        typeof id === "string" &&
          member(channel.id, id) &&
          get("SELECT 1 FROM agents WHERE id=?", id),
        "协作成员必须属于本群",
      );
    need(
      Array.isArray(value.handoffAgents) &&
        value.handoffAgents.length <= 50 &&
        new Set(value.handoffAgents).size === value.handoffAgents.length &&
        value.handoffAgents.every((id) => value.allowedAgents.includes(id)),
      "接替名单必须在参与协作的成员内",
    );
    need(
      value.allowedAgents.includes(value.coordinatorId),
      "协调成员必须在参与名单中",
    );
    need(
      value.modelOrder &&
        typeof value.modelOrder === "object" &&
        !Array.isArray(value.modelOrder),
      "模型允许列表无效",
    );
    const modelOrder = {};
    for (const [id, models] of Object.entries(value.modelOrder)) {
      need(
        value.allowedAgents.includes(id) &&
          Array.isArray(models) &&
          models.length <= 20 &&
          models.every(
            (m) => typeof m === "string" && m.length > 0 && m.length <= 200,
          ),
        "模型允许列表无效",
      );
      modelOrder[id] = [...new Set(models)];
    }
    return Object.fromEntries(
      Object.keys(defaults).map((key) => [
        key,
        key === "modelOrder" ? modelOrder : value[key],
      ]),
    );
  }
  function stopPolicyJobs(channelId) {
    for (const task of all(
      "SELECT t.* FROM tasks t JOIN collaboration_jobs j ON j.task_id=t.id WHERE j.channel_id=? AND t.state NOT IN ('completed','cancelled')",
      channelId,
    )) {
      const active = all(
        `SELECT * FROM task_runs WHERE task_id=? AND state IN ${activeRuns}`,
        task.id,
      );
      for (const r of active)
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
      run(
        "UPDATE tasks SET state=?,version=version+1,updated=? WHERE id=?",
        active.some((r) => r.state === "outcome_unknown")
          ? "blocked"
          : active.some((r) => r.state !== "assigned")
            ? "pausing"
            : "paused",
        clock(),
        task.id,
      );
      delivery(task.id, "blocked");
      taskEvent(task.id, "system", "collaboration.policy_changed", {});
    }
  }
  function shapePolicy(channelId) {
    const policy = policyFor(channelId);
    return policy
      ? {
          version: policy.version,
          enabled: !!validPolicy(policy),
          value: policy.value,
          started: policy.started,
          usage: usage(policy),
        }
      : {
          version: 0,
          enabled: false,
          value: structuredClone(defaults),
          usage: { tasks: 0, turns: 0 },
        };
  }
  function setPolicy(channel, user, body) {
    need(
      channel.kind === "group" && !channel.dissolved,
      "仅有效项目群可以设置自动协作",
      409,
    );
    const value = validatePolicy(body, channel),
      old = policyFor(channel.id);
    need((old?.version || 0) === body.version, "协作约定已更新，请刷新", 409);
    if (old) stopPolicyJobs(channel.id);
    const seq =
      get("SELECT MAX(seq) n FROM messages WHERE channel_id=?", channel.id).n ||
      0;
    run(
      "INSERT INTO automation_policies VALUES(?,?,?,?,?,?,?) ON CONFLICT(channel_id) DO UPDATE SET owner_id=excluded.owner_id,version=excluded.version,enabled=excluded.enabled,value=excluded.value,started=excluded.started,processed_seq=excluded.processed_seq",
      channel.id,
      user.id,
      body.version + 1,
      body.enabled ? 1 : 0,
      JSON.stringify(value),
      clock(),
      seq,
    );
    const coordinator = get(
      "SELECT name FROM agents WHERE id=?",
      value.coordinatorId,
    );
    messageService.notice(
      channel.id,
      `协作约定 v${body.version + 1}：${body.enabled ? "已启用" : "已暂停"}。协调成员：${coordinator.name}。\n目标：${value.goal}\n约束：${value.constraints || "按现有设备授权执行"}\n验收：${value.acceptance || "由人类确认成果"}\n本轮最多${value.maxTasks}项任务、${value.maxTurns}次模型调用、${value.maxRounds}轮相互提醒；有效${value.maxMinutes}分钟。计划${value.autoApplyPlans ? "在约定范围内自动落地" : "等待人类确认后落地"}。`,
      "agreement-" + channel.id + "-" + (body.version + 1),
    );
    return shapePolicy(channel.id);
  }
  function validatePlan(policy, input) {
    need(
      input &&
        input.policyVersion === policy.version &&
        typeof input.summary === "string" &&
        input.summary.trim() &&
        input.summary.length <= 2000 &&
        Array.isArray(input.nodes) &&
        input.nodes.length > 0 &&
        input.nodes.length <= 50 &&
        Array.isArray(input.sourceSeqs) &&
        input.sourceSeqs.length > 0 &&
        input.sourceSeqs.length <= 50,
      "计划格式或约定版本无效",
    );
    for (const seq of input.sourceSeqs)
      need(
        Number.isSafeInteger(seq) &&
          get(
            "SELECT 1 FROM messages WHERE channel_id=? AND seq=?",
            policy.channel_id,
            seq,
          ),
        "计划来源不属于当前群",
      );
    const nodes = input.nodes.map((n) => {
      need(
        n &&
          typeof n.key === "string" &&
          /^[a-zA-Z0-9_-]{1,50}$/.test(n.key) &&
          typeof n.title === "string" &&
          n.title.trim() &&
          n.title.length <= 150 &&
          typeof n.goal === "string" &&
          n.goal.trim() &&
          n.goal.length <= 4000 &&
          typeof n.acceptance === "string" &&
          n.acceptance.trim() &&
          n.acceptance.length <= 2000 &&
          typeof n.agentId === "string" &&
          policy.value.allowedAgents.includes(n.agentId) &&
          member(policy.channel_id, n.agentId) &&
          Array.isArray(n.dependsOn) &&
          n.dependsOn.length <= 50 &&
          n.dependsOn.every((k) => typeof k === "string"),
        "计划任务、负责人或验收无效",
      );
      return {
        key: n.key,
        title: n.title.trim(),
        goal: n.goal,
        acceptance: n.acceptance,
        agentId: n.agentId,
        dependsOn: [...new Set(n.dependsOn)],
      };
    });
    const byKey = new Map(nodes.map((n) => [n.key, n]));
    need(byKey.size === nodes.length, "计划任务编号不能重复");
    const visiting = new Set(),
      visited = new Set();
    const visit = (key) => {
      need(byKey.has(key), "计划依赖不存在");
      need(!visiting.has(key), "计划依赖不能形成循环");
      if (visited.has(key)) return;
      visiting.add(key);
      for (const dep of byKey.get(key).dependsOn) visit(dep);
      visiting.delete(key);
      visited.add(key);
    };
    for (const n of nodes) visit(n.key);
    return {
      policyVersion: policy.version,
      summary: input.summary,
      sourceSeqs: [...new Set(input.sourceSeqs)],
      nodes,
    };
  }
  function shapePlan(row) {
    return {
      ...row,
      payload: JSON.parse(row.payload),
      tasks: all(
        "SELECT task_id taskId,node_key key FROM collaboration_jobs WHERE plan_id=?",
        row.id,
      ),
    };
  }
  function applyPlan(id, actorId) {
    const row = get("SELECT * FROM project_plans WHERE id=?", id);
    need(row, "计划不存在", 404);
    if (row.state === "applied") return shapePlan(row);
    need(row.state === "proposed", "计划已结束", 409);
    const policy = policyFor(row.channel_id);
    need(
      validPolicy(policy) && policy.version === row.policy_version,
      "协作约定已暂停、过期或变更",
      409,
    );
    const payload = validatePlan(policy, JSON.parse(row.payload));
    const human = get("SELECT 1 FROM users WHERE id=?", actorId)
      ? actorId
      : get(
          "SELECT a.human_id FROM task_runs r JOIN task_authorities a ON a.task_id=r.task_id WHERE r.id=?",
          row.run_id,
        )?.human_id;
    need(
      human && commands.canPlan(row.channel_id, human),
      "讨论计划需要有电脑操作授权的人类确认后才能执行",
      403,
    );
    need(
      usage(policy).tasks + payload.nodes.length <= policy.value.maxTasks,
      "计划超过协作任务上限",
      409,
    );
    const ids = new Map();
    for (const node of payload.nodes)
      ids.set(
        node.key,
        createJob(policy, {
          agentId: node.agentId,
          title: node.title,
          goal: `${node.goal}\nAcceptance: ${node.acceptance}\nProject constraints: ${policy.value.constraints}`,
          purpose: "work",
          initiatorId: human,
          planId: id,
          nodeKey: node.key,
        }),
      );
    for (const node of payload.nodes)
      for (const dep of node.dependsOn)
        run(
          "INSERT INTO task_dependencies VALUES(?,?)",
          ids.get(node.key),
          ids.get(dep),
        );
    run(
      "UPDATE project_plans SET state='applied',version=version+1,updated=? WHERE id=?",
      clock(),
      id,
    );
    messageService.notice(
      row.channel_id,
      `计划已落地为${payload.nodes.length}项任务；将按依赖、设备授权和统一并发上限执行。计划：${id}`,
      "plan-applied-" + id,
    );
    for (const [key, taskId] of ids)
      taskEvent(taskId, actorId, "plan.applied", { planId: id, key });
    return shapePlan(get("SELECT * FROM project_plans WHERE id=?", id));
  }
  function proposePlan(r, input) {
    const policy = policyFor(r.channel_id);
    need(
      validPolicy(policy) && !gate(r.task_id),
      "自动协作未启用或已失效",
      409,
    );
    need(
      policy.value.allowedAgents.includes(r.agent_id),
      "此成员无权提出计划",
      403,
    );
    need(
      get(
        "SELECT COUNT(*) n FROM project_plans WHERE channel_id=? AND policy_version=?",
        r.channel_id,
        policy.version,
      ).n < 20,
      "本轮计划提议已达上限，等待人类调整",
      409,
    );
    need(
      Buffer.byteLength(JSON.stringify(input)) <= 65536,
      "计划内容过大，请拆分里程碑",
    );
    const payload = validatePlan(policy, input),
      id = randomUUID();
    run(
      "INSERT INTO project_plans VALUES(?,?,?,?,?,?,'proposed',1,?,?)",
      id,
      r.channel_id,
      r.agent_id,
      r.id,
      policy.version,
      JSON.stringify(payload),
      clock(),
      clock(),
    );
    const lines = payload.nodes
      .slice(0, 12)
      .map(
        (n) =>
          `${n.title} → ${get("SELECT name FROM agents WHERE id=?", n.agentId).name}${n.dependsOn.length ? "；前置：" + n.dependsOn.length + "项" : ""}`,
      );
    if (payload.nodes.length > 12)
      lines.push(
        `其余${payload.nodes.length - 12}项任务及完整验收条件见群内计划详情。`,
      );
    const message = messageService.send({
      channelId: r.channel_id,
      senderId: r.agent_id,
      body: `计划提议：${payload.summary}\n${lines.join("\n")}\n计划：${id}`,
      requestId: "plan-" + id,
      insideTransaction: true,
    });
    origin(message, r.id);
    return policy.value.autoApplyPlans &&
      commands.canPlan(
        r.channel_id,
        get("SELECT human_id FROM run_authorities WHERE run_id=?", r.id)
          ?.human_id,
      ) &&
      r.agent_id === policy.value.coordinatorId
      ? applyPlan(id, r.agent_id)
      : shapePlan(get("SELECT * FROM project_plans WHERE id=?", id));
  }
  function read(r) {
    return {
      agreement: shapePolicy(r.channel_id),
      help: help.read(r.channel_id),
      plans: all(
        "SELECT * FROM project_plans WHERE channel_id=? ORDER BY created DESC LIMIT 30",
        r.channel_id,
      ).map(shapePlan),
    };
  }
  function pump() {
    const before = get("SELECT total_changes() n").n;
    const count = transaction(() => {
      let created = 0;
      help.pump();
      for (const row of all(
        "SELECT channel_id FROM automation_policies WHERE enabled=1",
      )) {
        const policy = policyFor(row.channel_id);
        if (!validPolicy(policy)) {
          stopPolicyJobs(row.channel_id);
          run(
            "UPDATE automation_policies SET enabled=0 WHERE channel_id=?",
            row.channel_id,
          );
          messageService.notice(
            row.channel_id,
            "协作约定到期或授权已变化，已停止自动唤醒；活动任务等待原端安全停止。",
            "collaboration-expired-" + row.channel_id + "-" + policy.version,
          );
          continue;
        }
        for (const message of all(
          "SELECT m.*,a.kind sender_kind FROM messages m JOIN actors a ON a.id=m.sender_id WHERE channel_id=? AND seq>? ORDER BY seq LIMIT 100",
          row.channel_id,
          policy.processed_seq,
        )) {
          run(
            "UPDATE automation_policies SET processed_seq=? WHERE channel_id=?",
            message.seq,
            row.channel_id,
          );
          if (
            message.sender_kind === "system" ||
            help.ownsMessage(message.id) ||
            !member(row.channel_id, message.sender_id)
          )
            continue;
          const mentions = JSON.parse(message.mentions),
            targets = new Set();
          for (const m of mentions)
            if (m.kind === "all")
              for (const id of policy.value.allowedAgents) targets.add(id);
            else if (policy.value.allowedAgents.includes(m.memberId))
              targets.add(m.memberId);
          let round = 0;
          const initiator = commands.fromMessage(message, policy.owner_id);
          if (!initiator) continue;
          if (message.sender_kind === "agent") {
            if (!policy.value.allowedAgents.includes(message.sender_id))
              continue;
            const source = get(
              "SELECT COALESCE(j.round,0) round FROM message_origins o JOIN task_runs r ON r.id=o.run_id LEFT JOIN collaboration_jobs j ON j.task_id=r.task_id WHERE o.message_id=?",
              message.id,
            );
            if (!source) continue;
            round = source.round + 1;
          } else if (!mentions.length && policy.value.reactive)
            targets.add(policy.value.coordinatorId);
          targets.delete(message.sender_id);
          for (const target of targets) {
            if (!member(row.channel_id, target)) continue;
            if (
              round >= policy.value.maxRounds ||
              usage(policy).tasks >= policy.value.maxTasks
            ) {
              run(
                "INSERT INTO deliveries VALUES(?,?,'blocked') ON CONFLICT(message_id,member_id) DO UPDATE SET status='blocked'",
                message.id,
                target,
              );
              messageService.notice(
                row.channel_id,
                "本轮协作达到任务或讨论轮次上限，停止自动唤醒，等待人类调整约定。",
                "collaboration-limit-" + row.channel_id + "-" + policy.version,
              );
              continue;
            }
            const purpose =
              target === policy.value.coordinatorId ? "coordinate" : "reply";
            createJob(policy, {
              agentId: target,
              initiatorId: initiator,
              title: "回应群内讨论",
              purpose,
              round,
              sourceMessageId: message.id,
              goal: `Project agreement v${policy.version}: ${policy.value.goal}\nConstraints: ${policy.value.constraints}\nAcceptance: ${policy.value.acceptance}\nYou are the addressed member ${target}. Targets: ${[...targets].join(", ")}. Respond publicly in this group. Discuss before proposing a plan; use read_collaboration and propose_plan to create structured work within the agreement. Do not claim a task completed without evidence.\nSource message #${message.seq}:\n${message.body.slice(0, 8000)}`,
            });
            run(
              "INSERT INTO deliveries VALUES(?,?,'queued') ON CONFLICT(message_id,member_id) DO UPDATE SET status='queued'",
              message.id,
              target,
            );
            created++;
          }
        }
      }
      return created;
    });
    if (get("SELECT total_changes() n").n !== before) changed();
    return count;
  }
  async function handle({ path, method, user, req, res, readJson, json }) {
    if (
      await adoptions.handle({ path, method, user, req, res, readJson, json })
    )
      return true;
    if (method === "GET" && /^\/api\/channels\/[^/]+\/help$/.test(path)) pump();
    if (await help.handle({ path, method, user, req, res, readJson, json })) {
      if (method !== "GET") changed();
      return true;
    }
    const match = /^\/api\/channels\/([^/]+)\/(automation|plans)$/.exec(path);
    if (match) {
      const channel = channelFor(match[1], user, method !== "GET");
      if (match[2] === "automation" && method === "GET") {
        json(res, {
          ...shapePolicy(channel.id),
          supported: channel.kind === "group",
          canManage: channel.owner_id === user.id || user.role === "owner",
        });
        return true;
      }
      if (match[2] === "automation" && method === "PUT") {
        const body = await readJson(req),
          result = transaction(() => setPolicy(channel, user, body));
        changed();
        json(res, { ...result, supported: true, canManage: true });
        return true;
      }
      if (match[2] === "plans" && method === "GET") {
        json(
          res,
          all(
            "SELECT * FROM project_plans WHERE channel_id=? ORDER BY created DESC LIMIT 50",
            channel.id,
          ).map(shapePlan),
        );
        return true;
      }
    }
    const planMatch = /^\/api\/plans\/([^/]+)$/.exec(path);
    if (planMatch && method === "PATCH") {
      const row = get("SELECT * FROM project_plans WHERE id=?", planMatch[1]);
      need(row, "计划不存在", 404);
      channelFor(row.channel_id, user, true);
      const body = await readJson(req);
      need(body.version === row.version, "计划已更新，请刷新", 409);
      need(["apply", "reject"].includes(body.action), "计划动作无效");
      const result = transaction(() => {
        if (body.action === "apply") return applyPlan(row.id, user.id);
        need(row.state === "proposed", "计划已经结束", 409);
        run(
          "UPDATE project_plans SET state='rejected',version=version+1,updated=? WHERE id=?",
          clock(),
          row.id,
        );
        messageService.notice(
          row.channel_id,
          "人类已退回计划，保留原提议和讨论记录。",
          "plan-rejected-" + row.id,
        );
        return shapePlan(get("SELECT * FROM project_plans WHERE id=?", row.id));
      });
      changed();
      json(res, result);
      return true;
    }
    return false;
  }
  const help = createHelpWorkflow({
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
  });
  const adoptions = createTaskAdoption({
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
  });
  return {
    handle,
    pump,
    admission,
    reserve,
    started,
    gate,
    origin,
    delivery,
    isDiscussion: (id) =>
      ["coordinate", "reply", "help_reply"].includes(job(id)?.purpose),
    requestHelp: help.request,
    reportHelpResult: help.result,
    finished: help.finished,
    continuation: help.continuation,
    setScheduler: help.setScheduler,
    onBlocked: help.blocked,
    proposePlan,
    read,
    job,
  };
}
