// A group reply gets computer access only along one owner-approved edge.
// The source is a real human turn with a pinned grant, never text in a reply.
export function createGroupHandoffs({
  db,
  candidates,
  effectiveMode,
  rightsOf,
  need,
  audit,
}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  db.exec(`
    CREATE TABLE IF NOT EXISTS group_handoff_rules(
      channel_id TEXT NOT NULL REFERENCES channels(id),
      from_grant TEXT NOT NULL REFERENCES agent_access(id),
      to_grant TEXT NOT NULL REFERENCES agent_access(id),
      from_version INTEGER NOT NULL, to_version INTEGER NOT NULL,
      from_approval INTEGER NOT NULL, to_approval INTEGER NOT NULL,
      version INTEGER NOT NULL, enabled INTEGER NOT NULL, auto_approve INTEGER NOT NULL,
      after_seq INTEGER NOT NULL,
      CHECK(from_grant<>to_grant), PRIMARY KEY(channel_id,from_grant,to_grant));
    CREATE TABLE IF NOT EXISTS group_handoff_jobs(
      job_id TEXT PRIMARY KEY REFERENCES computer_bindings(job_id) ON DELETE CASCADE,
      parent_id TEXT NOT NULL UNIQUE REFERENCES computer_bindings(job_id),
      root_id TEXT NOT NULL UNIQUE REFERENCES messages(id),
      rule_version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS operation_approval_reasons(
      operation_id TEXT PRIMARY KEY REFERENCES computer_operations(id) ON DELETE CASCADE,
      reason TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS handoff_member_removed AFTER DELETE ON channel_members
    BEGIN
      UPDATE group_handoff_rules SET enabled=0,auto_approve=0,version=version+1
      WHERE channel_id=OLD.channel_id AND enabled=1 AND EXISTS(
        SELECT 1 FROM agent_access g JOIN desktop_workspaces w ON w.workspace_id=g.workspace_id
        WHERE g.id IN (from_grant,to_grant) AND OLD.member_id IN (g.agent_id,w.owner_id));
    END;
    CREATE TRIGGER IF NOT EXISTS handoff_grant_updated AFTER UPDATE OF version ON agent_access
    BEGIN
      UPDATE group_handoff_rules SET enabled=0,auto_approve=0,version=version+1
      WHERE enabled=1 AND OLD.id IN (from_grant,to_grant);
    END;
    CREATE TRIGGER IF NOT EXISTS handoff_rule_updated AFTER UPDATE OF version ON group_handoff_rules
    BEGIN
      UPDATE computer_operations SET state='cancelled',updated=CAST(unixepoch('subsec')*1000 AS INTEGER)
      WHERE grant_id=OLD.to_grant AND state IN ('approved','pending') AND job_id IN (
        SELECT h.job_id FROM group_handoff_jobs h
        JOIN computer_bindings p ON p.job_id=h.parent_id
        JOIN discussion_jobs j ON j.id=h.job_id
        WHERE p.grant_id=OLD.from_grant AND h.rule_version=OLD.version AND j.channel_id=OLD.channel_id);
    END;
  `);
  function pair(from, to) {
    if (
      !from ||
      !to ||
      from.grant_id === to.grant_id ||
      from.workspace_id !== to.workspace_id ||
      from.channel_id !== to.channel_id ||
      from.owner_id !== to.owner_id ||
      from.owner_id !== from.requester_id ||
      to.owner_id !== to.requester_id ||
      from.source_channel !== from.channel_id ||
      to.source_channel !== to.channel_id
    )
      return null;
    const source = rightsOf(JSON.parse(from.rights));
    const dest = rightsOf(JSON.parse(to.rights));
    const shared = {};
    for (const key of ["read", "write", "execute", "mcp"])
      shared[key] = source[key] && dest[key];
    if (!Object.values(shared).some(Boolean)) return null;
    const rule = get(
      "SELECT * FROM group_handoff_rules WHERE channel_id=? AND from_grant=? AND to_grant=?",
      from.channel_id,
      from.grant_id,
      to.grant_id,
    );
    const enabled =
      rule?.enabled === 1 &&
      rule.from_version === from.version &&
      rule.to_version === to.version &&
      rule.from_approval === from.approval_version &&
      rule.to_approval === to.approval_version;
    const canAutoApprove =
      (shared.execute || shared.mcp) &&
      effectiveMode(from, source) &&
      effectiveMode(to, dest);
    return {
      shared,
      after: rule?.after_seq,
      view: {
        fromAgentId: from.agent_id,
        fromAgentName: from.agent_name,
        fromGrantVersion: from.version,
        version: rule?.version || 0,
        enabled,
        canAutoApprove,
        autoApprove: enabled && canAutoApprove && rule.auto_approve === 1,
      },
    };
  }
  const isGroup = (channel) =>
    get("SELECT 1 FROM channels WHERE id=? AND kind='group'", channel);
  function describe(to, rows) {
    if (
      to.owner_id !== to.requester_id ||
      to.channel_id !== to.source_channel ||
      !isGroup(to.channel_id)
    )
      return {};
    const handoffs = rows.map((from) => pair(from, to)?.view).filter(Boolean);
    return handoffs.length ? { handoffs } : {};
  }
  function set(user, b) {
    need(
      [b.channelId, b.workspaceId, b.fromAgentId, b.agentId].every(
        (v) => typeof v === "string" && v.length && v.length <= 128,
      ) &&
        [b.version, b.grantVersion, b.fromGrantVersion].every(
          (v) => Number.isSafeInteger(v) && v >= 0,
        ) &&
        typeof b.enabled === "boolean" &&
        typeof b.autoApprove === "boolean" &&
        (!b.autoApprove || b.enabled),
      "请核对转交设置",
    );
    need(
      !b.enabled || b.confirmHandoff === true,
      "请明确确认转交的智能体和文件夹",
      409,
    );
    need(
      !b.autoApprove || b.confirmAutoApprove === true,
      "请单独确认转交任务的自动审批范围",
      409,
    );
    need(isGroup(b.channelId), "仅限项目群", 409);
    const rows = candidates(b.channelId, user.id).filter(
      (r) => r.workspace_id === b.workspaceId,
    );
    const from = rows.find((r) => r.agent_id === b.fromAgentId);
    const to = rows.find((r) => r.agent_id === b.agentId);
    need(
      from && to && from.owner_id === user.id && to.owner_id === user.id,
      "只有电脑所有人可以授权同一项目内的智能体转交",
      403,
    );
    const p = pair(from, to);
    need(
      p &&
        p.view.version === b.version &&
        from.version === b.fromGrantVersion &&
        to.version === b.grantVersion,
      "授权或转交设置已变化，请刷新",
      409,
    );
    need(
      !b.autoApprove || p.view.canAutoApprove,
      "请先为双方开启本群自动审批，并核对共同权限",
      409,
    );
    run(
      `INSERT INTO group_handoff_rules VALUES(?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(seq),0) FROM messages))
      ON CONFLICT(channel_id,from_grant,to_grant) DO UPDATE SET
        from_version=excluded.from_version,to_version=excluded.to_version,
        from_approval=excluded.from_approval,to_approval=excluded.to_approval,
        version=excluded.version,enabled=excluded.enabled,auto_approve=excluded.auto_approve,after_seq=excluded.after_seq`,
      b.channelId,
      from.grant_id,
      to.grant_id,
      from.version,
      to.version,
      from.approval_version,
      to.approval_version,
      b.version + 1,
      Number(b.enabled),
      Number(b.autoApprove),
    );
    audit(
      to.workspace_id,
      to.agent_id,
      null,
      "group_handoff_updated",
      from.agent_name +
        " → " +
        to.agent_name +
        (b.enabled
          ? b.autoApprove
            ? " 已允许转交并自动审批"
            : " 已允许转交，命令与软件操作逐次确认"
          : " 已停止转交"),
    );
    return to;
  }
  function resetApproval(channelId, grantId) {
    run(
      "UPDATE group_handoff_rules SET enabled=0,auto_approve=0,version=version+1 WHERE enabled=1 AND channel_id=? AND ? IN (from_grant,to_grant)",
      channelId,
      grantId,
    );
  }
  function routes(parentId, childId = null, preview = false) {
    const parent = get(
      `SELECT j.agent_id,j.owner_id,j.channel_id,j.state,m.seq,m.id root_id,b.grant_id,b.grant_version
      FROM discussion_jobs j JOIN computer_bindings b ON b.job_id=j.id AND b.requester_id=j.owner_id
      JOIN messages m ON m.id=j.message_id AND m.sender_id=j.owner_id AND m.channel_id=j.channel_id
      JOIN actors a ON a.id=m.sender_id AND a.kind='human'
      JOIN channels c ON c.id=j.channel_id AND c.kind='group'
      WHERE j.id=? AND NOT EXISTS (SELECT 1 FROM discussion_lineage l WHERE l.message_id=m.id)
        AND NOT EXISTS (SELECT 1 FROM group_handoff_jobs h WHERE h.root_id=m.id AND h.job_id IS NOT ?)`,
      parentId,
      childId,
    );
    if (
      !parent ||
      (childId
        ? parent.state !== "replied"
        : parent.state !== "running" &&
          !(preview && parent.state === "waiting_device"))
    )
      return [];
    const rows = candidates(parent.channel_id, parent.owner_id);
    const from = rows.find(
      (r) =>
        r.grant_id === parent.grant_id &&
        r.version === parent.grant_version &&
        r.agent_id === parent.agent_id,
    );
    const choices = [];
    for (const to of rows) {
      const p = pair(from, to);
      if (
        !p?.view.enabled ||
        parent.seq <= p.after ||
        get(
          "SELECT 1 FROM discussion_jobs WHERE message_id=? AND agent_id=?",
          parent.root_id,
          to.agent_id,
        )
      )
        continue;
      choices.push({
        ...to,
        handoff: {
          ...p.view,
          parentId,
          rootId: parent.root_id,
          shared: p.shared,
        },
      });
    }
    return choices;
  }
  function select(parentId, message, agentId, childId = null) {
    const row = routes(parentId, childId).find((r) => r.agent_id === agentId);
    if (!row) return null;
    const valid = get(
      `SELECT 1 FROM messages m JOIN discussion_lineage l ON l.message_id=m.id
      WHERE m.id=? AND m.channel_id=? AND l.depth=1 AND l.root_id=? AND m.sender_id=?`,
      message.id,
      row.channel_id,
      row.handoff.rootId,
      row.handoff.fromAgentId,
    );
    return valid ? row : null;
  }
  function pin(jobId, selected) {
    const h = selected.handoff;
    if (!h) return;
    run(
      "INSERT INTO group_handoff_jobs VALUES(?,?,?,?)",
      jobId,
      h.parentId,
      h.rootId,
      h.version,
    );
    audit(
      selected.workspace_id,
      selected.agent_id,
      jobId,
      "group_handoff_received",
      h.fromAgentName + " 转交至 " + selected.agent_name,
    );
  }
  function targets(jobId) {
    return routes(jobId, null, true).map((r) => ({
      agentId: r.agent_id,
      agentName: r.agent_name,
      autoApprove: r.handoff.autoApprove,
    }));
  }
  return { set, describe, select, pin, targets, resetApproval };
}
