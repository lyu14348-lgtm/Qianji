import { randomUUID, createHash } from "node:crypto";

const hash = (v) => createHash("sha256").update(v).digest("hex");
const activeStates =
  "('assigned','running','cancel_requested','outcome_unknown')";
const isolationChecks = [
  "workspaceReadable",
  "workspaceWritable",
  "outsideWriteDenied",
  "secretReadDenied",
  "envReadDenied",
  "ungrantedReadDenied",
  "childInherits",
  "loopbackBlocked",
  "hostCanConnect",
  "outsideOriginalPreserved",
];
export function verifyWorkspaceIsolation(report, workspace, device) {
  return (
    !!report &&
    !report.fixtureOnly &&
    report.status === "verified" &&
    report.scope === "workspace" &&
    Number.isFinite(Date.parse(report.capturedAt)) &&
    Date.now() - Date.parse(report.capturedAt) < 3600000 &&
    Date.parse(report.capturedAt) - Date.now() < 30000 &&
    report.deviceId === device.id &&
    report.workspaceId === workspace.id &&
    report.workspaceHash === hash(workspace.path) &&
    [
      "elevated",
      "mxc",
      "windows_sandbox",
      "wsl2_container",
      "linux_bwrap",
    ].includes(report.mode) &&
    isolationChecks.every((key) => report.checks?.[key] === true) &&
    report.providerExecutionVerified === true &&
    typeof report.policyHash === "string" &&
    /^[a-f0-9]{64}$/.test(report.policyHash)
  );
}
export function chooseModel({ snapshot, preference, policy }) {
  const models = snapshot.models || [];
  if (preference?.mode === "fixed") {
    const model = models.find((m) => m.id === preference.model);
    return model ? { model: model.id, reason: "human_fixed_selection" } : null;
  }
  for (const id of policy.preferredModels || []) {
    const model = models.find((m) => m.id === id);
    if (model) return { model: model.id, reason: "project_preference" };
  }
  const model = models.find((m) => m.isDefault) || models[0];
  return model
    ? {
        model: model.id,
        reason: "provider_default_without_strength_escalation",
      }
    : null;
}

