import { randomUUID, createHash } from "node:crypto";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const hex = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function createVerificationService({
  db,
  transaction,
  need,
  changed,
  messageService,
  clock = Date.now,
  commands,
}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    all = (sql, ...args) => db.prepare(sql).all(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  const workspace = (id) =>
    get(
      "SELECT w.*,d.user_id owner_id,d.revoked FROM workspaces w JOIN devices d ON d.id=w.device_id WHERE w.id=?",
      id,
    );
  const policy = (id) =>
    get("SELECT * FROM verification_profiles WHERE workspace_id=?", id);
  const bound = (id) =>
    get("SELECT * FROM run_verifications WHERE run_id=?", id);
  const member = (channel, user) =>
    !!get(
      "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
      channel,
      user,
    );
  const shape = (w, p, user) => ({
    workspaceId: w.id,
    workspaceName: w.name,
    deviceId: w.device_id,
    ownerId: w.owner_id,
    canManage: user?.id === w.owner_id,
    version: p?.version || 0,
    enabled: p?.enabled === 1,
    autoAccept: p?.auto_accept === 1,
    profile: p ? JSON.parse(p.metadata) : null,
  });
  function metadata(body) {
    need(
      body &&
        body.revision === 1 &&
        typeof body.id === "string" &&
        /^[a-zA-Z0-9_-]{1,60}$/.test(body.id) &&
        typeof body.name === "string" &&
        body.name.trim() &&
        body.name.length <= 100 &&
        hex(body.profileHash) &&
        Array.isArray(body.sources) &&
        body.sources.length > 0 &&
        body.sources.length <= 50 &&
        body.sources.every((p) => typeof p === "string" && p.length <= 500) &&
        Array.isArray(body.checks) &&
        body.checks.length > 0 &&
        body.checks.length <= 30 &&
        Number.isInteger(body.timeoutMs) &&
        body.timeoutMs >= 1000 &&
        body.timeoutMs <= 600000 &&
        Number.isInteger(body.maxBytes) &&
        body.maxBytes >= 1 &&
        body.maxBytes <= 536870912 &&
        Number.isInteger(body.maxFiles) &&
        body.maxFiles >= 1 &&
        body.maxFiles <= 10000,
      "核验配置摘要无效",
    );
    const checks = body.checks.map((c) => {
      need(
        c &&
          typeof c.id === "string" &&
          /^[a-zA-Z0-9_-]{1,60}$/.test(c.id) &&
          typeof c.name === "string" &&
          c.name.trim() &&
          c.name.length <= 120 &&
          ["test", "build", "artifact_check"].includes(c.kind),
        "核验检查项无效",
      );
      return { id: c.id, name: c.name, kind: c.kind };
    });
    need(
      new Set(checks.map((c) => c.id)).size === checks.length,
      "核验检查项不能重复",
    );
    return {
      id: body.id,
      name: body.name,
      profileHash: body.profileHash,
      revision: 1,
      sources: body.sources,
      checks,
      timeoutMs: body.timeoutMs,
      maxBytes: body.maxBytes,
      maxFiles: body.maxFiles,
    };
  }
  function reserve(task, runId, workspaceId) {
    const p = policy(workspaceId);
    if (!p?.enabled || commands.authority(task).access_mode === "discussion")
      return;
    run(
      "INSERT INTO run_verifications VALUES(?,?,?,?,?,?,?,?,?,'pending',0,NULL,?,?)",
      runId,
      task.id,
      workspaceId,
      randomUUID(),
      p.version,
      p.profile_hash,
      p.metadata,
      p.auto_accept,
      1,
      clock(),
      clock(),
    );
  }
  function currentAuthorized(id) {
    const b = bound(id),
      p = b && policy(b.workspace_id);
    return !!(
      b &&
      p?.enabled &&
      p.version === b.policy_version &&
      p.profile_hash === b.profile_hash
    );
  }
  function assertAuthorized(id) {
    const b = bound(id);
    if (b?.started)
      need(currentAuthorized(id), "自动核验授权已变化，请停止核验", 409);
  }
  function assignment(id) {
    const b = bound(id);
    return b
      ? {
          id: b.verification_id,
          profileHash: b.profile_hash,
          policyVersion: b.policy_version,
          checks: JSON.parse(b.metadata).checks,
        }
      : null;
  }
  function start(r, body) {
    const b = bound(r.id);
    need(
      b &&
        b.state === "pending" &&
        currentAuthorized(r.id) &&
        body.verificationId === b.verification_id &&
        body.profileHash === b.profile_hash &&
        body.policyVersion === b.policy_version &&
        body.workTurnEndedVerified === true,
      "自动核验未获授权或原工作回合尚未结束",
      409,
    );
    run(
      "UPDATE run_verifications SET state='running',started=?,updated=? WHERE run_id=?",
      clock(),
      clock(),
      r.id,
    );
    run(
      "UPDATE tasks SET state='verifying',version=version+1,updated=? WHERE id=?",
      clock(),
      r.task_id,
    );
    messageService.notice(
      r.channel_id,
      `任务“${r.title}”开始独立自动核验，按电脑所有人预先批准的检查执行。`,
      "verification-start-" + r.id,
    );
    return {
      accepted: true,
      runId: r.id,
      fence: r.fence,
      verificationId: b.verification_id,
    };
  }
  function assess(r, value) {
    const b = bound(r.id);
    if (!b) return { autoAccepted: false, status: "not_configured" };
    const allowed = [
      "source",
      "revision",
      "verificationId",
      "runId",
      "fence",
      "workspaceId",
      "profileHash",
      "policyVersion",
      "status",
      "subjectHash",
      "fileCount",
      "bytes",
      "snapshotRef",
      "checks",
      "startedAt",
      "finishedAt",
      "isolationPolicyHash",
      "error",
      "evidenceHash",
    ];
    const meta = JSON.parse(b.metadata);
    let valid =
      value &&
      typeof value === "object" &&
      Object.keys(value).every((k) => allowed.includes(k)) &&
      value.source === "trusted_local_verifier_v1" &&
      value.revision === 1 &&
      value.verificationId === b.verification_id &&
      value.runId === r.id &&
      value.fence === r.fence &&
      value.workspaceId === b.workspace_id &&
      value.profileHash === b.profile_hash &&
      value.policyVersion === b.policy_version &&
      ["passed", "failed", "unavailable", "aborted", "unknown"].includes(
        value.status,
      ) &&
      Number.isInteger(value.fileCount) &&
      value.fileCount >= 0 &&
      value.fileCount <= meta.maxFiles &&
      Number.isInteger(value.bytes) &&
      value.bytes >= 0 &&
      value.bytes <= meta.maxBytes &&
      Array.isArray(value.checks) &&
      value.checks.length <= meta.checks.length &&
      hex(value.evidenceHash);
    if (valid) {
      const { evidenceHash, ...content } = value;
      valid = digest(JSON.stringify(content)) === evidenceHash;
    }
    const begin =
        typeof value?.startedAt === "string"
          ? Date.parse(value.startedAt)
          : NaN,
      end =
        typeof value?.finishedAt === "string"
          ? Date.parse(value.finishedAt)
          : NaN;
    valid =
      valid &&
      Number.isFinite(begin) &&
      Number.isFinite(end) &&
      end >= begin &&
      begin >= r.created - 30000 &&
      end <= clock() + 30000 &&
      end - begin <= meta.timeoutMs + 30000 &&
      (value.subjectHash === null || hex(value.subjectHash)) &&
      (value.isolationPolicyHash === null || hex(value.isolationPolicyHash)) &&
      (value.snapshotRef === null ||
        (typeof value.snapshotRef === "string" &&
          /^snapshot-[a-f0-9-]{36}$/.test(value.snapshotRef))) &&
      (value.error === null ||
        (typeof value.error === "string" &&
          /^[A-Z0-9_]{1,100}$/.test(value.error)));
    if (valid) {
      const ids = new Set();
      for (const c of value.checks) {
        if (!c || typeof c !== "object") {
          valid = false;
          break;
        }
        const expected = meta.checks.find((x) => x.id === c.id);
        if (
          !expected ||
          ids.has(c.id) ||
          expected.kind !== c.kind ||
          !["passed", "failed"].includes(c.status) ||
          !hex(c.evidenceHash) ||
          !Object.keys(c).every((k) =>
            [
              "id",
              "kind",
              "status",
              "exitCode",
              "stdoutHash",
              "stderrHash",
              "evidenceHash",
            ].includes(k),
          ) ||
          (c.exitCode !== null && !Number.isInteger(c.exitCode)) ||
          (c.status === "passed" && c.exitCode !== 0) ||
          ["stdoutHash", "stderrHash"].some(
            (k) => c[k] !== undefined && c[k] !== null && !hex(c[k]),
          )
        ) {
          valid = false;
          break;
        }
        ids.add(c.id);
      }
    }
    if (valid && value.status === "passed")
      valid =
        b.started > 0 &&
        value.checks.length === meta.checks.length &&
        value.checks.every((c) => c.status === "passed" && c.exitCode === 0) &&
        value.fileCount > 0 &&
        hex(value.subjectHash) &&
        typeof value.snapshotRef === "string" &&
        /^snapshot-[a-f0-9-]{36}$/.test(value.snapshotRef) &&
        (!meta.checks.some((c) => c.kind !== "artifact_check") ||
          hex(value.isolationPolicyHash));
    const status = !currentAuthorized(r.id)
      ? "stale"
      : valid
        ? value.status
        : "invalid";
    const stored = valid ? JSON.stringify(value) : null;
    run(
      "UPDATE run_verifications SET state=?,receipt=?,updated=? WHERE run_id=?",
      status,
      stored,
      clock(),
      r.id,
    );
    const passed = status === "passed";
    if (b.started || value)
      messageService.notice(
        r.channel_id,
        `任务“${r.title}”的独立核验${passed ? "通过所配置的检查" : status === "failed" ? "未通过检查" : status === "unknown" ? "运行状态待核实" : "尚未获得有效结果"}${passed && b.auto_accept ? "，已按电脑所有人的授权采用自动结果" : "，保留人工核对入口"}。这不代表整个项目已完成验收。`,
        "verification-result-" + r.id,
      );
    return {
      autoAccepted: passed && b.auto_accept === 1,
      status,
      processUnknown: !!(b.started && (!valid || value?.status === "unknown")),
    };
  }
  function latest(taskId) {
    const b = get(
      "SELECT v.*,d.name device_name FROM run_verifications v JOIN task_runs r ON r.id=v.run_id JOIN devices d ON d.id=r.device_id WHERE v.task_id=? ORDER BY v.updated DESC,v.rowid DESC LIMIT 1",
      taskId,
    );
    return b
      ? {
          id: b.verification_id,
          state: b.state,
          profile: JSON.parse(b.metadata),
          autoAccept: !!b.auto_accept,
          deviceName: b.device_name,
          receipt: b.receipt ? JSON.parse(b.receipt) : null,
        }
      : null;
  }
  async function handle({
    path,
    method,
    user,
    device,
    req,
    res,
    readJson,
    json,
  }) {
    const register =
      /^\/api\/runner\/workspaces\/([^/]+)\/verification-profile$/.exec(path);
    if (register && device) {
      const w = workspace(register[1]);
      need(
        w &&
          w.device_id === device.id &&
          w.owner_id === device.user_id &&
          !w.revoked &&
          member(w.channel_id, device.user_id),
        "无法访问此工作区",
        404,
      );
      const old = policy(w.id);
      if (method === "GET") {
        json(res, shape(w, old, { id: device.user_id }));
        return true;
      }
      if (method === "POST") {
        const body = await readJson(req);
        need(
          body.epoch === device.epoch && body.version === (old?.version || 0),
          "核验配置已更新，请重新读取",
          409,
        );
        const meta = metadata(body.profile);
        const result = transaction(() => {
          if (
            old?.profile_hash === meta.profileHash &&
            old.metadata === JSON.stringify(meta)
          )
            return shape(w, old, { id: device.user_id });
          run(
            "INSERT INTO verification_profiles VALUES(?,?,?,?,?,0,0,?,?) ON CONFLICT(workspace_id) DO UPDATE SET version=excluded.version,profile_hash=excluded.profile_hash,metadata=excluded.metadata,enabled=0,auto_accept=0,updated=excluded.updated",
            w.id,
            device.id,
            (old?.version || 0) + 1,
            meta.profileHash,
            JSON.stringify(meta),
            device.user_id,
            clock(),
          );
          messageService.notice(
            w.channel_id,
            `电脑所有人登记了“${w.name}”的核验配置“${meta.name}”，启用及自动采用结果需另行确认。`,
            "verification-profile-" + w.id + "-" + ((old?.version || 0) + 1),
          );
          return shape(w, policy(w.id), { id: device.user_id });
        });
        changed();
        json(res, result);
        return true;
      }
    }
    if (!user) return false;
    const list = /^\/api\/channels\/([^/]+)\/verification$/.exec(path);
    if (list && method === "GET") {
      need(member(list[1], user.id), "无法访问此项目", 404);
      json(
        res,
        all(
          "SELECT w.*,d.user_id owner_id FROM workspaces w JOIN devices d ON d.id=w.device_id WHERE w.channel_id=?",
          list[1],
        ).map((w) => shape(w, policy(w.id), user)),
      );
      return true;
    }
    const edit = /^\/api\/workspaces\/([^/]+)\/verification$/.exec(path);
    if (edit && method === "PUT") {
      const w = workspace(edit[1]),
        p = w && policy(w.id);
      need(
        w && w.owner_id === user.id && member(w.channel_id, user.id),
        "只有实际电脑所有人可以更改自动核验授权",
        403,
      );
      need(p, "请先在本机登记可信核验配置", 409);
      const b = await readJson(req);
      need(
        b.version === p.version &&
          b.profileHash === p.profile_hash &&
          typeof b.enabled === "boolean" &&
          typeof b.autoAccept === "boolean",
        "核验配置版本或授权格式已变化",
        409,
      );
      transaction(() => {
        run(
          "UPDATE verification_profiles SET enabled=?,auto_accept=?,version=version+1,updated=? WHERE workspace_id=?",
          b.enabled ? 1 : 0,
          b.enabled && b.autoAccept ? 1 : 0,
          clock(),
          w.id,
        );
        messageService.notice(
          w.channel_id,
          `电脑所有人已${b.enabled ? "启用" : "停用"}“${w.name}”的自动核验；${b.enabled && b.autoAccept ? "通过指定检查后可自动放行此任务" : "结果仍需人类确认"}。`,
          "verification-policy-" + w.id + "-" + (p.version + 1),
        );
      });
      changed();
      json(res, shape(w, policy(w.id), user));
      return true;
    }
    return false;
  }
  return {
    handle,
    reserve,
    assignment,
    start,
    assertAuthorized,
    currentAuthorized,
    wasStarted: (id) => !!bound(id)?.started,
    assess,
    latest,
    reconcile: (id) =>
      run(
        "UPDATE run_verifications SET state='aborted',updated=? WHERE run_id=?",
        clock(),
        id,
      ),
  };
}
