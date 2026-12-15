// History is projected from durable records. Reading or resolving an approval
// never deletes it. Every source is filtered with the current account's ACL.
import { reviewStatus } from "./computer-access.mjs";
export function createNotificationHistory({ db, need, changed, transaction }) {
  const all = (q, ...a) => db.prepare(q).all(...a);
  function list(user) {
    const rows = [];
    for (const n of all(
      "SELECT * FROM friend_requests WHERE recipient_id=?",
      user.id,
    ))
      rows.push({
        key: "friend:" + n.id,
        type: "friend",
        status: n.state,
        body:
          db
            .prepare(
              "SELECT COALESCE(p.display_name,u.name) name FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?",
            )
            .get(n.sender_id)?.name || "",
        channel_id: "",
        sender_id: n.sender_id,
        time: n.created,
        resolved: n.state !== "pending",
      });
    for (const n of all(
      "SELECT a.*,w.channel_id,w.name workspace_name,d.name device_name FROM computer_audit a JOIN desktop_workspaces x ON x.workspace_id=a.workspace_id JOIN workspaces w ON w.id=x.workspace_id JOIN devices d ON d.id=w.device_id JOIN channel_members m ON m.channel_id=w.channel_id AND m.member_id=x.owner_id WHERE x.owner_id=? AND a.kind IN ('grant_requested','grant_approved','grant_revoked','workspace_revoked')",
      user.id,
    ))
      rows.push({
        resolved:
          n.kind !== "grant_requested" ||
          !db
            .prepare(
              "SELECT 1 FROM agent_access g JOIN desktop_workspaces x ON x.workspace_id=g.workspace_id JOIN workspaces w ON w.id=g.workspace_id JOIN devices d ON d.id=w.device_id JOIN channel_members m ON m.channel_id=w.channel_id AND m.member_id=g.agent_id WHERE g.workspace_id=? AND g.agent_id=? AND g.state='pending' AND x.active=1 AND d.revoked=0 AND NOT EXISTS(SELECT 1 FROM computer_audit later WHERE later.workspace_id=g.workspace_id AND later.agent_id=g.agent_id AND later.id>? AND later.kind='grant_requested')",
            )
            .get(n.workspace_id, n.agent_id, n.id),
        key: "access:" + n.id,
        type: "access",
        status: n.kind,
        body: n.summary,
        channel_id: n.channel_id,
        sender_id: n.agent_id || "system",
        time: n.created,
        workspace_id: n.workspace_id,
        workspace_name: n.workspace_name,
        device_name: n.device_name,
      });
    for (const n of all(
      `SELECT o.*,j.channel_id,j.agent_id,g.workspace_id,
          w.name workspace_name,d.name device_name,r.reason,a.operation_id automatic
       FROM computer_operations o JOIN discussion_jobs j ON j.id=o.job_id
       JOIN agent_access g ON g.id=o.grant_id JOIN desktop_workspaces x ON x.workspace_id=g.workspace_id
       JOIN workspaces w ON w.id=x.workspace_id JOIN devices d ON d.id=w.device_id
       JOIN channel_members m ON m.channel_id=w.channel_id AND m.member_id=x.owner_id
       LEFT JOIN operation_approval_reasons r ON r.operation_id=o.id
       LEFT JOIN automatic_operations a ON a.operation_id=o.id
       WHERE x.owner_id=? AND o.kind IN ('execute','mcp')`,
      user.id,
    )) {
      const now = Date.now();
      rows.push({
        resolved:
          n.state !== "pending" ||
          reviewStatus(db, n, now) !== "awaiting_approval",
        key: "operation:" + n.id,
        type: "operation",
        status:
          (n.state === "pending" || n.state === "approved") && n.expires <= now
            ? "expired"
            : n.state,
        body: n.kind === "mcp" ? "MCP" : "Command",
        channel_id: n.channel_id,
        sender_id: n.agent_id,
        time: n.created,
        workspace_id: n.workspace_id,
        workspace_name: n.workspace_name,
        device_name: n.device_name,
        operationId: n.id,
        autoApproved: !!n.automatic,
        ...(n.reason ? { approvalReason: n.reason } : {}),
        summary: JSON.parse(n.summary),
      });
    }
    const read = new Set(
      all("SELECT notice_key FROM notice_reads WHERE user_id=?", user.id).map(
        (r) => r.notice_key,
      ),
    );
    const names = new Map();
    for (const id of new Set(rows.map((n) => n.sender_id))) {
      names.set(
        id,
        db
          .prepare(
            "SELECT COALESCE(p.display_name,u.name,a.name,'') name FROM actors x LEFT JOIN users u ON u.id=x.id LEFT JOIN user_profiles p ON p.user_id=x.id LEFT JOIN agents a ON a.id=x.id WHERE x.id=?",
          )
          .get(id)?.name || "",
      );
    }
    return rows
      .map((n) => ({
        ...n,
        status:
          n.resolved && n.status === "grant_requested"
            ? "grant_closed"
            : n.status,
        id: n.key,
        sender_name: names.get(n.sender_id),
        created: new Date(n.time).toISOString(),
        is_read:
          n.type === "mention" || n.type === "direct" || n.type === "backup"
            ? n.is_read
            : n.resolved || read.has(n.key)
              ? 1
              : 0,
      }))
      .sort((a, b) => b.time - a.time || b.key.localeCompare(a.key));
  }
  async function handle({ path, method, user, req, res, readJson, json, url }) {
    if (path === "/api/notification-history/read-all" && method === "POST") {
      await readJson(req);
      const unread = list(user).filter((n) => !n.is_read);
      transaction(() => {
        const mark = db.prepare(
          "INSERT INTO notice_reads VALUES(?,?,?) ON CONFLICT(user_id,notice_key) DO NOTHING",
        );
        const now = Date.now();
        for (const n of unread) mark.run(user.id, n.key, now);
      });
      changed();
      json(res, {
        ok: true,
        marked: unread.length,
        unread: list(user).filter((n) => !n.is_read).length,
      });
      return true;
    }
    if (path === "/api/notification-history" && method === "GET") {
      const rows = list(user),
        filter = url.searchParams.get("filter"),
        before = url.searchParams.get("before");
      let visible = rows;
      if (before) {
        // Another client may have read the anchor since the previous page.
        const index = rows.findIndex((r) => r.key === before);
        need(index >= 0, "通知游标已失效，请刷新", 409);
        visible = rows.slice(index + 1);
      }
      if (filter === "unread" || filter === "read")
        visible = visible.filter((r) => !!r.is_read === (filter === "read"));
      if (url.searchParams.has("key"))
        visible = visible.filter((r) => r.key === url.searchParams.get("key"));
      const items = visible.slice(0, 30);
      json(res, {
        items,
        next: visible.length > 30 ? items.at(-1).key : null,
        unread: rows.filter((r) => !r.is_read).length,
      });
      return true;
    }
    if (path === "/api/notification-history/read" && method === "POST") {
      const b = await readJson(req),
        items = list(user);
      need(Array.isArray(b.keys) && b.keys.length <= 100, "通知列表无效");
      for (const key of b.keys) {
        const n = items.find((n) => n.key === key);
        need(n, "通知不存在", 404);
      }
      for (const key of b.keys) {
        const n = items.find((n) => n.key === key);
        db.prepare(
          "INSERT INTO notice_reads VALUES(?,?,?) ON CONFLICT(user_id,notice_key) DO NOTHING",
        ).run(user.id, key, Date.now());
        if (n.type === "mention" || n.type === "direct")
          db.prepare(
            "UPDATE notifications SET is_read=1 WHERE id=? AND user_id=?",
          ).run(key.slice(8), user.id);
        if (n.type === "backup")
          db.prepare(
            "UPDATE backup_notices SET is_read=1 WHERE id=? AND owner_id=?",
          ).run(key.slice(7), user.id);
      }
      changed();
      json(res, { ok: true });
      return true;
    }
    return false;
  }
  return { list, handle };
}