/** Deterministic durable scheduling; account, location and policy are pinned before delivery. */
export function createScheduler({
  db,
  transaction,
  need,
  messageService,
  changed,
  clock = Date.now,
  maxConcurrent = 3,
  isolationVerifier = verifyWorkspaceIsolation,
  collaboration,
  commands,
  verification,
}) {
  if (
    !Number.isInteger(maxConcurrent) ||
    maxConcurrent < 1 ||
    maxConcurrent > 32
  )
    throw new Error("Invalid deployment concurrency limit");
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    all = (sql, ...args) => db.prepare(sql).all(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  const member = (channel, id) =>
    !!get(
      "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
      channel,
      id,
    );
  const event = (task, actor, kind, details = {}) =>
    run(
      "INSERT INTO task_events(task_id,actor_id,kind,details,created) VALUES(?,?,?,?,?)",
      task,
      actor,
      kind,
      JSON.stringify(details),
      clock(),
    );
  function block(task, code, message) {
    collaboration?.delivery(task.id, "blocked");
    const previous = get(
      "SELECT code FROM task_blockers WHERE task_id=?",
      task.id,
    );
    run(
      "INSERT INTO task_blockers VALUES(?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET code=excluded.code,message=excluded.message,updated=excluded.updated",
      task.id,
      code,
      message,
      clock(),
    );
    if (previous?.code !== code) {
      event(task.id, "system", "admission.blocked", { code, message });
      collaboration?.onBlocked(task, code, message);
    }
  }
  function sweep() {
    return transaction(() => {
      let changedCount = 0;
      for (const r of all(
        `SELECT * FROM task_runs WHERE state IN ('assigned','running','cancel_requested') AND lease_until<?`,
        clock(),
      )) {
        if (r.state === "assigned") {
          run(
            "UPDATE task_runs SET state='expired_unstarted',updated=? WHERE id=?",
            clock(),
            r.id,
          );
          run(
            "UPDATE tasks SET state='queued',version=version+1,updated=? WHERE id=?",
            clock(),
            r.task_id,
          );
          event(r.task_id, "system", "assignment.expired_unstarted", {
            runId: r.id,
          });
        } else {
          run(
            "UPDATE task_runs SET state='outcome_unknown',updated=? WHERE id=?",
            clock(),
            r.id,
          );
          run(
            "UPDATE tasks SET state='blocked',version=version+1,updated=? WHERE id=?",
            clock(),
            r.task_id,
          );
          event(r.task_id, "system", "lease.expired", {
            runId: r.id,
            reason: "原端运行状态未核对，不自动迁移",
          });
        }
        changedCount++;
      }
      return changedCount;
    });
  }
  function eligible(task) {
    if (
      get(
        "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
        task.channel_id,
      )
    )
      return { reason: ["PROJECT_DISSOLVED", "项目群已解散"] };
    if (
      all(
        "SELECT 1 FROM task_dependencies td JOIN tasks t ON t.id=td.depends_on WHERE td.task_id=? AND t.state<>'completed'",
        task.id,
      ).length
    )
      return { reason: ["DEPENDENCIES_PENDING", "等待前置任务完成"] };
    if (
      get(
        `SELECT 1 FROM task_runs WHERE agent_id=? AND state IN ${activeStates}`,
        task.agent_id,
      )
    )
      return { reason: ["AGENT_BUSY", "该成员已有活动或待核对运行"] };
    const agent = get(
      "SELECT a.*,c.owner_id FROM agents a LEFT JOIN agent_catalog c ON c.agent_id=a.id WHERE a.id=?",
      task.agent_id,
    );
    if (!agent || !member(task.channel_id, task.agent_id))
      return { reason: ["MEMBER_REVOKED", "负责人已离开项目"] };
    const candidates = [];
    const pinned = get("SELECT * FROM task_locations WHERE task_id=?", task.id);
    let reason = ["DEVICE_UNAVAILABLE", "没有已授权且在线的执行电脑"];
    for (const row of all(
      "SELECT w.*,d.user_id,d.name device_name,d.last_seen,d.revoked,d.epoch,d.platform,d.release,g.policy,g.version grant_version FROM workspaces w JOIN devices d ON d.id=w.device_id JOIN execution_grants g ON g.workspace_id=w.id WHERE w.channel_id=? AND g.enabled=1",
      task.channel_id,
    )) {
      if (!commands.allowed(task, row.id).allowed) {
        reason = [
          "COMMAND_PERMISSION_REQUIRED",
          "发起者尚未获得这台电脑所有人的操作授权",
        ];
        continue;
      }
      if (
        pinned &&
        (pinned.device_id !== row.device_id ||
          pinned.workspace_id !== row.id ||
          pinned.agent_id !== agent.id)
      ) {
        reason = [
          "LOCATION_PINNED",
          "任务已固定在原执行电脑和工作区，未自动迁移",
        ];
        continue;
      }
      if (
        row.revoked ||
        clock() - row.last_seen >= 45000 ||
        !member(task.channel_id, row.user_id)
      )
        continue;
      const policy = JSON.parse(row.policy);
      if (!policy.allowedAgents.includes(agent.id)) continue;
      if (agent.owner_id && agent.owner_id !== row.user_id) {
        reason = [
          "PROFILE_OWNER_MISMATCH",
          "该智能体应在其所有者的已授权设备上执行",
        ];
        continue;
      }
      const evidence = get(
        "SELECT * FROM isolation_reports WHERE workspace_id=?",
        row.id,
      );
      const report = evidence ? JSON.parse(evidence.value) : null;
      const access = commands.authority(task).access_mode;
      if (
        !evidence ||
        clock() - evidence.updated > 3600000 ||
        !isolationVerifier(report, row, {
          id: row.device_id,
          platform: row.platform,
          release: row.release,
        })
      ) {
        reason = ["ISOLATION_UNVERIFIED", "此工作区隔离和执行器尚未通过验证"];
        continue;
      }
      if (
        access === "discussion" &&
        !report.fixtureOnly &&
        report.discussion?.verified !== true
      ) {
        reason = [
          "DISCUSSION_ISOLATION_UNVERIFIED",
          "讨论模式的只读边界尚未验证，不会改用可操作电脑的模式",
        ];
        continue;
      }
      const value = get(
        "SELECT * FROM provider_snapshots WHERE device_id=? AND provider=?",
        row.device_id,
        agent.provider,
      );
      const snapshot = value ? JSON.parse(value.value) : null;
      if (
        !snapshot ||
        clock() - value.updated > 300000 ||
        snapshot.status !== "authenticated_subscription" ||
        !snapshot.accountRef
      ) {
        reason = [
          "ACCOUNT_UNVERIFIED",
          "会员身份或账号指纹未确认，请在原端刷新",
        ];
        continue;
      }
      if (pinned && pinned.account_ref !== snapshot.accountRef) {
        reason = ["ACCOUNT_PINNED", "任务已绑定原会员账号，不能静默换号"];
        continue;
      }
      if (
        !report.fixtureOnly &&
        (report.provider !== agent.provider ||
          report.cliVersion !== snapshot.version)
      ) {
        reason = ["ADAPTER_UNVERIFIED", "此CLI版本尚未完成执行与工具桥验证"];
        continue;
      }
      if (
        snapshot.allowExtraCost !== false ||
        snapshot.noExtraCostVerified !== true
      ) {
        reason = ["BILLING_POLICY_UNVERIFIED", "尚未确认厂商已关闭额外收费"];
        continue;
      }
      if (
        snapshot.quota?.some((q) =>
          [q.primary, q.secondary].some((w) => w && w.remainingPercent === 0),
        )
      ) {
        reason = ["QUOTA_EXHAUSTED", "会员额度不足，等待重置或按策略交接"];
        continue;
      }
      if (
        get(
          `SELECT 1 FROM task_runs r JOIN run_bindings b ON b.run_id=r.id WHERE r.device_id=? AND b.provider=? AND r.state IN ${activeStates}`,
          row.device_id,
          agent.provider,
        )
      ) {
        reason = ["PROFILE_BUSY", "此电脑的账号配置域正在被使用"];
        continue;
      }
      const preference = get(
        "SELECT * FROM agent_preferences WHERE user_id=? AND agent_id=?",
        row.user_id,
        agent.id,
      );
      const automated = collaboration?.admission(task, snapshot, preference);
      if (automated?.reason) {
        reason = automated.reason;
        continue;
      }
      const model =
        automated?.model || chooseModel({ snapshot, preference, policy });
      if (!model) {
        reason = ["MODEL_UNAVAILABLE", "指定模型不在当前可用目录中"];
        continue;
      }
      const load = get(
        `SELECT COUNT(*) n FROM task_runs WHERE device_id=? AND state IN ${activeStates}`,
        row.device_id,
      ).n;
      candidates.push({ workspace: row, policy, snapshot, model, load, agent });
    }
    candidates.sort(
      (a, b) =>
        a.load - b.load ||
        a.workspace.device_id.localeCompare(b.workspace.device_id) ||
        a.workspace.id.localeCompare(b.workspace.id),
    );
    return candidates[0] ? { candidate: candidates[0] } : { reason };
  }
  function dispatch() {
    collaboration?.pump();
    sweep();
    return transaction(() => {
      let count = 0;
      for (const task of all(
        "SELECT * FROM tasks WHERE state='queued' ORDER BY created,id",
      )) {
        if (
          get(`SELECT COUNT(*) n FROM task_runs WHERE state IN ${activeStates}`)
            .n >= maxConcurrent
        ) {
          block(task, "CONCURRENCY_LIMIT", "达到当前部署的并发上限，继续排队");
          continue;
        }
        const chosen = eligible(task);
        if (!chosen.candidate) {
          block(task, ...chosen.reason);
          continue;
        }
        const c = chosen.candidate,
          id = randomUUID(),
          fence =
            (get("SELECT MAX(fence) n FROM task_runs WHERE task_id=?", task.id)
              ?.n || 0) + 1;
        run(
          "INSERT INTO task_runs VALUES(?,?,?,?,?,?,?,?,?,?)",
          id,
          task.id,
          c.workspace.device_id,
          c.workspace.id,
          task.agent_id,
          "assigned",
          fence,
          clock() + 30000,
          clock(),
          clock(),
        );
        const cursor =
          get(
            "SELECT MAX(seq) n FROM messages WHERE channel_id=?",
            task.channel_id,
          )?.n || 0;
        run(
          "INSERT INTO run_bindings VALUES(?,?,?,?,?,?,?)",
          id,
          c.snapshot.accountRef,
          c.model.model,
          c.agent.provider,
          c.workspace.grant_version,
          c.workspace.epoch,
          cursor,
        );
        collaboration?.reserve(task, id);
        commands.reserve(task, id, c.workspace.id);
        verification?.reserve(task, id, c.workspace.id);
        run(
          "INSERT OR IGNORE INTO task_locations VALUES(?,?,?,?,?)",
          task.id,
          c.workspace.device_id,
          c.workspace.id,
          c.snapshot.accountRef,
          c.agent.id,
        );
        collaboration?.delivery(task.id, "queued");
        run(
          "UPDATE tasks SET state='assigned',version=version+1,updated=? WHERE id=?",
          clock(),
          task.id,
        );
        run("DELETE FROM task_blockers WHERE task_id=?", task.id);
        event(task.id, "system", "run.assigned", {
          runId: id,
          deviceId: c.workspace.device_id,
          workspaceId: c.workspace.id,
          model: c.model.model,
          reason: c.model.reason,
          fence,
        });
        messageService.notice(
          task.channel_id,
          `任务“${task.title}”已分配给${c.agent.name}。执行电脑：${c.workspace.device_name}；工作区：${c.workspace.name}。等待原端确认启动。`,
          "assignment-" + id,
        );
        count++;
      }
      return count;
    });
  }
  function binding(
    id,
    device,
    b,
    { allowTerminal = false, allowPolicyChange = false } = {},
  ) {
    const r = get(
      "SELECT r.*,b.account_ref,b.model,b.provider,b.policy_version,b.device_epoch,b.context_seq,t.channel_id,t.title,t.goal,t.state task_state,w.path,w.name workspace_name FROM task_runs r JOIN run_bindings b ON b.run_id=r.id JOIN tasks t ON t.id=r.task_id JOIN workspaces w ON w.id=r.workspace_id WHERE r.id=?",
      id,
    );
    need(r && r.device_id === device.id, "运行不存在或不属于此设备", 404);
    const claimed = get("SELECT claim_id FROM run_claims WHERE run_id=?", r.id);
    const access = get("SELECT * FROM run_authorities WHERE run_id=?", r.id);
    if (!allowPolicyChange)
      commands.validateRun(r.id, r.workspace_id, r.channel_id);
    if (!allowPolicyChange) verification?.assertAuthorized(r.id);
    need(
      claimed ? b.claimId === claimed.claim_id : allowTerminal,
      "运行已由其他Runner实例领取或客户端需要更新",
      409,
    );
    need(
      b.epoch === device.epoch &&
        r.device_epoch === device.epoch &&
        b.fence === r.fence,
      "运行连接版本或租约凭证已失效",
      409,
    );
    if (!allowTerminal)
      need(
        ["assigned", "running", "cancel_requested"].includes(r.state) &&
          r.lease_until >= clock(),
        "运行已过期或已停止，不能继续操作",
        409,
      );
    if (!allowPolicyChange)
      need(
        member(r.channel_id, r.agent_id) &&
          member(r.channel_id, device.user_id),
        "运行成员权限已撤销",
        403,
      );
    const grant = get(
      "SELECT * FROM execution_grants WHERE workspace_id=?",
      r.workspace_id,
    );
    if (!allowPolicyChange)
      need(
        grant && grant.enabled && grant.version === r.policy_version,
        "执行授权已变更，须停止原运行",
        409,
      );
    if (!allowPolicyChange)
      need(
        !get(
          "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
          r.channel_id,
        ),
        "项目群已解散，请停止执行",
        409,
      );
    if (!allowPolicyChange)
      need(!collaboration?.gate(r.task_id), "协作约定已暂停、过期或变更", 409);
    const current = get(
      "SELECT value,updated FROM provider_snapshots WHERE device_id=? AND provider=?",
      device.id,
      r.provider,
    );
    const snapshot = current ? JSON.parse(current.value) : null;
    const identityChanged =
      !snapshot ||
      snapshot.status !== "authenticated_subscription" ||
      snapshot.accountRef !== r.account_ref;
    if (!allowPolicyChange) {
      need(
        !identityChanged && current && clock() - current.updated < 300000,
        "原端会员身份发生变化或已过期，必须停止并重新核对",
        409,
      );
      need(
        snapshot.noExtraCostVerified === true,
        "费用保护状态变化，必须停止",
        409,
      );
      need(
        clock() - r.created < JSON.parse(grant.policy).maxDurationMs,
        "运行已达到授权时限，必须停止",
        409,
      );
    }
    return {
      ...r,
      grant,
      identityChanged,
      accessMode: access?.access_mode || "discussion",
      initiatorId: access?.human_id,
    };
  }
  function receipt(r, kind, body, fn) {
    need(
      typeof body.eventId === "string" &&
        body.eventId.length >= 8 &&
        body.eventId.length <= 100,
      "缺少运行事件编号",
    );
    const fingerprint = hash(JSON.stringify([kind, body]));
    const prior = get(
      "SELECT * FROM run_receipts WHERE run_id=? AND event_id=?",
      r.id,
      body.eventId,
    );
    if (prior) {
      need(prior.fingerprint === fingerprint, "同一事件编号不可变更结果", 409);
      return JSON.parse(prior.response);
    }
    const result = fn();
    run(
      "INSERT INTO run_receipts VALUES(?,?,?,?)",
      r.id,
      body.eventId,
      fingerprint,
      JSON.stringify(result),
    );
    return result;
  }
  function context(r) {
    const rows = all(
      "SELECT * FROM messages WHERE channel_id=? AND seq<=? ORDER BY seq DESC LIMIT 50",
      r.channel_id,
      r.context_seq,
    );
    const result = [];
    let bytes = 0;
    for (const row of rows) {
      const message = messageService.shape(row),
        size = JSON.stringify(message).length;
      if (bytes + size > 55000) break;
      bytes += size;
      result.unshift(message);
    }
    return result;
  }
  async function handle({
    req,
    res,
    user,
    device,
    path,
    method,
    url,
    json,
    readJson,
  }) {
    if (device) {
      if (path === "/api/runner/claim" && method === "POST") {
        const b = await readJson(req);
        need(b.epoch === device.epoch, "设备版本已失效", 409);
        need(
          typeof b.claimId === "string" && /^[a-f0-9-]{36}$/.test(b.claimId),
          "缺少Runner实例标识，请更新执行端",
        );
        dispatch();
        const r = transaction(() => {
          const next = get(
            "SELECT r.* FROM task_runs r LEFT JOIN run_claims c ON c.run_id=r.id WHERE r.device_id=? AND r.state='assigned' AND r.lease_until>? AND (c.run_id IS NULL OR c.claim_id=?) ORDER BY r.created LIMIT 1",
            device.id,
            clock(),
            b.claimId,
          );
          if (next)
            run(
              "INSERT OR IGNORE INTO run_claims VALUES(?,?,?)",
              next.id,
              b.claimId,
              clock(),
            );
          return next;
        });
        if (!r) {
          json(res, { run: null });
          return true;
        }
        const resolved = binding(r.id, device, {
          epoch: b.epoch,
          fence: r.fence,
          claimId: b.claimId,
        });
        const continuation = collaboration?.continuation(r.task_id) || "";
        json(res, {
          run: {
            id: r.id,
            claimId: b.claimId,
            taskId: r.task_id,
            agentId: r.agent_id,
            deviceId: r.device_id,
            workspaceId: r.workspace_id,
            workspacePath: resolved.path,
            fence: r.fence,
            leaseUntil: r.lease_until,
            model: resolved.model,
            provider: resolved.provider,
            accountRef: resolved.account_ref,
            policyVersion: resolved.policy_version,
            accessMode: resolved.accessMode,
            initiatorId: resolved.initiatorId,
            verification: verification?.assignment(r.id) || null,
            title: resolved.title,
            goal: continuation
              ? (
                  resolved.goal.slice(
                    0,
                    Math.max(4000, 20000 - continuation.length),
                  ) + continuation
                ).slice(0, 20000)
              : resolved.goal,
            context: context(resolved),
            readReceiptProtocol: 1,
          },
        });
        return true;
      }
      const isolation = /^\/api\/runner\/workspaces\/([^/]+)\/isolation$/.exec(
        path,
      );
      if (isolation && method === "POST") {
        const b = await readJson(req);
        need(b.epoch === device.epoch, "设备版本已失效", 409);
        const w = get(
          "SELECT * FROM workspaces WHERE id=? AND device_id=?",
          isolation[1],
          device.id,
        );
        need(w, "工作区不存在", 404);
        need(
          b.report &&
            typeof b.report === "object" &&
            b.report.deviceId === device.id &&
            b.report.workspaceId === w.id,
          "工作区验证报告不匹配",
        );
        const verified = isolationVerifier(b.report, w, device);
        run(
          "INSERT INTO isolation_reports VALUES(?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET value=excluded.value,updated=excluded.updated",
          w.id,
          device.id,
          JSON.stringify(b.report),
          clock(),
        );
        changed();
        json(res, { verified, executionAllowed: verified });
        return true;
      }
      const match =
        /^\/api\/runner\/runs\/([^/]+)\/(start|progress|finish|tools|decline|verification-start|read)$/.exec(
          path,
        );
      if (match && method === "POST") {
        const b = await readJson(req);
        const operation = match[2];
        sweep();
        const r = binding(match[1], device, b, {
          allowTerminal: operation === "finish",
          allowPolicyChange: operation === "finish" || operation === "decline",
        });
        if (operation === "decline") {
          need(r.state === "assigned", "此运行已经开始，不能按未启动拒收", 409);
          const result = transaction(() =>
            receipt(r, operation, b, () => {
              run(
                "UPDATE task_runs SET state='declined_unstarted',updated=? WHERE id=?",
                clock(),
                r.id,
              );
              run(
                "UPDATE tasks SET state='queued',version=version+1,updated=? WHERE id=?",
                clock(),
                r.task_id,
              );
              run(
                "DELETE FROM isolation_reports WHERE workspace_id=?",
                r.workspace_id,
              );
              event(r.task_id, r.agent_id, "run.declined_unstarted", {
                runId: r.id,
                reason: "原端验证失败，执行未开始",
              });
              return { accepted: true };
            }),
          );
          changed();
          json(res, result);
          return true;
        }
        if (operation === "start") {
          need(
            ["assigned", "running"].includes(r.state) &&
              ["assigned", "running"].includes(r.task_state),
            "运行不能启动",
            409,
          );
          const result = transaction(() =>
            receipt(r, operation, b, () => {
              need(r.state === "assigned", "此运行已经收到其他启动请求", 409);
              run(
                "UPDATE task_runs SET state='running',lease_until=?,updated=? WHERE id=?",
                clock() + 30000,
                clock(),
                r.id,
              );
              run(
                "UPDATE tasks SET state='running',version=version+1,updated=? WHERE id=?",
                clock(),
                r.task_id,
              );
              collaboration?.started(r.id);
              collaboration?.delivery(r.task_id, "running");
              event(r.task_id, r.agent_id, "run.started", {
                runId: r.id,
                deviceId: r.device_id,
                model: r.model,
              });
              messageService.notice(
                r.channel_id,
                `任务“${r.title}”已由原端确认启动。`,
                "start-" + r.id,
              );
              return { accepted: true, runId: r.id, fence: r.fence };
            }),
          );
          changed();
          json(res, result);
          return true;
        }
        if (operation === "verification-start") {
          const result = transaction(() =>
            receipt(r, operation, b, () => {
              need(
                r.state === "running" && r.task_state === "running",
                "任务已暂停或不在可核验状态",
                409,
              );
              return verification.start(r, b);
            }),
          );
          changed();
          json(res, result);
          return true;
        }
        if (operation === "progress") {
          need(
            ["running", "cancel_requested"].includes(r.state),
            "运行不在执行状态",
            409,
          );
          const leaseUntil = clock() + 30000;
          run(
            "UPDATE task_runs SET lease_until=?,updated=? WHERE id=?",
            leaseUntil,
            clock(),
            r.id,
          );
          json(res, {
            leaseUntil,
            cancelRequested: r.state === "cancel_requested",
          });
          return true;
        }
        if (operation === "read") {
          need(
            r.state === "running" && r.task_state === "running",
            "运行不在执行状态",
            409,
          );
          const allowed = new Set(
            all(
              "SELECT id FROM messages WHERE channel_id=? AND seq<=? ORDER BY seq DESC LIMIT 50",
              r.channel_id,
              r.context_seq,
            ).map((m) => m.id),
          );
          need(
            Array.isArray(b.messageIds) &&
              b.messageIds.length > 0 &&
              b.messageIds.every((id) => allowed.has(id)),
            "消息不属于当前运行上下文",
          );
          const count = transaction(() =>
            messageService.markRead(r.channel_id, r.agent_id, b.messageIds),
          );
          if (count) changed();
          json(res, { ok: true });
          return true;
        }
        if (operation === "finish") {
          need(
            ["completed", "failed", "stopped", "outcome_unknown"].includes(
              b.outcome,
            ),
            "结束状态无效",
          );
          need(
            typeof b.summary === "string" && b.summary.length <= 16000,
            "结果说明无效",
          );
          const result = transaction(() =>
            receipt(r, operation, b, () => {
              need(
                ["running", "cancel_requested", "outcome_unknown"].includes(
                  r.state,
                ),
                "运行已经结束",
                409,
              );
              let state = b.outcome;
              if (state === "stopped" && b.stopVerified !== true)
                state = "outcome_unknown";
              if (r.state === "outcome_unknown" && b.outcome !== "stopped")
                need(false, "失联运行必须先核对停止状态", 409);
              const policyChanged =
                !!collaboration?.gate(r.task_id) ||
                !member(r.channel_id, r.agent_id) ||
                !member(r.channel_id, device.user_id) ||
                !!get(
                  "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
                  r.channel_id,
                ) ||
                !r.grant ||
                !r.grant.enabled ||
                r.grant.version !== r.policy_version ||
                (verification?.wasStarted(r.id) &&
                  !verification.currentAuthorized(r.id));
              const verificationResult = verification?.assess(
                r,
                b.verification,
              ) || { autoAccepted: false, status: "not_configured" };
              const verificationReconciled =
                r.state === "outcome_unknown" &&
                state === "stopped" &&
                b.stopVerified === true;
              if (verificationReconciled) verification?.reconcile(r.id);
              else if (verificationResult.processUnknown)
                state = "outcome_unknown";
              const lastIntent = get(
                "SELECT kind,created FROM task_events WHERE task_id=? AND kind IN ('task.cancel','task.pause','task.resume') ORDER BY seq DESC LIMIT 1",
                r.task_id,
              );
              const cancellationRequested =
                r.task_state === "cancelling" ||
                (lastIntent?.kind === "task.cancel" &&
                  lastIntent.created >= r.created);
              const taskState =
                state === "outcome_unknown" ||
                policyChanged ||
                r.identityChanged
                  ? "blocked"
                  : cancellationRequested
                    ? "cancelled"
                    : r.task_state === "pausing"
                      ? "paused"
                      : state === "stopped"
                        ? cancellationRequested
                          ? "cancelled"
                          : "paused"
                        : state === "completed" &&
                            !(
                              collaboration?.isDiscussion(r.task_id) &&
                              (b.summary.trim() ||
                                get(
                                  "SELECT 1 FROM message_origins WHERE run_id=?",
                                  r.id,
                                ))
                            ) &&
                            !verificationResult.autoAccepted
                          ? "review"
                          : state;
              run(
                "UPDATE task_runs SET state=?,updated=? WHERE id=?",
                state,
                clock(),
                r.id,
              );
              run(
                "UPDATE tasks SET state=?,result=?,version=version+1,updated=? WHERE id=?",
                taskState,
                b.summary,
                clock(),
                r.task_id,
              );
              event(r.task_id, r.agent_id, "run.finished", {
                runId: r.id,
                outcome: state,
                taskState,
                policyChanged,
                identityChanged: r.identityChanged,
                verification: verificationResult,
              });
              if (
                state === "completed" &&
                !policyChanged &&
                !r.identityChanged &&
                b.summary.trim()
              ) {
                const existingAnswer = get(
                  "SELECT m.* FROM messages m JOIN message_origins o ON o.message_id=m.id WHERE o.run_id=? AND m.body=? LIMIT 1",
                  r.id,
                  b.summary,
                );
                const answer =
                  existingAnswer ||
                  messageService.send({
                    channelId: r.channel_id,
                    senderId: r.agent_id,
                    body: b.summary,
                    requestId: "final-" + r.id,
                    insideTransaction: true,
                  });
                collaboration?.origin(answer, r.id);
                collaboration?.delivery(r.task_id, "replied");
              } else collaboration?.delivery(r.task_id, "blocked");
              messageService.notice(
                r.channel_id,
                `任务“${r.title}”执行结果：${taskState === "completed" ? "原端核验已通过" : taskState === "review" ? "原端已回传结果，等待人类核验" : taskState === "paused" ? "已核对停止并暂停" : taskState === "cancelled" ? "已核对停止并取消" : taskState === "blocked" ? "等待核对" : "执行失败"}。`,
                "finish-" + r.id,
              );
              collaboration?.finished(r, {
                state,
                taskState,
                stopVerified: b.stopVerified === true,
                turnEndedVerified: b.turnEndedVerified === true,
                policyChanged,
                identityChanged: r.identityChanged,
              });
              return {
                accepted: true,
                state: get("SELECT state FROM tasks WHERE id=?", r.task_id)
                  .state,
              };
            }),
          );
          collaboration?.pump();
          changed();
          json(res, result);
          return true;
        }
        if (operation === "tools") {
          need(
            r.accessMode !== "discussion" || b.tool !== "write_memory",
            "普通讨论不能修改项目记忆或发起电脑操作",
            403,
          );
          if (
            get(
              "SELECT 1 FROM run_receipts WHERE run_id=? AND event_id=?",
              r.id,
              b.eventId,
            )
          ) {
            json(
              res,
              transaction(() => receipt(r, operation, b, () => null)),
            );
            return true;
          }
          need(
            r.state === "running" && r.task_state === "running",
            "停止中的运行不能调用协作工具",
            409,
          );
          need(
            [
              "read_messages",
              "post_message",
              "read_memory",
              "write_memory",
              "read_collaboration",
              "propose_plan",
              "request_help",
              "report_help_result",
            ].includes(b.tool),
            "协作工具尚不支持此操作",
          );
          if (["request_help", "report_help_result"].includes(b.tool)) {
            need(collaboration, "协作服务不可用", 503);
            const result = transaction(() =>
              receipt(r, operation, b, () =>
                b.tool === "request_help"
                  ? collaboration.requestHelp(r, b.args)
                  : collaboration.reportHelpResult(r, b.args),
              ),
            );
            changed();
            json(res, result);
            return true;
          }
          if (b.tool === "read_collaboration") {
            need(collaboration, "协作服务不可用", 503);
            json(res, collaboration.read(r));
            return true;
          }
          if (b.tool === "propose_plan") {
            need(collaboration, "协作服务不可用", 503);
            const result = transaction(() =>
              receipt(r, operation, b, () =>
                collaboration.proposePlan(r, b.args),
              ),
            );
            changed();
            json(res, result);
            return true;
          }
          if (b.tool === "read_messages") {
            const before = Number(b.args?.beforeSeq || Number.MAX_SAFE_INTEGER);
            need(Number.isSafeInteger(before) && before > 0, "消息游标无效");
            const candidates = all(
              "SELECT * FROM messages WHERE channel_id=? AND seq<? ORDER BY seq DESC LIMIT 50",
              r.channel_id,
              before,
            );
            const rows = [];
            let bytes = 0;
            for (const row of candidates) {
              const size = JSON.stringify(messageService.shape(row)).length;
              if (bytes + size > 55000) break;
              bytes += size;
              rows.unshift(row);
            }
            if (
              rows.length &&
              transaction(() =>
                messageService.markRead(
                  r.channel_id,
                  r.agent_id,
                  rows.map((row) => row.id),
                ),
              )
            )
              changed();
            json(res, {
              messages: rows.map(messageService.shape),
              actorId: r.agent_id,
              channelId: r.channel_id,
            });
            return true;
          }
          if (b.tool === "read_memory") {
            json(res, {
              memories: all(
                "SELECT id,title,content,version FROM memories WHERE channel_id=? AND deleted=0 ORDER BY updated DESC LIMIT 100",
                r.channel_id,
              ),
              channelId: r.channel_id,
            });
            return true;
          }
          if (b.tool === "write_memory") {
            const a = b.args || {};
            need(
              typeof a.title === "string" &&
                a.title.trim().length > 0 &&
                a.title.length <= 120 &&
                typeof a.content === "string" &&
                a.content.length <= 12000 &&
                Array.isArray(a.sourceSeqs) &&
                a.sourceSeqs.length > 0 &&
                a.sourceSeqs.length <= 50,
              "项目记忆格式或来源无效",
            );
            for (const seq of a.sourceSeqs)
              need(
                Number.isSafeInteger(seq) &&
                  get(
                    "SELECT 1 FROM messages WHERE channel_id=? AND seq=?",
                    r.channel_id,
                    seq,
                  ),
                "记忆来源不属于当前项目",
              );
            const result = transaction(() =>
              receipt(r, operation, b, () => {
                const id = randomUUID();
                run(
                  "INSERT INTO memories VALUES(?,?,?,?,?,1,0,?)",
                  id,
                  device.user_id,
                  r.channel_id,
                  a.title.trim(),
                  a.content,
                  clock(),
                );
                run(
                  "INSERT INTO memory_provenance VALUES(?,?,?,?)",
                  id,
                  r.agent_id,
                  r.id,
                  JSON.stringify(a.sourceSeqs),
                );
                const message = messageService.send({
                  channelId: r.channel_id,
                  senderId: r.agent_id,
                  body: `项目记忆：${a.title.trim()}\n${a.content}\n来源消息：${a.sourceSeqs.join(", ")}`,
                  mentions: [],
                  attachments: [],
                  requestId: hash(r.id + ":" + b.eventId + ":memory"),
                  insideTransaction: true,
                });
                event(r.task_id, r.agent_id, "memory.published", {
                  memoryId: id,
                  messageId: message.id,
                });
                return { id, version: 1, messageId: message.id };
              }),
            );
            changed();
            json(res, result);
            return true;
          }
          const result = transaction(() =>
            receipt(r, operation, b, () => {
              const a = b.args || {};
              const content =
                Array.isArray(a.mentions) &&
                a.mentions.every((m) => typeof m === "string")
                  ? messageService.targeted(r.channel_id, a.body, a.mentions)
                  : { body: a.body, mentions: a.mentions || [] };
              const message = messageService.send({
                channelId: r.channel_id,
                senderId: r.agent_id,
                body: content.body,
                mentions: content.mentions,
                attachments: [],
                requestId: b.eventId,
                insideTransaction: true,
              });
              collaboration?.origin(message, r.id);
              event(r.task_id, r.agent_id, "message.posted", {
                runId: r.id,
                messageId: message.id,
              });
              return { message };
            }),
          );
          collaboration?.pump();
          changed();
          json(res, result);
          return true;
        }
      }
    }
    if (user) {
      if (path === "/api/workspaces" && method === "GET") {
        json(
          res,
          all(
            "SELECT w.*,d.name device_name,g.id grant_id,g.policy,g.enabled,g.version FROM workspaces w JOIN devices d ON d.id=w.device_id LEFT JOIN execution_grants g ON g.workspace_id=w.id WHERE d.user_id=? AND d.revoked=0",
            user.id,
          ).map((w) => ({
            ...w,
            policy: w.policy ? JSON.parse(w.policy) : null,
          })),
        );
        return true;
      }
      const grant = /^\/api\/workspaces\/([^/]+)\/grant$/.exec(path);
      if (grant && method === "PUT") {
        const w = get(
          "SELECT w.* FROM workspaces w JOIN devices d ON d.id=w.device_id WHERE w.id=? AND d.user_id=? AND d.revoked=0",
          grant[1],
          user.id,
        );
        need(w, "工作区不属于你", 404);
        need(member(w.channel_id, user.id), "你已不属于此项目", 403);
        const b = await readJson(req);
        need(
          typeof b.enabled === "boolean" &&
            b.allowExtraCost === false &&
            Array.isArray(b.allowedAgents) &&
            b.allowedAgents.length <= 50 &&
            Array.isArray(b.preferredModels) &&
            b.preferredModels.length <= 100 &&
            Number.isInteger(b.version),
          "执行授权格式无效",
        );
        for (const id of b.allowedAgents)
          need(
            member(w.channel_id, id) &&
              get("SELECT 1 FROM agents WHERE id=?", id),
            "负责人不在本项目",
          );
        for (const id of b.preferredModels)
          need(typeof id === "string" && id.length <= 200, "模型配置无效");
        const version = transaction(() => {
          const old = get(
            "SELECT * FROM execution_grants WHERE workspace_id=?",
            w.id,
          );
          need((old?.version || 0) === b.version, "执行授权已被更新", 409);
          const policy = {
            allowedAgents: [...new Set(b.allowedAgents)],
            preferredModels: [...new Set(b.preferredModels)],
            allowExtraCost: false,
            maxDurationMs: 900000,
          };
          run(
            "INSERT INTO execution_grants VALUES(?,?,?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET policy=excluded.policy,enabled=excluded.enabled,version=excluded.version",
            old?.id || randomUUID(),
            w.id,
            user.id,
            JSON.stringify(policy),
            b.enabled ? 1 : 0,
            (old?.version || 0) + 1,
            clock(),
          );
          for (const r of all(
            "SELECT * FROM task_runs WHERE workspace_id=? AND state IN ('assigned','running')",
            w.id,
          )) {
            const unstarted = r.state === "assigned";
            run(
              "UPDATE task_runs SET state=?,updated=? WHERE id=?",
              unstarted ? "cancelled_unstarted" : "cancel_requested",
              clock(),
              r.id,
            );
            run(
              "UPDATE tasks SET state=?,version=version+1,updated=? WHERE id=?",
              unstarted ? "blocked" : "pausing",
              clock(),
              r.task_id,
            );
            event(r.task_id, user.id, "policy.changed", { runId: r.id });
            messageService.notice(
              w.channel_id,
              unstarted
                ? "工作区授权已更新，尚未启动的任务已停止派发。"
                : "工作区授权已更新，已请求原端停止任务；等待停止确认。",
              "policy-" + r.id + "-" + ((old?.version || 0) + 1),
            );
          }
          return (old?.version || 0) + 1;
        });
        changed();
        json(res, { version });
        return true;
      }
    }
    return false;
  }
  return { handle, dispatch, sweep, eligible };
}
