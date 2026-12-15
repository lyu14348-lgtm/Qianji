import { randomUUID, createHash } from "node:crypto";
import { win32 } from "node:path";
import { createGroupHandoffs } from "./group-handoffs.mjs";
const rightsOf = (value) => ({
  read: value?.read === true,
  write: value?.write === true,
  execute: value?.execute === true,
  mcp: value?.mcp === true,
  ...(value?.autoApprove === true &&
  (value.mcp === true || value.execute === true)
    ? { autoApprove: true }
    : {}),
});
// A personal DM may address the owner's own project grant. The conversation
// and the registered project remain distinct throughout execution.
function eligibleTargets(db, channelId, requesterId, agentId = null) {
  return db
    .prepare(
      `SELECT g.id grant_id,g.version,g.rights,g.agent_id,a.name agent_name,
              x.workspace_id,x.local_id,x.installation_id,x.owner_id,
              s.id source_channel,sender.member_id requester_id,
              cmode.enabled chat_auto,COALESCE(cmode.version,0) approval_version,cmode.after_seq,
              w.name,w.channel_id,p.name project_name,d.name device_name,d.last_seen,
              CASE WHEN x.owner_id=sender.member_id THEN 0 ELSE cg.version END command_version
         FROM channels s
         JOIN channel_members sender ON sender.channel_id=s.id AND sender.member_id=?
         JOIN users u ON u.id=sender.member_id
         JOIN channel_members recipient ON recipient.channel_id=s.id
         JOIN agents a ON a.id=recipient.member_id
         LEFT JOIN agent_catalog ac ON ac.agent_id=a.id
         JOIN agent_access g ON g.agent_id=a.id AND g.state='approved'
         JOIN desktop_workspaces x ON x.workspace_id=g.workspace_id AND x.active=1
         JOIN workspaces w ON w.id=x.workspace_id
         JOIN devices d ON d.id=w.device_id AND d.user_id=x.owner_id AND d.revoked=0
         JOIN channels p ON p.id=w.channel_id
         JOIN channel_settings ss ON ss.channel_id=s.id AND ss.dissolved=0
         JOIN channel_settings ps ON ps.channel_id=p.id AND ps.dissolved=0
         JOIN channel_members aa ON aa.channel_id=p.id AND aa.member_id=a.id
         JOIN channel_members po ON po.channel_id=p.id AND po.member_id=x.owner_id
         JOIN channel_members pc ON pc.channel_id=p.id AND pc.member_id=sender.member_id
         LEFT JOIN chat_approval_modes cmode ON cmode.channel_id=s.id AND cmode.grant_id=g.id AND cmode.grant_version=g.version
         LEFT JOIN command_grants cg ON cg.workspace_id=w.id AND cg.member_id=sender.member_id
        WHERE s.id=? AND (? IS NULL OR a.id=?)
          AND (ac.owner_id IS NULL OR ac.owner_id=x.owner_id)
          AND (x.owner_id=sender.member_id OR cg.enabled=1)
          AND ((s.kind='group' AND s.id=p.id)
            OR (s.kind='direct' AND ss.owner_id=sender.member_id AND x.owner_id=sender.member_id
              AND (p.kind='group' OR p.id=s.id)
              AND NOT EXISTS(SELECT 1 FROM channel_members more WHERE more.channel_id=s.id
                             AND more.member_id NOT IN (sender.member_id,a.id))))
        ORDER BY a.id,w.id`,
    )
    .all(requesterId, channelId, agentId, agentId);
}
// A delivery can outlive the desktop lease. Chat and notification history
// must both stop offering a decision as soon as it can no longer be used.
// The decision itself is authorized separately with the full live binding.
export function reviewStatus(db, operation, now) {
  if (operation.expires <= now) return "approval_expired";
  const run = db
    .prepare(
      `SELECT j.state,j.lease_until,j.channel_id,j.agent_id,j.owner_id,
    b.requester_id, COALESCE(cv.version,0) command_version
    FROM discussion_jobs j JOIN computer_bindings b ON b.job_id=j.id
    LEFT JOIN computer_command_versions cv ON cv.job_id=j.id
    WHERE j.id=? AND b.grant_id=?`,
    )
    .get(operation.job_id, operation.grant_id);
  if (
    !run ||
    !eligibleTargets(db, run.channel_id, run.requester_id, run.agent_id).some(
      (r) =>
        r.grant_id === operation.grant_id &&
        r.version === operation.grant_version &&
        r.owner_id === run.owner_id &&
        r.command_version === run.command_version,
    )
  )
    return "permission_revoked";
  if (run.state !== "running" || run.lease_until < now)
    return "outcome_unknown";
  return "awaiting_approval";
}
export function createComputerAccess({
  db,
  transaction,
  need,
  changed,
  messageService,
  clock = Date.now,
}) {
  const get = (q, ...a) => db.prepare(q).get(...a),
    all = (q, ...a) => db.prepare(q).all(...a),
    run = (q, ...a) => db.prepare(q).run(...a);
  const candidates = eligibleTargets.bind(null, db);
  const handoffs = createGroupHandoffs({
    db,
    candidates,
    effectiveMode,
    rightsOf,
    need,
    audit,
  });
  const member = (channel, id) =>
    !!get(
      "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
      channel,
      id,
    );
  const workspace = (id) =>
    get(
      "SELECT w.*,x.installation_id,x.local_id,x.owner_id,x.active,d.name device_name,d.revoked,d.last_seen FROM desktop_workspaces x JOIN workspaces w ON w.id=x.workspace_id JOIN devices d ON d.id=w.device_id WHERE w.id=?",
      id,
    );
  function requireMember(w, user) {
    need(
      w &&
        member(w.channel_id, user.id) &&
        !get(
          "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
          w.channel_id,
        ),
      "无法访问此工作区",
      404,
    );
    return w;
  }
  function owned(id, user) {
    const w = requireMember(workspace(id), user);
    need(w.owner_id === user.id, "只有电脑所有人可以更改授权", 403);
    return w;
  }
  function audit(w, agent, job, kind, summary) {
    run(
      "INSERT INTO computer_audit(workspace_id,agent_id,job_id,kind,summary,created) VALUES(?,?,?,?,?,?)",
      w,
      agent,
      job,
      kind,
      String(summary).slice(0, 2000),
      clock(),
    );
  }
  function shape(w, user) {
    return {
      ...w,
      canManage: w.owner_id === user.id,
      online: !w.revoked && clock() - w.last_seen < 180000,
      grants: all(
        "SELECT g.*,a.name,a.provider FROM agent_access g JOIN agents a ON a.id=g.agent_id WHERE g.workspace_id=?",
        w.id,
      ).map((g) => ({ ...g, rights: JSON.parse(g.rights) })),
      agents: all(
        "SELECT a.* FROM agents a JOIN channel_members m ON m.member_id=a.id WHERE m.channel_id=?",
        w.channel_id,
      ),
      events: all(
        `SELECT a.kind,a.summary,a.created,a.agent_id FROM computer_audit a
          WHERE a.workspace_id=? AND (? OR a.job_id IS NULL OR EXISTS(
            SELECT 1 FROM discussion_jobs j WHERE j.id=a.job_id AND j.channel_id=?))
          ORDER BY a.id DESC LIMIT 20`,
        w.id,
        w.owner_id === user.id ? 1 : 0,
        w.channel_id,
      ),
    };
  }
  function effectiveMode(row, rights) {
    return (
      row.owner_id === row.requester_id &&
      (rights.execute || rights.mcp) &&
      (row.chat_auto == null
        ? rights.autoApprove === true
        : row.chat_auto === 1)
    );
  }
  const describe = (r) => ({
    isOwner: r.owner_id === r.requester_id,
    autoApprove: effectiveMode(r, rightsOf(JSON.parse(r.rights))),
    approvalVersion: r.approval_version,
    agentId: r.agent_id,
    agentName: r.agent_name,
    workspaceId: r.workspace_id,
    workspaceName: r.name,
    channelId: r.channel_id,
    projectName: r.project_name,
    deviceName: r.device_name,
    grantVersion: r.version,
    online: clock() - r.last_seen < 180000,
    rights: rightsOf(JSON.parse(r.rights)),
  });
  const describeTarget = (
    r,
    rows = candidates(r.source_channel, r.requester_id),
  ) => ({
    ...describe(r),
    ...handoffs.describe(r, rows),
  });
  function select(message, agentId, explicit) {
    const options = candidates(message.channel_id, message.sender_id, agentId);
    if (explicit) {
      const choice = options.find(
        (r) =>
          r.agent_id === explicit.agentId &&
          r.workspace_id === explicit.workspaceId &&
          r.version === explicit.grantVersion,
      );
      need(choice, "执行目标或授权已变化，请刷新后重新选择", 409);
      return choice;
    }
    need(
      options.length <= 1,
      "此智能体有多个可用目标，请先选择执行电脑和文件夹",
      409,
    );
    return options[0];
  }
  // A later approval must never promote an old chat into a computer operation.
  function pin(jobId, selected, requester) {
    run(
      "INSERT INTO computer_bindings VALUES(?,?,?,?)",
      jobId,
      selected.grant_id,
      selected.version,
      requester,
    );
    handoffs.pin(jobId, selected);
    if (selected.command_version)
      run(
        "INSERT INTO computer_command_versions VALUES(?,?)",
        jobId,
        selected.command_version,
      );
  }
  function existing(jobId) {
    return get(
      `SELECT j.id,j.message_id,j.channel_id,j.agent_id,j.owner_id,b.grant_id,b.requester_id,
              b.grant_version,COALESCE(v.version,0) command_version,h.parent_id,h.rule_version
         FROM computer_bindings b JOIN discussion_jobs j ON b.job_id=j.id
         LEFT JOIN group_handoff_jobs h ON h.job_id=j.id
         JOIN messages m ON m.id=j.message_id AND (m.sender_id=b.requester_id OR h.job_id IS NOT NULL) AND m.channel_id=j.channel_id
         LEFT JOIN computer_command_versions v ON v.job_id=j.id WHERE j.id=?`,
      jobId,
    );
  }
  function current(b) {
    if (b.parent_id) {
      const selected = handoffs.select(
        b.parent_id,
        { id: b.message_id },
        b.agent_id,
        b.id,
      );
      return selected &&
        selected.handoff.version === b.rule_version &&
        selected.grant_id === b.grant_id &&
        selected.version === b.grant_version &&
        selected.owner_id === b.owner_id &&
        b.owner_id === b.requester_id &&
        selected.channel_id === b.channel_id
        ? selected
        : null;
    }
    return candidates(b.channel_id, b.requester_id, b.agent_id).find(
      (r) =>
        r.grant_id === b.grant_id &&
        r.version === b.grant_version &&
        r.command_version === b.command_version &&
        r.owner_id === b.owner_id,
    );
  }
  function messageTargets(message, viewer) {
    if (message.sender_id !== viewer.id) return {};
    const selected = all(
      "SELECT j.id FROM discussion_jobs j JOIN computer_bindings b ON b.job_id=j.id WHERE j.message_id=? AND b.requester_id=?",
      message.id,
      viewer.id,
    )
      .map(({ id }) => existing(id))
      .filter(Boolean)
      .map(current)
      .filter(Boolean)
      .map(describe);
    return selected.length === 1
      ? { computerTarget: selected[0] }
      : selected.length
        ? { computerTargets: selected }
        : {};
  }
  function binding(jobId, installationId) {
    const b = existing(jobId);
    const r = b && current(b);
    need(
      r && r.installation_id === installationId,
      "电脑或项目授权已变化",
      409,
    );
    const rights = r.handoff
      ? { ...r.handoff.shared }
      : rightsOf(JSON.parse(r.rights));
    // Enabling a conversation preference cannot promote older messages, even
    // if the owner has toggled off and on again while a job was queued.
    const auto = r.handoff ? r.handoff.autoApprove : effectiveMode(r, rights);
    const eligible =
      auto &&
      (r.after_seq == null ||
        !!get(
          "SELECT 1 FROM discussion_jobs j JOIN messages m ON m.id=j.message_id WHERE j.id=? AND m.seq>?",
          jobId,
          r.after_seq,
        ));
    if (eligible) rights.autoApprove = true;
    else delete rights.autoApprove;
    const handoffTargets =
      !r.handoff &&
      get(
        "SELECT 1 FROM group_handoff_rules WHERE channel_id=? AND from_grant=? AND enabled=1",
        b.channel_id,
        b.grant_id,
      )
        ? handoffs.targets(jobId)
        : [];
    return {
      workspaceId: r.workspace_id,
      localId: r.local_id,
      ownerId: r.owner_id,
      channelId: r.channel_id,
      grantId: r.grant_id,
      version: r.version,
      rights,
      ...(!eligible && (rights.execute || rights.mcp)
        ? {
            approvalReason: r.handoff
              ? "handoff"
              : r.owner_id !== r.requester_id
                ? "other_member"
                : auto
                  ? "earlier_task"
                  : "manual",
          }
        : {}),
      ...(r.handoff
        ? {
            handoff: {
              fromAgentId: r.handoff.fromAgentId,
              fromAgentName: r.handoff.fromAgentName,
              rootMessageId: r.handoff.rootId,
            },
          }
        : {}),
      ...(handoffTargets.length ? { handoffTargets } : {}),
      name: r.name,
      deviceName: r.device_name,
    };
  }
  function busy(access, installationId) {
    // Two grants can refer to the same Windows folder via different groups.
    // Read-only work is compatible; shared input or overlapping writes are not.
    const canonical = (path) =>
      win32
        .resolve(path)
        .toLowerCase()
        .replace(/[\\/]+$/, "") + "\\";
    const folder = canonical(workspace(access.workspaceId).path);
    return all(
      `SELECT w.path,g.rights FROM discussion_jobs j
      JOIN computer_bindings b ON b.job_id=j.id JOIN agent_access g ON g.id=b.grant_id
      JOIN workspaces w ON w.id=g.workspace_id
      WHERE j.installation_id=? AND j.state='running' AND j.lease_until>=?`,
      installationId,
      clock(),
    ).some((row) => {
      const active = rightsOf(JSON.parse(row.rights));
      const next = access.rights;
      if (active.mcp && next.mcp) return true;
      const other = canonical(row.path);
      return (
        (active.write || active.execute || next.write || next.execute) &&
        (folder.startsWith(other) || other.startsWith(folder))
      );
    });
  }
  function resolve(job, installationId) {
    const assigned = get(
      `SELECT x.installation_id FROM computer_bindings b JOIN agent_access g ON g.id=b.grant_id
        JOIN desktop_workspaces x ON x.workspace_id=g.workspace_id WHERE b.job_id=?`,
      job.id,
    );
    if (!assigned || assigned.installation_id !== installationId) return null;
    return binding(job.id, installationId);
  }
  function authorizeRun(id, user, b) {
    const j = get("SELECT * FROM discussion_jobs WHERE id=?", id);
    need(
      j &&
        j.owner_id === user.id &&
        j.installation_id === b.installationId &&
        j.lease_id === b.leaseId &&
        j.state === "running" &&
        j.lease_until >= clock(),
      "执行租约无效或已停止",
      409,
    );
    return { job: j, access: binding(id, b.installationId) };
  }
  function pending(user) {
    return {
      grants: all(
        "SELECT g.id,g.version,g.rights,g.agent_id,a.name agent_name,w.id workspace_id,w.name workspace_name,w.path,d.name device_name FROM agent_access g JOIN desktop_workspaces x ON x.workspace_id=g.workspace_id JOIN workspaces w ON w.id=x.workspace_id JOIN devices d ON d.id=w.device_id JOIN agents a ON a.id=g.agent_id WHERE x.owner_id=? AND x.active=1 AND d.revoked=0 AND g.state='pending' AND EXISTS(SELECT 1 FROM channel_members cm WHERE cm.channel_id=w.channel_id AND cm.member_id=g.agent_id)",
        user.id,
      ).map((g) => ({ ...g, rights: JSON.parse(g.rights) })),
      operations: all(
        "SELECT o.*,a.name agent_name,w.name workspace_name,d.name device_name FROM computer_operations o JOIN agent_access g ON g.id=o.grant_id JOIN agents a ON a.id=g.agent_id JOIN desktop_workspaces x ON x.workspace_id=g.workspace_id JOIN workspaces w ON w.id=x.workspace_id JOIN devices d ON d.id=w.device_id WHERE x.owner_id=? AND o.state='pending' AND o.expires>? AND g.state='approved' AND g.version=o.grant_version AND x.active=1 AND d.revoked=0 AND EXISTS(SELECT 1 FROM discussion_jobs j WHERE j.id=o.job_id AND j.state='running' AND j.lease_until>=? )",
        user.id,
        clock(),
        clock(),
      )
        .filter((o) => {
          const bound = existing(o.job_id);
          return bound && current(bound);
        })
        .map((o) => ({
          ...o,
          summary: JSON.parse(o.summary),
          approvalReason:
            get(
              "SELECT reason FROM operation_approval_reasons WHERE operation_id=?",
              o.id,
            )?.reason || "manual",
        })),
    };
  }
  // Only link the viewer's own live decisions. Match the actual private
  // reminder and grant revision, never just an agent name or message body.
  function pendingLinks({ grants, operations }) {
    const links = [];
    for (const grant of grants) {
      const notice = get(
        `SELECT a.id, m.id reminder FROM computer_audit a
         JOIN messages m ON m.sender_id=a.agent_id AND m.request_id=?
         WHERE a.workspace_id=? AND a.agent_id=? AND a.kind='grant_requested'
         ORDER BY a.id DESC LIMIT 1`,
        "access-request-" + grant.id + "-" + grant.version,
        grant.workspace_id,
        grant.agent_id,
      );
      if (notice) links.push({
        key: "access:" + notice.id, agentId: grant.agent_id,
        reminderId: notice.reminder,
      });
    }
    for (const operation of operations) {
      const job = get(
        `SELECT j.agent_id, j.message_id, m.id reminder FROM discussion_jobs j
         LEFT JOIN messages m ON m.sender_id=j.agent_id AND m.request_id=?
         WHERE j.id=?`,
        "operation-request-" + operation.id,
        operation.job_id,
      );
      if (job) links.push({
        key: "operation:" + operation.id, agentId: job.agent_id,
        sourceMessageId: job.message_id, reminderId: job.reminder,
        approvalReason: operation.approvalReason,
      });
    }
    return links;
  }
  async function handle({ path, method, user, req, res, readJson, json }) {
    if (!path.startsWith("/api/computer/")) return false;
    if (path === "/api/computer/targets" && method === "GET") {
      const channel = new URL(req.url, "http://local").searchParams.get(
        "channelId",
      );
      need(channel && member(channel, user.id), "无法访问此会话", 404);
      const rows = candidates(channel, user.id);
      json(res, { targets: rows.map((r) => describeTarget(r, rows)) });
      return true;
    }
    if (path === "/api/computer/targets/handoff" && method === "POST") {
      const b = await readJson(req);
      const result = transaction(() => describeTarget(handoffs.set(user, b)));
      changed();
      json(res, result);
      return true;
    }
    if (path === "/api/computer/targets/auto-approve" && method === "POST") {
      const b = await readJson(req);
      need(
        [b.channelId, b.workspaceId, b.agentId].every(
          (v) => typeof v === "string" && v.length > 0 && v.length <= 128,
        ) &&
          Number.isSafeInteger(b.grantVersion) &&
          Number.isSafeInteger(b.approvalVersion) &&
          typeof b.enabled === "boolean",
        "请核对会话和审批设置",
      );
      need(
        !b.enabled || b.confirmAutoApprove === true,
        "请确认自动审批范围",
        409,
      );
      const result = transaction(() => {
        owned(b.workspaceId, user);
        const find = () =>
          candidates(b.channelId, user.id, b.agentId).find(
            (r) => r.workspace_id === b.workspaceId,
          );
        const r = find();
        need(
          r &&
            r.owner_id === user.id &&
            r.version === b.grantVersion &&
            r.approval_version === b.approvalVersion,
          "授权或审批设置已更新，请刷新后再试",
          409,
        );
        const rights = rightsOf(JSON.parse(r.rights));
        need(
          rights.execute || rights.mcp,
          "请先授权运行命令或操作浏览器与软件",
          409,
        );
        run(
          `INSERT INTO chat_approval_modes(channel_id,grant_id,grant_version,version,enabled,after_seq,updated)
          VALUES(?,?,?,?,?,(SELECT COALESCE(MAX(seq),0) FROM messages),?)
          ON CONFLICT(channel_id,grant_id) DO UPDATE SET grant_version=excluded.grant_version,
            version=excluded.version,enabled=excluded.enabled,after_seq=excluded.after_seq,updated=excluded.updated`,
          b.channelId,
          r.grant_id,
          r.version,
          r.approval_version + 1,
          b.enabled ? 1 : 0,
          clock(),
        );
        handoffs.resetApproval(b.channelId, r.grant_id);
        if (!b.enabled)
          run(
            `UPDATE computer_operations SET state='cancelled',updated=?
          WHERE grant_id=? AND grant_version=? AND state='approved'
            AND id IN (SELECT operation_id FROM automatic_operations)
            AND job_id IN (SELECT id FROM discussion_jobs WHERE channel_id=?)`,
            clock(),
            r.grant_id,
            r.version,
            b.channelId,
          );
        audit(
          r.workspace_id,
          r.agent_id,
          null,
          b.enabled ? "chat_automatic_enabled" : "chat_automatic_disabled",
          (b.channelId === r.channel_id ? "当前项目会话" : "本人私信") +
            (b.enabled ? "已为本人新任务开启自动审批" : "已改为逐次确认"),
        );
        return describeTarget(find());
      });
      changed();
      json(res, result);
      return true;
    }
    if (path === "/api/computer/pending" && method === "GET") {
      json(res, pending(user));
      return true;
    }
    if (path === "/api/computer/workspaces" && method === "GET") {
      const channel = new URL(req.url, "http://local").searchParams.get(
        "channelId",
      );
      const rows = channel
        ? all(
            "SELECT workspace_id FROM desktop_workspaces WHERE workspace_id IN (SELECT id FROM workspaces WHERE channel_id=?)",
            channel,
          )
        : all(
            "SELECT workspace_id FROM desktop_workspaces WHERE owner_id=?",
            user.id,
          );
      json(
        res,
        rows
          .map((r) => workspace(r.workspace_id))
          .filter((w) => member(w.channel_id, user.id))
          .map((w) => shape(w, user)),
      );
      return true;
    }
    if (path === "/api/computer/workspaces" && method === "POST") {
      const b = await readJson(req);
      need(member(b.channelId, user.id), "无法访问此项目", 404);
      const scope = get(
        "SELECT c.kind,s.owner_id FROM channels c JOIN channel_settings s ON s.channel_id=c.id WHERE c.id=? AND s.dissolved=0",
        b.channelId,
      );
      need(
        scope &&
          (scope.kind === "group" ||
            (scope.owner_id === user.id &&
              get(
                `SELECT 1 FROM channel_members m JOIN agents a ON a.id=m.member_id
              LEFT JOIN agent_catalog ac ON ac.agent_id=a.id
              WHERE m.channel_id=? AND (ac.owner_id IS NULL OR ac.owner_id=?)
              AND (SELECT COUNT(*) FROM channel_members WHERE channel_id=m.channel_id)=2`,
                b.channelId,
                user.id,
              ))),
        "请在项目群或本人的智能体私信中添加文件夹",
        403,
      );
      const client = get(
        "SELECT * FROM client_devices WHERE id=? AND user_id=? AND kind='desktop'",
        b.installationId,
        user.id,
      );
      need(client, "请在已登录的PC端选择文件夹", 403);
      need(
        typeof b.localId === "string" &&
          /^[a-f0-9-]{36}$/.test(b.localId) &&
          typeof b.path === "string" &&
          b.path.length < 1024 &&
          /^[A-Za-z]:[\\/]/.test(b.path) &&
          typeof b.name === "string" &&
          b.name.trim().length > 0 &&
          b.name.length <= 100,
        "目录登记无效",
      );
      const deviceId =
        "desktop-" +
        createHash("sha256")
          .update(user.id + ":" + b.installationId)
          .digest("hex")
          .slice(0, 40);
      need(
        get(
          "SELECT 1 FROM devices WHERE id=? AND user_id=? AND revoked=0",
          deviceId,
          user.id,
        ),
        "请先连接本机客户端",
        409,
      );
      const existing = get(
        "SELECT w.id,w.channel_id,x.owner_id,x.local_id FROM workspaces w JOIN desktop_workspaces x ON x.workspace_id=w.id WHERE x.installation_id=? AND (x.local_id=? OR (w.channel_id=? AND lower(w.path)=lower(?)))",
        b.installationId,
        b.localId,
        b.channelId,
        b.path,
      );
      if (existing) {
        need(
          existing.owner_id === user.id && existing.channel_id === b.channelId,
          "目录归属不匹配",
          409,
        );
        need(
          existing.local_id === b.localId,
          "目录登记已变化，请重新选择文件夹",
          409,
        );
        run(
          "UPDATE desktop_workspaces SET active=1 WHERE workspace_id=?",
          existing.id,
        );
        changed();
        json(res, shape(workspace(existing.id), user));
        return true;
      }
      const id = randomUUID();
      transaction(() => {
        run(
          "INSERT INTO workspaces VALUES(?,?,?,?,?,?)",
          id,
          deviceId,
          b.channelId,
          b.name.trim(),
          b.path,
          new Date(clock()).toISOString(),
        );
        run(
          "INSERT INTO desktop_workspaces VALUES(?,?,?,?,1)",
          id,
          b.installationId,
          b.localId,
          user.id,
        );
        audit(
          id,
          null,
          null,
          "workspace_registered",
          "已登记本机文件夹，等待逐智能体授权",
        );
      });
      changed();
      json(res, shape(workspace(id), user));
      return true;
    }
    const access =
      /^\/api\/computer\/workspaces\/([^/]+)\/grants\/([^/]+)$/.exec(path);
    if (access && method === "PUT") {
      const b = await readJson(req),
        w = owned(access[1], user);
      need(
        w.active &&
          !w.revoked &&
          member(w.channel_id, access[2]) &&
          get("SELECT 1 FROM agents WHERE id=?", access[2]),
        "智能体或电脑不可用",
        409,
      );
      const current = get(
        "SELECT * FROM agent_access WHERE workspace_id=? AND agent_id=?",
        w.id,
        access[2],
      );
      need((current?.version || 0) === b.version, "授权已更新，请刷新", 409);
      const rights = rightsOf(b.rights);
      need(
        b.rights?.autoApprove === undefined ||
          (typeof b.rights.autoApprove === "boolean" &&
            (!b.rights.autoApprove || rights.mcp || rights.execute)),
        "自动审批需要先选择浏览器与软件或运行命令",
      );
      need(
        rights.read || rights.write || rights.execute || rights.mcp,
        "至少选择一项权限",
      );
      const id = current?.id || randomUUID();
      transaction(() => {
        run(
          "INSERT INTO agent_access VALUES(?,?,?,?,?,?,?) ON CONFLICT(workspace_id,agent_id) DO UPDATE SET rights=excluded.rights,state='pending',version=excluded.version,updated=excluded.updated",
          id,
          w.id,
          access[2],
          JSON.stringify(rights),
          "pending",
          (current?.version || 0) + 1,
          clock(),
        );
        if (current)
          run(
            "UPDATE computer_operations SET state='cancelled',updated=? WHERE grant_id=? AND state IN ('pending','approved')",
            clock(),
            id,
          );
        audit(
          w.id,
          access[2],
          null,
          "grant_requested",
          rights.autoApprove
            ? "请求为本人发起的任务开启自动审批，等待电脑所有人确认"
            : "申请文件或软件权限，等待电脑所有人审批",
        );
        messageService.privateMessage({
          agentId: access[2],
          recipientId: w.owner_id,
          sourceChannelId: w.channel_id,
          body:
            get(
              "SELECT language FROM user_profiles WHERE user_id=?",
              w.owner_id,
            )?.language === "en"
              ? "[Approval request] “" +
                w.name +
                "” needs computer access. Review it in Notifications before approving. Nothing will execute before approval."
              : "[审批提醒] “" +
                w.name +
                "”申请电脑权限。请到「通知 → 全部」打开这条申请并核对授权范围。批准后才能执行。",
          requestId:
            "access-request-" + id + "-" + ((current?.version || 0) + 1),
          insideTransaction: true,
        });
      });
      changed();
      json(res, {
        ok: true,
        id,
        ...(rights.autoApprove ? { autoApprove: true } : {}),
      });
      return true;
    }
    const decision = /^\/api\/computer\/grants\/([^/]+)\/decision$/.exec(path);
    if (decision && method === "POST") {
      const b = await readJson(req);
      const g = get("SELECT * FROM agent_access WHERE id=?", decision[1]);
      need(g, "授权不存在", 404);
      const w = owned(g.workspace_id, user);
      const automatic = rightsOf(JSON.parse(g.rights)).autoApprove === true;
      need(
        g.version === b.version && ["approve", "revoke"].includes(b.decision),
        "授权已更新或操作无效",
        409,
      );
      // An old client that cannot display the automatic-approval warning
      // must never silently approve a pending request for this mode.
      need(
        b.decision !== "approve" || !automatic || b.confirmAutoApprove === true,
        "请在新版客户端核对并明确确认自动审批范围",
        409,
      );
      need(
        b.decision === "revoke" ||
          (g.state === "pending" &&
            w.active &&
            !w.revoked &&
            member(w.channel_id, g.agent_id)),
        "申请已失效",
        409,
      );
      transaction(() => {
        run(
          "UPDATE agent_access SET state=?,version=version+1,updated=? WHERE id=?",
          b.decision === "approve" ? "approved" : "revoked",
          clock(),
          g.id,
        );
        run(
          "UPDATE computer_operations SET state='cancelled',updated=? WHERE grant_id=? AND state IN ('pending','approved')",
          clock(),
          g.id,
        );
        audit(
          w.id,
          g.agent_id,
          null,
          b.decision === "approve" ? "grant_approved" : "grant_revoked",
          b.decision === "approve"
            ? automatic
              ? "电脑所有人已为本人直接发起的任务开启自动审批"
              : "电脑所有人已批准权限"
            : "电脑所有人已撤销权限",
        );
      });
      changed();
      json(res, { ok: true });
      return true;
    }
    const remove = /^\/api\/computer\/workspaces\/([^/]+)\/revoke$/.exec(path);
    if (remove && method === "POST") {
      const w = owned(remove[1], user);
      transaction(() => {
        run(
          "UPDATE desktop_workspaces SET active=0 WHERE workspace_id=?",
          w.id,
        );
        run(
          "UPDATE agent_access SET state='revoked',version=version+1,updated=? WHERE workspace_id=?",
          clock(),
          w.id,
        );
        run(
          "UPDATE computer_operations SET state='cancelled',updated=? WHERE grant_id IN (SELECT id FROM agent_access WHERE workspace_id=?) AND state IN ('pending','approved')",
          clock(),
          w.id,
        );
        audit(w.id, null, null, "workspace_revoked", "此工作区全部授权已撤销");
      });
      changed();
      json(res, { ok: true });
      return true;
    }
    const live = /^\/api\/computer\/runs\/([^/]+)$/.exec(path);
    if (live && method === "POST") {
      const b = await readJson(req),
        { access } = authorizeRun(live[1], user, b);
      run(
        "UPDATE discussion_jobs SET lease_until=? WHERE id=?",
        clock() + 180000,
        live[1],
      );
      json(res, access);
      return true;
    }
    const op = /^\/api\/computer\/runs\/([^/]+)\/operations$/.exec(path);
    if (op && method === "POST") {
      const b = await readJson(req),
        { job, access } = authorizeRun(op[1], user, b);
      need(
        ["read", "write", "execute", "mcp"].includes(b.kind) &&
          access.rights[b.kind] === true,
        "未授权此操作",
        403,
      );
      need(
        typeof b.summary === "object" &&
          b.summary !== null &&
          JSON.stringify(b.summary).length <= 12000 &&
          typeof b.digest === "string" &&
          /^[a-f0-9]{64}$/.test(b.digest),
        "操作描述无效",
      );
      // The source identity and grant are pinned at enqueue time. Never
      // accept a caller-supplied approval flag, requester or actor kind.
      const needsDecision = b.kind === "execute" || b.kind === "mcp";
      const automatic =
        needsDecision &&
        access.rights.autoApprove === true &&
        (access.handoff !== undefined ||
          !!get(
            `SELECT 1 FROM messages m
             JOIN actors a ON a.id=m.sender_id AND a.kind='human'
             JOIN computer_bindings b ON b.job_id=? AND b.requester_id=m.sender_id
            WHERE m.id=? AND m.channel_id=? AND m.sender_id=?
              AND b.grant_id=? AND b.grant_version=?
              AND NOT EXISTS (SELECT 1 FROM discussion_lineage l WHERE l.message_id=m.id AND l.depth>0)`,
            job.id,
            job.message_id,
            job.channel_id,
            access.ownerId,
            access.grantId,
            access.version,
          ));
      const id = randomUUID(),
        state = needsDecision && !automatic ? "pending" : "approved";
      transaction(() => {
        run(
          "INSERT INTO computer_operations VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          id,
          job.id,
          access.grantId,
          access.version,
          b.kind,
          JSON.stringify(b.summary),
          b.digest,
          state,
          clock(),
          clock() + 600000,
          clock(),
        );
        if (automatic)
          run("INSERT INTO automatic_operations(operation_id) VALUES(?)", id);
        if (state === "pending") {
          run(
            "INSERT INTO operation_approval_reasons VALUES(?,?)",
            id,
            access.approvalReason || "manual",
          );
          run(
            "UPDATE deliveries SET status='awaiting_approval' WHERE message_id=? AND member_id=?",
            job.message_id,
            job.agent_id,
          );
        }
        audit(
          access.workspaceId,
          job.agent_id,
          job.id,
          automatic
            ? "operation_auto_approved"
            : state === "pending"
              ? "command_approval_requested"
              : "operation_requested",
          (automatic
            ? access.handoff
              ? "授权转交任务已自动批准 · "
              : "本人任务已自动批准 · "
            : "") + JSON.stringify(b.summary),
        );
        if (state === "pending")
          messageService.privateMessage({
            agentId: job.agent_id,
            recipientId: access.ownerId,
            sourceChannelId: job.channel_id,
            body:
              get(
                "SELECT language FROM user_profiles WHERE user_id=?",
                access.ownerId,
              )?.language === "en"
                ? "[Approval request] “" +
                  access.name +
                  "” needs approval for a " +
                  (b.kind === "mcp" ? "browser or app action" : "command") +
                  ". Open Notifications → All and select this request. Approval expires in 10 minutes."
                : "[审批提醒] “" +
                  access.name +
                  "”的" +
                  (b.kind === "mcp" ? "浏览器或软件操作" : "命令执行") +
                  "需要你批准。请在 10 分钟内到「通知 → 全部」打开这条申请，核对电脑与操作。",
            requestId: "operation-request-" + id,
            insideTransaction: true,
          });
      });
      changed();
      json(res, {
        id,
        state,
        ...(automatic ? { autoApproved: true } : {}),
        ...(state === "pending"
          ? { approvalReason: access.approvalReason || "manual" }
          : {}),
      });
      return true;
    }
    const operation =
      /^\/api\/computer\/operations\/([^/]+)(?:\/(decision|consume|complete))?$/.exec(
        path,
      );
    if (operation && method === "POST") {
      const b = await readJson(req);
      const o = get(
        "SELECT * FROM computer_operations WHERE id=?",
        operation[1],
      );
      need(o, "操作不存在", 404);
      const g = get("SELECT * FROM agent_access WHERE id=?", o.grant_id),
        w = owned(g.workspace_id, user);
      if (operation[2] === "decision") {
        need(
          o.state === "pending" &&
            o.expires > clock() &&
            g.state === "approved" &&
            g.version === o.grant_version &&
            ["approve", "deny"].includes(b.decision),
          "申请已过期或权限变化",
          409,
        );
        const job = get("SELECT * FROM discussion_jobs WHERE id=?", o.job_id);
        need(
          job &&
            job.owner_id === user.id &&
            job.state === "running" &&
            job.lease_until >= clock() &&
            binding(job.id, job.installation_id).grantId === o.grant_id,
          "任务已结束或授权已变化",
          409,
        );
        run(
          "UPDATE computer_operations SET state=?,updated=? WHERE id=?",
          b.decision === "approve" ? "approved" : "denied",
          clock(),
          o.id,
        );
        audit(
          w.id,
          g.agent_id,
          o.job_id,
          "command_decision",
          b.decision === "approve" ? "已批准本次操作" : "已拒绝本次操作",
        );
        // The approval is resolved now, even if the desktop still has to
        // collect and execute it. Never overwrite a terminal delivery.
        run(
          `UPDATE deliveries SET status=? WHERE message_id=(SELECT message_id FROM discussion_jobs WHERE id=? AND state='running')
           AND member_id=? AND status='awaiting_approval' AND NOT EXISTS(
             SELECT 1 FROM computer_operations WHERE job_id=? AND state='pending' AND expires>?)`,
          b.decision === "approve" ? "running" : "approval_denied",
          o.job_id,
          g.agent_id,
          o.job_id,
          clock(),
        );
        changed();
        json(res, { ok: true });
        return true;
      }
      const { access } = authorizeRun(o.job_id, user, b);
      need(
        access.grantId === o.grant_id && access.version === o.grant_version,
        "授权已变化",
        409,
      );
      if (operation[2] === "consume") {
        need(
          o.state === "approved" &&
            o.expires > clock() &&
            o.digest === b.digest,
          "操作未批准或已执行",
          409,
        );
        run(
          "UPDATE computer_operations SET state='running',updated=? WHERE id=? AND state='approved'",
          clock(),
          o.id,
        );
        audit(
          w.id,
          g.agent_id,
          o.job_id,
          "operation_started",
          JSON.stringify(JSON.parse(o.summary)),
        );
        changed();
        json(res, { ok: true });
        return true;
      }
      if (operation[2] === "complete") {
        need(o.state === "running", "操作未在运行", 409);
        run(
          "UPDATE computer_operations SET state=?,updated=? WHERE id=?",
          b.ok === true ? "completed" : "failed",
          clock(),
          o.id,
        );
        audit(
          w.id,
          g.agent_id,
          o.job_id,
          b.ok === true ? "operation_completed" : "operation_failed",
          typeof b.result === "string" ? b.result.slice(0, 300) : "已结束",
        );
        changed();
        json(res, { ok: true });
        return true;
      }
      json(res, {
        id: o.id,
        state: o.expires <= clock() ? "expired" : o.state,
      });
      return true;
    }
    return false;
  }
  return {
    handle,
    resolve,
    binding,
    pending,
    pendingLinks,
    select,
    selectHandoff: handoffs.select,
    busy,
    pin,
    authorizeRun,
    messageTargets,
    hasEligible: (job) =>
      !!get("SELECT 1 FROM computer_bindings WHERE job_id=?", job.id),
  };
}
