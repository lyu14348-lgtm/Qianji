import { randomUUID, createHash } from "node:crypto";
import { discussionModel } from "../runner/chat-policy.mjs";
import { providerIds } from "../runner/provider-catalog.mjs";
import { reviewStatus } from "./computer-access.mjs";

// Status messages are visible to the requester. Never include raw diagnostics,
// machine details, provider account data or text supplied by the desktop.
const failureAdvice = {
  session_unavailable: [
    "会话暂不可用，请核对电脑与会话绑定，未另开会话。",
    "This chat is unavailable. Check the computer and the linked chat. No new chat was started.",
  ],
  session_busy: [
    "此会话仍在运行，请稍后再试。",
    "This chat is still active. Try again when the current turn finishes.",
  ],
  workspace_unavailable: [
    "项目文件夹不可用。请在执行电脑上打开「电脑与文件夹」，检查或重新选择文件夹。",
    "The project folder is unavailable. Check or reselect it under Computers & folders on the computer running the task.",
  ],
  access_check_failed: [
    "暂时无法核实权限。请检查执行电脑的网络和登录状态，再查看授权。",
    "Access could not be verified. Check the computer’s connection and sign-in status, then review its permissions.",
  ],
  program_unavailable: [
    "所需程序不可用。请确认执行电脑已安装该程序且能正常打开。",
    "The required program is unavailable. Check that it is installed and opens on the computer running the task.",
  ],
  file_unavailable: [
    "无法处理所选文件。请检查文件是否存在、格式是否支持，以及文件是否有更新。",
    "The file could not be processed. Check whether it exists, has a supported format, or has changed.",
  ],
  software_failed: [
    "软件操作未能完成。请先检查应用窗口和当前结果，再决定是否继续。",
    "The app action failed. Check the app window and the result before continuing.",
  ],
  approval_expired: [
    "本次审批已过期。如仍需执行，请回到原会话重新发起申请。",
    "This approval request expired. If still needed, request approval again in the original conversation.",
  ],
  operation_uncertain: [
    "暂时无法确认操作结果。请先在执行电脑上核对，避免重复操作。",
    "The result is uncertain. Check the computer before repeating the action.",
  ],
  region_unavailable: [
    "当前网络地区无法使用这项服务。请选择可用的智能体。",
    "This service is unavailable in your current network region. Choose an available agent.",
  ],
  model_unavailable: [
    "所选模型暂不可用。请在「智能体」中选择其他可用模型。",
    "The selected model is unavailable. Choose another available model under Agents.",
  ],
  quota_unknown: [
    "暂时无法确认会员服务是否可用。请在「智能体」中刷新账号状态。",
    "Subscription availability could not be verified. Refresh the account status under Agents.",
  ],
  quota_exhausted: [
    "当前会员服务已达使用上限。请等待恢复或选择其他可用智能体。",
    "The subscription limit has been reached. Wait for it to reset or choose another available agent.",
  ],
  login_required: [
    "需要重新登录。请在执行电脑上检查智能体账号和千机的登录状态。",
    "Sign-in is required. Check the agent and Qianji sign-ins on the computer running the task.",
  ],
  permission_revoked: [
    "原授权已失效。请让电脑所有人核对当前授权。",
    "The previous authorization is no longer valid. Ask the computer owner to review access.",
  ],
  approval_denied: [
    "这次操作未获批准。请与电脑所有人确认下一步。",
    "This action was not approved. Discuss the next step with the computer owner.",
  ],
  workspace_boundary: [
    "智能体请求了项目范围外或受保护的路径。请确认所选项目和文件夹。",
    "The agent requested a protected path or one outside the project. Check the selected project and folder.",
  ],
  service_rejected: [
    "服务端拒绝了本次请求。请刷新设备与项目列表，确认当前账号仍可使用此目标。",
    "The server rejected this request. Refresh devices and projects, then check access to the selected target.",
  ],
  private_window_open: [
    "电脑上的账号窗口还开着。请先关闭，再重新发起操作。",
    "Close the private sign-in window on the PC and try again.",
  ],
  vault_unavailable: [
    "本机无法使用该登录信息。请在对应电脑的私信中检查账号保险箱、网站别名和智能体填入权限。",
    "Check the account vault, site label and agent permission on the selected computer.",
  ],
  sensitive_input_blocked: [
    "智能体尝试通过普通消息索取敏感信息，已拦截。请使用专用验证表单或在官方页面完成验证。",
    "A request for sensitive input in chat was blocked. Use the secure form or complete verification on the official page.",
  ],
  software_not_requested: [
    "智能体没有发起打开请求，电脑未执行此操作。请说明要打开的软件或网址。",
    "The agent did not request a launch. Specify the app or URL to open.",
  ],
  software_access_missing: [
    "所选目标未提供浏览器与软件操作。请选择已授权的电脑和项目，或在电脑端检查软件授权。",
    "Browser and app access is unavailable for this target. Select an authorized computer and project or check software access on the computer.",
  ],
  tool_not_granted: [
    "智能体请求的工具不在本次任务允许的范围内，该工具未执行。请核对执行方式和项目。",
    "The agent requested a tool outside this task’s scope. That tool was not run. Check the execution mode and project.",
  ],
  launch_unverified: [
    "已发起打开请求，尚未确认窗口。请检查电脑，避免重复打开。",
    "A launch was requested but the window was not verified. Check the computer before retrying.",
  ],
  permission_denied: [
    "当前权限不允许这项操作。请让电脑所有人核对授权范围。",
    "This action is outside the allowed scope. Ask the computer owner to review permissions.",
  ],
  execution_failed: [
    "本次任务未完成。请先在「电脑与文件夹」中查看最近的操作，核对进度。",
    "The task did not finish. Check recent activity under Computers & folders before continuing.",
  ],
  action_format_invalid: [
    "智能体返回的操作格式无效。请核对进度，再把请求拆成更小的步骤。",
    "The agent returned an invalid action. Check progress, then split the request into smaller steps.",
  ],
  context_limit: [
    "本轮内容过长。请核对进度后，精简请求或新建会话继续。",
    "This turn is too long. Check progress, then shorten the request or continue in a new conversation.",
  ],
  step_limit: [
    "本轮已达操作步数上限。请核对已完成的步骤，再说明接下来要做什么。",
    "This turn reached its step limit. Review completed steps and specify what to do next.",
  ],
  reply_timeout: [
    "等待回复超时。请先查看原会话中的进度，再决定是否重试。",
    "The reply timed out. Check progress in the original conversation before retrying.",
  ],
  protocol_rejected: [
    "无法识别智能体的回复。请检查客户端与智能体工具的版本是否兼容。",
    "The reply could not be understood. Check that the app and agent tool versions are compatible.",
  ],
  cli_missing: [
    "未找到智能体工具。请在执行电脑上检查该工具是否已安装。",
    "The agent tool was not found. Check its installation on the computer running the task.",
  ],
  desktop_update_required: [
    "当前电脑客户端不支持这项操作。请先更新千机电脑版。",
    "This action needs a newer version of the desktop app. Update Qianji on the computer.",
  ],
  reply_failed: [
    "未收到有效回复。请先查看原会话中的进度，再决定是否重试。",
    "No valid reply was received. Check the original conversation before retrying.",
  ],
  connection_failed: [
    "未能连接智能体。请检查执行电脑的网络和智能体登录状态。",
    "Could not connect to the agent. Check the computer’s connection and the agent’s sign-in status.",
  ],
  expired: [
    "本次请求已过期。请确认执行电脑在线后，再从原会话发起请求。",
    "This request expired. Check that the computer is online, then ask again in the original conversation.",
  ],
  outcome_unknown: [
    "任务中途失去连接，结果尚未确认。请先核对进度，避免重复执行。",
    "The task connection was lost and the outcome is unknown. Check progress before repeating the task.",
  ],
};

export function discussionDeliveryStatus(
  db,
  messageId,
  memberId,
  status,
  clock = Date.now,
) {
  if (status === "awaiting_approval") {
    const now = clock();
    const request = db
      .prepare(
        `SELECT o.* FROM computer_operations o JOIN discussion_jobs j ON j.id=o.job_id
       WHERE j.message_id=? AND j.agent_id=? AND o.kind IN ('mcp','execute')
       ORDER BY (o.state='pending' AND o.expires>?) DESC,o.created DESC,o.rowid DESC LIMIT 1`,
      )
      .get(messageId, memberId, now);
    if (!request) return "outcome_unknown";
    if (request.state === "cancelled") return "permission_revoked";
    if (request.state === "denied") return "approval_denied";
    return request.state === "pending"
      ? reviewStatus(db, request, now)
      : "running";
  }
  if (status !== "waiting_device") return status;
  const job = db
    .prepare("SELECT * FROM discussion_jobs WHERE message_id=? AND agent_id=?")
    .get(messageId, memberId);
  if (!job) return status;
  if (clock() - job.created > 600000) return "expired";
  const bound = db
    .prepare(
      `SELECT w.device_id,g.rights,g.state,g.version,b.grant_version,x.active,d.revoked
      FROM computer_bindings b JOIN agent_access g ON g.id=b.grant_id
      JOIN workspaces w ON w.id=g.workspace_id JOIN devices d ON d.id=w.device_id
      JOIN desktop_workspaces x ON x.workspace_id=w.id WHERE b.job_id=?`,
    )
    .get(job.id);
  if (
    bound &&
    (bound.revoked ||
      !bound.active ||
      bound.state !== "approved" ||
      bound.version !== bound.grant_version)
  )
    return "permission_revoked";
  const device = bound?.device_id || null;
  const latest = db
    .prepare(
      "SELECT s.value,s.updated,d.capabilities FROM provider_snapshots s JOIN devices d ON d.id=s.device_id JOIN agents a ON a.provider=s.provider WHERE d.user_id=? AND a.id=? AND d.revoked=0 AND d.last_seen>? AND (? IS NULL OR d.id=?) ORDER BY s.updated DESC LIMIT 1",
    )
    .get(job.owner_id, job.agent_id, clock() - 180000, device, device);
  if (!latest || clock() - latest.updated > 180000) return status;
  if (JSON.parse(latest.capabilities).chatProtocol !== 1)
    return "desktop_update_required";
  const caps = JSON.parse(latest.capabilities),
    provider = db
      .prepare("SELECT provider FROM agents WHERE id=?")
      .get(memberId)?.provider;
  if (
    !["codex", "antigravity", "qoder"].includes(provider) &&
    !caps.chatProviders?.includes(provider)
  )
    return "adapter_unavailable";
  if (
    bound &&
    (caps.computerProtocol !== 1 ||
      (JSON.parse(bound.rights).mcp && caps.mcpProtocol !== 1))
  )
    return "desktop_update_required";
  if (
    job &&
    db.prepare("SELECT provider FROM agents WHERE id=?").get(memberId)
      ?.provider === "qoder" &&
    !JSON.parse(latest.capabilities).chatProviders?.includes("qoder")
  )
    return "desktop_update_required";
  const snapshot = JSON.parse(latest.value);
  if (snapshot.status === "login_required") return "waiting_login";
  if (snapshot.status === "not_installed") return "cli_missing";
  if (!["authenticated_subscription", "connected"].includes(snapshot.status))
    return "connection_failed";
  return "queued";
}

// Conversation leases cannot create tasks, authorize a workspace or operate a computer.
export function createDiscussions({
  db,
  transaction,
  need,
  messageService,
  changed,
  clock = Date.now,
  computerAccess,
  sessions,
}) {
  const get = (sql, ...a) => db.prepare(sql).get(...a),
    all = (sql, ...a) => db.prepare(sql).all(...a),
    run = (sql, ...a) => db.prepare(sql).run(...a);
  function notifyFailure(job, state) {
    const source = get(
      "SELECT sender_id FROM messages WHERE id=?",
      get(
        "SELECT root_id FROM discussion_lineage WHERE message_id=?",
        job.message_id,
      )?.root_id || job.message_id,
    );
    const recipient =
      source && get("SELECT id FROM users WHERE id=?", source.sender_id);
    if (
      recipient &&
      get(
        "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
        job.channel_id,
        job.agent_id,
      ) &&
      !get(
        "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
        job.channel_id,
      ) &&
      get(
        "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
        job.channel_id,
        recipient.id,
      )
    ) {
      const en =
        get("SELECT language FROM user_profiles WHERE user_id=?", recipient.id)
          ?.language === "en";
      const advice = failureAdvice[state] || failureAdvice.reply_failed;
      messageService.privateMessage({
        agentId: job.agent_id,
        recipientId: recipient.id,
        sourceChannelId: job.channel_id,
        body: en ? "[Task status] " + advice[1] : "[任务状态] " + advice[0],
        requestId: "failure-" + job.id,
        insideTransaction: true,
      });
    }
  }
  function enqueue(
    message,
    computerTarget,
    discussionOnly = false,
    parentJobId = null,
  ) {
    if (message.deduplicated) return;
    const human =
      get("SELECT kind FROM actors WHERE id=?", message.sender_id)?.kind ===
      "human";
    const lineage = get(
      "SELECT * FROM discussion_lineage WHERE message_id=?",
      message.id,
    );
    if (!human && (!lineage || lineage.depth > 1)) return;
    // An enabled project agreement retains ownership of its discussion/task flow.
    if (
      get(
        "SELECT 1 FROM automation_policies WHERE channel_id=? AND enabled=1",
        message.channel_id,
      )
    ) {
      need(
        !computerTarget,
        "此项目已启用自动协作，请在协作任务中指定执行电脑",
        409,
      );
      need(
        !discussionOnly,
        "此项目已启用自动协作，请先暂停自动协作再使用仅讨论",
        409,
      );
      return;
    }
    const channel = get(
      "SELECT c.kind,s.owner_id FROM channels c LEFT JOIN channel_settings s ON s.channel_id=c.id WHERE c.id=?",
      message.channel_id,
    );
    const targets = new Set();
    // Plain group conversation addresses the agents in that group. Explicit
    // mentions remain the complete audience, including a human-only mention.
    if (channel.kind === "group" && message.mentions.length === 0)
      for (const row of all(
        "SELECT a.id FROM agents a JOIN channel_members m ON m.member_id=a.id WHERE m.channel_id=?",
        message.channel_id,
      ))
        targets.add(row.id);
    for (const mention of message.mentions) {
      if (mention.kind === "all")
        for (const r of all(
          "SELECT a.id FROM agents a JOIN channel_members m ON m.member_id=a.id WHERE m.channel_id=?",
          message.channel_id,
        ))
          targets.add(r.id);
      else if (get("SELECT 1 FROM agents WHERE id=?", mention.memberId))
        targets.add(mention.memberId);
    }
    if (channel.kind === "direct")
      for (const r of all(
        "SELECT a.id FROM agents a JOIN channel_members m ON m.member_id=a.id WHERE m.channel_id=?",
        message.channel_id,
      ))
        targets.add(r.id);
    const broadcast =
      message.mentions.some((m) => m.kind === "all") ||
      (!message.mentions.length &&
        /^\s*[@＠](?:所有人|everyone|all)(?![a-z0-9_])/iu.test(message.body));
    if (computerTarget) {
      need(
        human &&
          !broadcast &&
          targets.has(computerTarget.agentId) &&
          (!message.mentions.length || targets.size === 1),
        "指定的电脑与 @ 的智能体不一致，请重新选择",
        409,
      );
      targets.clear();
      targets.add(computerTarget.agentId);
    }
    // Group discussion and agent-to-agent follow-ups must not cause duplicate
    // computer effects. Named agents can work together with separate grants.
    const canOperate =
      human &&
      !discussionOnly &&
      !broadcast &&
      (targets.size === 1 || message.mentions.length > 0);
    for (const agentId of targets) {
      if (agentId === message.sender_id) continue;
      if (
        !human &&
        get(
          "SELECT COUNT(*) n FROM discussion_jobs j WHERE j.message_id=? OR j.message_id IN (SELECT message_id FROM discussion_lineage WHERE root_id=?)",
          lineage.root_id,
          lineage.root_id,
        ).n >= 6
      )
        break;
      const a = get(
        "SELECT a.*,c.owner_id FROM agents a LEFT JOIN agent_catalog c ON c.agent_id=a.id WHERE a.id=?",
        agentId,
      );
      const selected = canOperate
        ? computerAccess?.select(message, agentId, computerTarget)
        : !human &&
            parentJobId &&
            targets.size === 1 &&
            !broadcast &&
            !discussionOnly
          ? computerAccess?.selectHandoff(parentJobId, message, agentId)
          : null;
      const ownerId = selected?.owner_id || a.owner_id || channel.owner_id;
      if (!ownerId) continue;
      let state = providerIds.includes(a.provider)
        ? "waiting_device"
        : "adapter_unavailable";
      if (
        state === "waiting_device" &&
        get(
          "SELECT COUNT(*) n FROM discussion_jobs WHERE owner_id=? AND agent_id=? AND created>? AND state<>'adapter_unavailable'",
          ownerId,
          agentId,
          clock() - 3600000,
        ).n >= 60
      )
        state = "discussion_limit";
      const jobId = randomUUID();
      const inserted = run(
        "INSERT OR IGNORE INTO discussion_jobs(id,message_id,channel_id,agent_id,owner_id,state,created,updated) VALUES(?,?,?,?,?,?,?,?)",
        jobId,
        message.id,
        message.channel_id,
        agentId,
        ownerId,
        state,
        clock(),
        clock(),
      );
      if (inserted.changes) {
        if (selected)
          computerAccess.pin(jobId, selected, selected.requester_id);
        sessions?.pin(jobId, message, agentId, selected);
      }
      run(
        "INSERT INTO deliveries VALUES(?,?,?) ON CONFLICT(message_id,member_id) DO UPDATE SET status=excluded.status",
        message.id,
        agentId,
        state,
      );
    }
  }
  function authorized(job, user) {
    need(job && job.owner_id === user.id, "回复不存在", 404);
    need(
      get(
        "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
        job.channel_id,
        user.id,
      ) &&
        get(
          "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
          job.channel_id,
          job.agent_id,
        ) &&
        !get(
          "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
          job.channel_id,
        ),
      "会话授权已变化",
      409,
    );
  }
  async function handle({ path, method, user, req, res, readJson, json }) {
    if (path === "/api/discussions/request-replies" && method === "POST") {
      const b = await readJson(req),
        source = get("SELECT * FROM messages WHERE id=?", b.messageId);
      need(
        source &&
          source.sender_id === user.id &&
          get(
            "SELECT 1 FROM channels c JOIN channel_members m ON m.channel_id=c.id WHERE c.id=? AND c.kind='group' AND m.member_id=?",
            source.channel_id,
            user.id,
          ),
        "只能邀请智能体回应你在项目群中的消息",
        404,
      );
      need(
        !get(
          "SELECT 1 FROM channel_settings WHERE channel_id=? AND dissolved=1",
          source.channel_id,
        ),
        "项目群已解散",
        409,
      );
      const requested = transaction(() => {
        if (get("SELECT 1 FROM discussion_jobs WHERE message_id=?", source.id))
          return false;
        // A request for a reply to a historical message never upgrades it
        // into an operation on a newly authorized computer.
        enqueue(messageService.shape(source), undefined, true);
        need(
          get("SELECT 1 FROM discussion_jobs WHERE message_id=?", source.id),
          "此消息未进入回复队列，请检查群内智能体与自动协作设置",
          409,
        );
        return true;
      });
      if (requested) changed();
      json(res, { requested });
      return true;
    }
    if (path === "/api/discussions/claim" && method === "POST") {
      const b = await readJson(req);
      need(
        typeof b.installationId === "string" &&
          /^[a-f0-9-]{36}$/.test(b.installationId),
        "电脑标识无效",
      );
      const client = get(
        "SELECT * FROM client_devices WHERE id=? AND user_id=? AND kind='desktop'",
        b.installationId,
        user.id,
      );
      need(client, "请在已登录的桌面客户端连接智能体", 403);
      const before = get("SELECT total_changes() n").n;
      const result = transaction(() => {
        // Expired claims are not silently replayed: a provider may already have consumed a turn.
        for (const j of all(
          "SELECT * FROM discussion_jobs WHERE owner_id=? AND state='running' AND lease_until<?",
          user.id,
          clock(),
        )) {
          run(
            "UPDATE discussion_jobs SET state='outcome_unknown',updated=? WHERE id=?",
            clock(),
            j.id,
          );
          run(
            "UPDATE deliveries SET status='outcome_unknown' WHERE message_id=? AND member_id=?",
            j.message_id,
            j.agent_id,
          );
          notifyFailure(j, "outcome_unknown");
        }
        if (
          get(
            "SELECT COUNT(*) n FROM discussion_jobs WHERE owner_id=? AND state='running'",
            user.id,
          ).n >= 3
        )
          return null;
        // Filter before the page limit. An offline PC may have a full queue
        // of its own. An active PC must still reach its own pinned tasks.
        // Unbound conversations keep the owner-wide provider lock. Two
        // explicitly isolated PC workspaces cannot share a local CLI session.
        const jobs = all(
          `SELECT j.* FROM discussion_jobs j JOIN messages m ON m.id=j.message_id
           JOIN agents candidate ON candidate.id=j.agent_id
           LEFT JOIN computer_bindings binding ON binding.job_id=j.id
           LEFT JOIN agent_access grant_row ON grant_row.id=binding.grant_id
           LEFT JOIN desktop_workspaces assigned ON assigned.workspace_id=grant_row.workspace_id
           WHERE j.owner_id=? AND j.state='waiting_device' AND
           (j.created<? OR (
             (binding.job_id IS NULL OR assigned.installation_id=?)
             AND NOT EXISTS (
               SELECT 1 FROM discussion_jobs active
               JOIN agents a ON a.id=active.agent_id
               LEFT JOIN computer_bindings bound ON bound.job_id=active.id
               WHERE active.owner_id=j.owner_id AND active.state='running'
                 AND a.provider=candidate.provider
                 AND (binding.job_id IS NULL OR bound.job_id IS NULL OR active.installation_id=?)
             )
           ))
           ORDER BY j.created,m.seq,j.rowid LIMIT 50`,
          user.id,
          clock() - 600000,
          b.installationId,
          b.installationId,
        );
        for (const job of jobs) {
          if (clock() - job.created > 600000) {
            run(
              "UPDATE discussion_jobs SET state='expired',updated=? WHERE id=?",
              clock(),
              job.id,
            );
            run(
              "UPDATE deliveries SET status='expired' WHERE message_id=? AND member_id=?",
              job.message_id,
              job.agent_id,
            );
            notifyFailure(job, "expired");
            continue;
          }
          try {
            authorized(job, user);
          } catch {
            run(
              "UPDATE discussion_jobs SET state='cancelled',updated=? WHERE id=?",
              clock(),
              job.id,
            );
            continue;
          }
          const agent = get("SELECT * FROM agents WHERE id=?", job.agent_id);
          const deviceKey =
            "desktop-" +
            createHash("sha256")
              .update(user.id + ":" + b.installationId)
              .digest("hex")
              .slice(0, 40);
          const deviceId = get(
            "SELECT id FROM devices WHERE user_id=? AND token_hash=? AND revoked=0",
            user.id,
            "desktop-discovery:" + deviceKey,
          )?.id;
          const snap =
            deviceId &&
            get(
              "SELECT value,updated FROM provider_snapshots WHERE device_id=? AND provider=?",
              deviceId,
              agent.provider,
            );
          if (!snap || clock() - snap.updated > 180000) continue;
          if (
            !JSON.parse(
              get("SELECT capabilities FROM devices WHERE id=?", deviceId)
                .capabilities,
            ).chatProviders?.includes(agent.provider)
          )
            continue;
          if (
            agent.provider === "qoder" &&
            !JSON.parse(
              get("SELECT capabilities FROM devices WHERE id=?", deviceId)
                .capabilities,
            ).chatProviders?.includes("qoder")
          )
            continue;
          const snapshot = JSON.parse(snap.value);
          if (
            agent.provider === "codex"
              ? snapshot.status !== "authenticated_subscription"
              : snapshot.status !== "connected"
          )
            continue;
          const pref = get(
            "SELECT * FROM agent_preferences WHERE user_id=? AND agent_id=?",
            user.id,
            agent.id,
          );
          const model = discussionModel(snapshot.models, pref, agent.provider);
          if (!model) continue;
          const capable =
            JSON.parse(
              get("SELECT capabilities FROM devices WHERE id=?", deviceId)
                .capabilities,
            ).computerProtocol === 1;
          let scopedAccess = null;
          if (capable) {
            try {
              scopedAccess =
                computerAccess?.resolve(job, b.installationId) || null;
            } catch (error) {
              if (error.status !== 409) throw error;
              run(
                "UPDATE discussion_jobs SET state='permission_revoked',updated=? WHERE id=?",
                clock(),
                job.id,
              );
              run(
                "UPDATE deliveries SET status='permission_revoked' WHERE message_id=? AND member_id=?",
                job.message_id,
                job.agent_id,
              );
              notifyFailure(job, "permission_revoked");
              continue;
            }
          }
          if (
            scopedAccess?.rights.mcp &&
            JSON.parse(
              get("SELECT capabilities FROM devices WHERE id=?", deviceId)
                .capabilities,
            ).mcpProtocol !== 1
          )
            continue;
          if (computerAccess?.hasEligible(job) && (!capable || !scopedAccess))
            continue;
          // Pin the desktop lease in the same transaction that checks conflicts.
          if (
            scopedAccess &&
            computerAccess.busy(scopedAccess, b.installationId)
          )
            continue;
          function skip(state) {
            run(
              "UPDATE discussion_jobs SET state=?,updated=? WHERE id=?",
              state,
              clock(),
              job.id,
            );
            run(
              "UPDATE deliveries SET status=? WHERE message_id=? AND member_id=?",
              state,
              job.message_id,
              job.agent_id,
            );
            notifyFailure(job, state);
          }
          const context = [];
          let bytes = 0;
          const sourceRow = get(
            "SELECT * FROM messages WHERE id=?",
            job.message_id,
          );
          let session;
          try {
            session = sessions?.forJob(job, sourceRow, scopedAccess, deviceId);
          } catch (error) {
            if (![403, 404, 409].includes(error.status)) throw error;
            skip("session_unavailable");
            continue;
          }
          // A delegated job needs both the originating instruction and its reply.
          // Do not infer the owner's request from the newest messages in a busy group.
          const rootId = scopedAccess?.handoff?.rootMessageId;
          const rootRow =
            rootId &&
            get(
              "SELECT * FROM messages WHERE id=? AND channel_id=?",
              rootId,
              job.channel_id,
            );
          if (
            rootId &&
            (!rootRow || (session && !sessions.visible(session, rootRow)))
          ) {
            skip("session_unavailable");
            continue;
          }
          const candidates = [
            sourceRow,
            ...(rootRow ? [rootRow] : []),
            ...(session
              ? sessions.history(sourceRow, rootRow)
              : all(
                  "SELECT * FROM messages WHERE channel_id=? AND id<>? AND id IS NOT ? ORDER BY seq DESC LIMIT ?",
                  job.channel_id,
                  job.message_id,
                  rootId || null,
                  rootRow ? 28 : 29,
                )),
          ];
          for (const row of candidates) {
            if (context.length >= 30) break;
            if (
              session &&
              row.id !== sourceRow.id &&
              !sessions.visible(session, row)
            )
              continue;
            const m = messageService.shape(row);
            const size = JSON.stringify(m).length;
            if (bytes + size > (scopedAccess ? 14000 : 55000)) {
              if (row === sourceRow || row === rootRow) break;
              continue;
            }
            bytes += size;
            context.push(m);
          }
          if (context.length < (rootRow ? 2 : 1)) {
            skip("context_limit");
            continue;
          }
          const lease = randomUUID();
          run(
            "UPDATE discussion_jobs SET state='running',installation_id=?,lease_id=?,lease_until=?,updated=? WHERE id=?",
            b.installationId,
            lease,
            clock() + 180000,
            clock(),
            job.id,
          );
          run(
            "UPDATE deliveries SET status='running' WHERE message_id=? AND member_id=?",
            job.message_id,
            job.agent_id,
          );
          context.sort((a, b) => a.seq - b.seq);
          run(
            "UPDATE discussion_jobs SET context_ids=? WHERE id=?",
            JSON.stringify(context.map((m) => m.id)),
            job.id,
          );
          return {
            id: job.id,
            leaseId: lease,
            agentId: agent.id,
            name: agent.name,
            role:
              get(
                "SELECT role FROM channel_roles WHERE channel_id=? AND agent_id=?",
                job.channel_id,
                agent.id,
              )?.role ||
              agent.role ||
              "",
            provider: agent.provider,
            model,
            channelId: job.channel_id,
            sourceMessageId: job.message_id,
            session,
            context,
            participants: all(
              "SELECT a.id,COALESCE(p.display_name,u.name,g.name,'') name,a.kind FROM actors a JOIN channel_members m ON m.member_id=a.id LEFT JOIN users u ON u.id=a.id LEFT JOIN user_profiles p ON p.user_id=a.id LEFT JOIN agents g ON g.id=a.id WHERE m.channel_id=?",
              job.channel_id,
            ),
            requesterId: sourceRow.sender_id,
            discussionDepth:
              get(
                "SELECT depth FROM discussion_lineage WHERE message_id=?",
                job.message_id,
              )?.depth || 0,
            computerAccess: scopedAccess,
          };
        }
        return null;
      });
      if (get("SELECT total_changes() n").n !== before) changed();
      json(res, { job: result });
      return true;
    }
    const privateMessage =
      /^\/api\/discussions\/([^/]+)\/private-message$/.exec(path);
    if (privateMessage && method === "POST") {
      const b = await readJson(req),
        job = get(
          "SELECT * FROM discussion_jobs WHERE id=?",
          privateMessage[1],
        );
      authorized(job, user);
      need(
        job.state === "running" &&
          job.lease_until >= clock() &&
          job.lease_id === b.leaseId &&
          job.installation_id === b.installationId,
        "回复租约无效",
        409,
      );
      const source = get("SELECT * FROM messages WHERE id=?", job.message_id);
      need(
        source.sender_id === b.recipientId &&
          get("SELECT 1 FROM users WHERE id=?", b.recipientId),
        "只能私信本轮发起讨论的人类",
        403,
      );
      need(
        typeof b.body === "string" && b.body.trim() && b.body.length <= 8000,
        "私信内容无效",
      );
      const result = transaction(() => {
        const sent = messageService.privateMessage({
          agentId: job.agent_id,
          recipientId: b.recipientId,
          sourceChannelId: job.channel_id,
          body: b.body,
          requestId: "private-" + job.id,
          insideTransaction: true,
        });
        if (
          get("SELECT kind FROM channels WHERE id=?", job.channel_id).kind ===
          "group"
        )
          messageService.send({
            channelId: job.channel_id,
            senderId: job.agent_id,
            body: "已向本轮发起人发送私信，请在消息列表查看。",
            requestId: "private-receipt-" + job.id,
            insideTransaction: true,
          });
        return sent;
      });
      changed();
      json(res, result);
      return true;
    }
    const mark = /^\/api\/discussions\/([^/]+)\/(read|heartbeat)$/.exec(path);
    if (mark && method === "POST") {
      const b = await readJson(req),
        job = get("SELECT * FROM discussion_jobs WHERE id=?", mark[1]);
      authorized(job, user);
      need(
        job.state === "running" &&
          job.lease_until >= clock() &&
          b.leaseId === job.lease_id &&
          b.installationId === job.installation_id,
        "回复租约无效",
        409,
      );
      if (mark[2] === "heartbeat") {
        run(
          "UPDATE discussion_jobs SET lease_until=? WHERE id=?",
          clock() + 180000,
          job.id,
        );
        json(res, { ok: true });
        return true;
      }
      const count = transaction(() =>
        messageService.markRead(
          job.channel_id,
          job.agent_id,
          JSON.parse(job.context_ids),
        ),
      );
      if (count) changed();
      json(res, { ok: true });
      return true;
    }
    const match = /^\/api\/discussions\/([^/]+)\/complete$/.exec(path);
    if (match && method === "POST") {
      const b = await readJson(req),
        job = get("SELECT * FROM discussion_jobs WHERE id=?", match[1]);
      authorized(job, user);
      need(
        b.leaseId === job.lease_id && b.installationId === job.installation_id,
        "回复租约无效",
        409,
      );
      if (job.state === "replied") {
        json(res, { ok: true, deduplicated: true });
        return true;
      }
      need(
        job.state === "running" && job.lease_until >= clock(),
        "回复租约已过期，请核对原电脑",
        409,
      );
      need(
        typeof b.body === "string" &&
          b.body.length <= 16000 &&
          typeof b.read === "boolean" &&
          typeof b.ok === "boolean",
        "回复无效",
      );
      transaction(() => {
        if (b.ok && sessions?.currentLinkValid(job) === false) {
          b.ok = false;
          b.reason = "session_unavailable";
        }
        if (b.read)
          messageService.markRead(
            job.channel_id,
            job.agent_id,
            b.accessCheck === true
              ? [job.message_id]
              : JSON.parse(job.context_ids),
          );
        if (b.ok) {
          need(b.read && b.body.trim(), "智能体未返回有效内容");
          const target =
            typeof b.replyToAgentId === "string" &&
            get(
              "SELECT a.* FROM agents a JOIN channel_members m ON m.member_id=a.id WHERE a.id=? AND m.channel_id=? AND a.id<>?",
              b.replyToAgentId,
              job.channel_id,
              job.agent_id,
            );
          const prefix = target ? "@" + target.name + " " : "";
          const sent = messageService.send({
            channelId: job.channel_id,
            senderId: job.agent_id,
            body: prefix + b.body.slice(0, 16000 - prefix.length),
            mentions: target
              ? [
                  {
                    kind: "member",
                    memberId: target.id,
                    start: 0,
                    end: prefix.length - 1,
                  },
                ]
              : [],
            requestId: "discussion-" + job.id,
            insideTransaction: true,
          });
          sessions?.finish(job, sent.id, b.sessionStatus);
          const parent = get(
            "SELECT * FROM discussion_lineage WHERE message_id=?",
            job.message_id,
          );
          if (
            target &&
            (!parent || parent.depth < 1) &&
            get("SELECT kind FROM channels WHERE id=?", job.channel_id).kind ===
              "group"
          ) {
            run(
              "INSERT INTO discussion_lineage VALUES(?,?,?)",
              sent.id,
              parent?.root_id || job.message_id,
              (parent?.depth || 0) + 1,
            );
            enqueue(sent, undefined, false, job.id);
          }
        }
        const state = b.ok
          ? "replied"
          : [
                "region_unavailable",
                "session_unavailable",
                "session_busy",
                "model_unavailable",
                "quota_unknown",
                "quota_exhausted",
                "login_required",
                "permission_revoked",
                "approval_denied",
                "workspace_boundary",
                "service_rejected",
                "sensitive_input_blocked",
                "private_window_open",
                "vault_unavailable",
                "software_not_requested",
                "software_access_missing",
                "tool_not_granted",
                "launch_unverified",
                "permission_denied",
                "execution_failed",
                "workspace_unavailable",
                "access_check_failed",
                "program_unavailable",
                "file_unavailable",
                "software_failed",
                "approval_expired",
                "operation_uncertain",
                "action_format_invalid",
                "context_limit",
                "step_limit",
                "reply_timeout",
                "protocol_rejected",
                "cli_missing",
                "desktop_update_required",
              ].includes(b.reason)
            ? b.reason
            : b.read
              ? "reply_failed"
              : "connection_failed";
        run(
          "UPDATE discussion_jobs SET state=?,updated=? WHERE id=?",
          state,
          clock(),
          job.id,
        );
        if (!b.ok) notifyFailure(job, state);
        run(
          "UPDATE deliveries SET status=? WHERE message_id=? AND member_id=?",
          state,
          job.message_id,
          job.agent_id,
        );
      });
      changed();
      json(res, { ok: true });
      return true;
    }
    return false;
  }
  return { enqueue, handle };
}
