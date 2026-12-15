import { randomBytes, randomUUID, createHash } from "node:crypto";
import { discoverProvider } from "../runner/discovery.mjs";
import { LoginBroker } from "../runner/login-broker.mjs";
import { createScheduler } from "./scheduler.mjs";
import { avatarPayload, desktopLabels } from "./community.mjs";
import { createCollaboration } from "./collaboration.mjs";
import { createCommandAuthority } from "./command-authority.mjs";
import { createVerificationService } from "./verification.mjs";

const digest = (v) => createHash("sha256").update(v).digest("hex");
import { providerIds } from "../runner/provider-catalog.mjs";
const providers = providerIds;
const statuses = [
  "connected",
  "not_installed",
  "adapter_pending",
  "configuration_required",
  "connection_failed",
  "timeout",
  "login_required",
  "authenticated_subscription",
  "authenticated_other",
];

/** Device authority, discovery snapshots, DAGs and fenced leases; never runs shell code. */
export function createControlPlane({
  backups,
  db,
  transaction,
  need,
  changed,
  discover = discoverProvider,
  clock = Date.now,
  maxConcurrent = 3,
  localDiscovery = true,
  loginFactory,
  messageService,
  isolationVerifier,
}) {
  const logins = new LoginBroker({ factory: loginFactory, clock });
  const commands = createCommandAuthority({
    db,
    transaction,
    need,
    changed,
    clock,
    messageService,
  });
  const verification = createVerificationService({
    db,
    transaction,
    need,
    changed,
    messageService,
    clock,
    commands,
  });
  const collaboration = createCollaboration({
    db,
    transaction,
    need,
    messageService,
    changed,
    clock,
    commands,
  });
  const scheduler = createScheduler({
    db,
    transaction,
    need,
    messageService,
    changed,
    clock,
    maxConcurrent,
    isolationVerifier,
    collaboration,
    commands,
    verification,
  });
  collaboration.setScheduler(scheduler);
  const coordinationTimer = setInterval(() => {
    try {
      scheduler.dispatch();
    } catch {
      console.error("协调检查暂时失败，保留现有任务状态。");
    }
  }, 5000);
  coordinationTimer.unref();
  const get = (sql, ...args) => db.prepare(sql).get(...args),
    all = (sql, ...args) => db.prepare(sql).all(...args),
    run = (sql, ...args) => db.prepare(sql).run(...args);
  const member = (channel, id) =>
    !!get(
      "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
      channel,
      id,
    );
  const channelFor = (id, user) => {
    const c = get("SELECT * FROM channels WHERE id=?", id);
    need(c && member(id, user.id), "无法访问此会话", 404);
    return c;
  };
  const ownedDevice = (id, user) => {
    const d = get(
      "SELECT * FROM devices WHERE id=? AND user_id=? AND revoked=0",
      id,
      user.id,
    );
    need(d, "设备不可访问", 404);
    return d;
  };
  const online = (d) => !d.revoked && clock() - d.last_seen < 45000;
  const safeDevice = (d) => ({
    id: d.id,
    name: d.name,
    ownerId: d.user_id,
    platform: d.platform,
    release: d.release,
    epoch: d.epoch,
    online: online(d),
    revoked: !!d.revoked,
    lastSeen: d.last_seen,
    capabilities: JSON.parse(d.capabilities),
  });
  const safeTask = (t) => ({
    ...t,
    verification: verification.latest(t.id),
    purpose: collaboration.job(t.id)?.purpose || "work",
    blocker:
      get("SELECT code,message FROM task_blockers WHERE task_id=?", t.id) ||
      null,
    dependencies: all(
      "SELECT depends_on FROM task_dependencies WHERE task_id=?",
      t.id,
    ).map((r) => r.depends_on),
    runs: all(
      "SELECT r.id,r.device_id,r.workspace_id,r.state,r.fence,r.lease_until,b.model,b.provider,d.name device_name FROM task_runs r LEFT JOIN run_bindings b ON b.run_id=r.id JOIN devices d ON d.id=r.device_id WHERE r.task_id=? ORDER BY r.created",
      t.id,
    ),
  });
  const taskFor = (id, user) => {
    const t = get("SELECT * FROM tasks WHERE id=?", id);
    need(t, "任务不存在", 404);
    channelFor(t.channel_id, user);
    return t;
  };
  const taskEvent = (id, actor, kind, details = {}) =>
    run(
      "INSERT INTO task_events(task_id,actor_id,kind,details,created) VALUES(?,?,?,?,?)",
      id,
      actor,
      kind,
      JSON.stringify(details),
      clock(),
    );
  function validateSnapshot(s) {
    need(
      s &&
        (providers.includes(s.provider) ||
          (typeof s.provider === "string" &&
            !!get("SELECT 1 FROM agents WHERE provider=?", s.provider))) &&
        statuses.includes(s.status) &&
        typeof s.capturedAt === "string" &&
        Number.isFinite(Date.parse(s.capturedAt)),
      "能力快照格式无效",
    );
    need(
      Array.isArray(s.models) &&
        s.models.length <= 500 &&
        Array.isArray(s.quota) &&
        s.quota.length <= 100,
      "能力快照过大",
    );
    need(s.allowExtraCost === false, "默认不允许额外收费");
    need(
      !s.models.some(
        (m) => !m || typeof m.id !== "string" || m.id.length > 200,
      ) && !s.quota.some((q) => !q || typeof q !== "object"),
      "模型标识无效",
    );
  }
  function snapshotFor(deviceId, provider) {
    const row = get(
      "SELECT * FROM provider_snapshots WHERE device_id=? AND provider=?",
      deviceId,
      provider,
    );
    return row
      ? {
          ...JSON.parse(row.value),
          stale: clock() - row.updated > 300000,
          deviceId,
        }
      : null;
  }
  function projectSnapshot(s) {
    validateSnapshot(s);
    const text = (v, max = 200) =>
      typeof v === "string" ? v.slice(0, max) : null;
    const window = (v) =>
      v && typeof v === "object"
        ? {
            remainingPercent:
              typeof v.remainingPercent === "number" &&
              v.remainingPercent >= 0 &&
              v.remainingPercent <= 100
                ? v.remainingPercent
                : null,
            resetsAt:
              typeof v.resetsAt === "string" &&
              Number.isFinite(Date.parse(v.resetsAt))
                ? v.resetsAt
                : null,
            windowMinutes: Number.isFinite(v.windowMinutes)
              ? v.windowMinutes
              : null,
          }
        : null;
    return {
      provider: s.provider,
      status: s.status,
      plan: text(s.plan, 80),
      capturedAt: s.capturedAt,
      allowExtraCost: false,
      version: text(s.version, 100),
      source:
        s.source === "official_app_server"
          ? "official_app_server"
          : "registered_runner",
      accountRef:
        typeof s.accountRef === "string" &&
        /^acct_[a-f0-9]{64}$/.test(s.accountRef)
          ? s.accountRef
          : null,
      models: s.models.map((m) => ({
        id: m.id,
        name: text(m.name) || m.id,
        isDefault: m.isDefault === true,
      })),
      quota: s.quota.map((q) => ({
        id: text(q.id) || "unknown",
        name: text(q.name) || "未知额度池",
        primary: window(q.primary),
        secondary: window(q.secondary),
      })),
      modelError: text(s.modelError, 60),
      quotaError: text(s.quotaError, 60),
      reason: text(s.reason, 250),
      capabilities: {
        execution: "unverified",
        toolBridge: "unverified",
        nativeDelegation: "unverified",
      },
      noExtraCostVerified:
        s.noExtraCostVerified === true &&
        s.billingControl?.source === "official_cli" &&
        s.billingControl?.disabled === true,
      billingControl:
        s.billingControl?.source === "official_cli"
          ? {
              source: "official_cli",
              disabled: s.billingControl.disabled === true,
            }
          : null,
    };
  }
  function readProfiles(user) {
    return all(
      "SELECT a.* FROM agents a LEFT JOIN agent_catalog c ON c.agent_id=a.id WHERE c.owner_id IS NULL OR c.owner_id=? OR EXISTS(SELECT 1 FROM channel_members mine JOIN channel_members agent ON mine.channel_id=agent.channel_id WHERE mine.member_id=? AND agent.member_id=a.id)",
      user.id,
      user.id,
    ).map((agent) => {
      const snapshots = all(
        "SELECT s.*,d.id device_id,d.name device_name FROM provider_snapshots s JOIN devices d ON d.id=s.device_id WHERE d.user_id=? AND d.revoked=0 AND s.provider=? ORDER BY s.updated DESC",
        user.id,
        agent.provider,
      ).map((s) => ({
        ...JSON.parse(s.value),
        deviceId: s.device_id,
        deviceName: s.device_name,
        stale: clock() - s.updated > 300000,
      }));
      const pref = get(
        "SELECT * FROM agent_preferences WHERE user_id=? AND agent_id=?",
        user.id,
        agent.id,
      );
      return {
        agentId: agent.id,
        provider: agent.provider,
        snapshots,
        selection: {
          mode: pref?.mode || "auto",
          model: pref?.model || null,
          version: pref?.version || 0,
        },
      };
    });
  }
  function expireLeases() {
    return scheduler.sweep();
  }
  async function handle({ req, res, user, path, method, url, json, readJson }) {
    const runnerRoute = path.startsWith("/api/runner/");
    if (runnerRoute) {
      if (path === "/api/runner/pair" && method === "POST") {
        const b = await readJson(req);
        need(
          typeof b.code === "string" &&
            b.code.length <= 150 &&
            typeof b.name === "string" &&
            b.name.trim().length > 0 &&
            b.name.length <= 60,
          "配对信息无效",
        );
        need(
          ["win32", "linux", "darwin"].includes(b.platform) &&
            typeof b.release === "string" &&
            b.release.length < 150,
          "设备系统信息无效",
        );
        const id = randomUUID(),
          token = randomBytes(32).toString("base64url");
        transaction(() => {
          const code = digest(b.code);
          const pairing = get(
            "SELECT * FROM device_pairings WHERE code_hash=? AND used=0 AND expires>?",
            code,
            clock(),
          );
          need(pairing, "配对口令无效、已使用或已过期", 410);
          run("UPDATE device_pairings SET used=1 WHERE code_hash=?", code);
          run(
            "INSERT INTO devices(id,user_id,name,platform,release,token_hash,last_seen,capabilities) VALUES(?,?,?,?,?,?,?,?)",
            id,
            pairing.user_id,
            b.name.trim(),
            b.platform,
            b.release,
            digest(token),
            clock(),
            JSON.stringify({
              isolation: "unverified",
              executionAllowed: false,
            }),
          );
        });
        changed();
        json(res, { deviceId: id, token, epoch: 1 }, 201);
        return true;
      }
      const bearer = /^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(
        String(req.headers.authorization || ""),
      )?.[1];
      const device =
        bearer &&
        get(
          "SELECT * FROM devices WHERE token_hash=? AND revoked=0",
          digest(bearer),
        );
      need(device, "执行端认证失效，请重新配对", 401);
      if (
        backups &&
        (await backups.handle({
          req,
          res,
          user: null,
          device,
          path,
          method,
          url,
          json,
          readJson,
        }))
      )
        return true;
      if (
        await verification.handle({
          req,
          res,
          user: null,
          device,
          path,
          method,
          readJson,
          json,
        })
      )
        return true;
      if (path === "/api/runner/agents" && method === "GET") {
        json(
          res,
          all(
            "SELECT a.id,a.name,a.provider,c.adapter,c.command_name commandName FROM agents a LEFT JOIN agent_catalog c ON c.agent_id=a.id WHERE c.owner_id=? OR c.owner_id IS NULL",
            device.user_id,
          ),
        );
        return true;
      }
      if (path === "/api/runner/agent-icons" && method === "POST") {
        const b = await readJson(req);
        need(
          b.epoch === device.epoch &&
            typeof b.agentId === "string" &&
            b.icon?.source === "local_manifest",
          "图标请求无效",
        );
        const catalog = get(
          "SELECT * FROM agent_catalog WHERE agent_id=? AND owner_id=?",
          b.agentId,
          device.user_id,
        );
        need(catalog, "此智能体不属于执行端账号", 403);
        if (
          get(
            "SELECT origin FROM agent_logo_origins WHERE agent_id=?",
            b.agentId,
          )?.origin === "user_upload"
        ) {
          json(res, { retainedCustomAvatar: true });
          return true;
        }
        const image = avatarPayload(b.icon, need),
          id = randomUUID();
        const existing = catalog.avatar_source?.startsWith("/api/avatars/")
          ? get(
              "SELECT bytes FROM avatar_images WHERE id=?",
              catalog.avatar_source.split("/").pop(),
            )
          : null;
        if (existing && Buffer.from(existing.bytes).equals(image.bytes)) {
          json(res, { unchanged: true });
          return true;
        }
        run(
          "INSERT INTO avatar_images VALUES(?,?,?,?,?)",
          id,
          b.agentId,
          image.mime,
          image.bytes,
          clock(),
        );
        run(
          "UPDATE agent_catalog SET avatar_source=? WHERE agent_id=?",
          "/api/avatars/" + id,
          b.agentId,
        );
        run(
          "INSERT INTO agent_logo_origins VALUES(?,'local_manifest') ON CONFLICT(agent_id) DO UPDATE SET origin=excluded.origin",
          b.agentId,
        );
        changed();
        json(res, { updated: true });
        return true;
      }
      if (
        await scheduler.handle({
          req,
          res,
          user: null,
          device,
          path,
          method,
          url,
          json,
          readJson,
        })
      )
        return true;
      if (path === "/api/runner/projects" && method === "GET") {
        json(
          res,
          all(
            "SELECT c.id,c.name FROM channels c JOIN channel_members cm ON cm.channel_id=c.id WHERE cm.member_id=? AND c.kind='group'",
            device.user_id,
          ),
        );
        return true;
      }
      if (path === "/api/runner/heartbeat" && method === "POST") {
        const b = await readJson(req);
        need(b.epoch === device.epoch, "设备连接版本已失效", 409);
        run("UPDATE devices SET last_seen=? WHERE id=?", clock(), device.id);
        expireLeases();
        json(res, {
          ok: true,
          epoch: device.epoch,
          executionAllowed: false,
          cancelRuns: all(
            "SELECT id FROM task_runs WHERE device_id=? AND state IN ('cancel_requested','outcome_unknown')",
            device.id,
          ).map((r) => r.id),
        });
        return true;
      }
      if (path === "/api/runner/snapshots" && method === "POST") {
        const b = await readJson(req);
        need(b.epoch === device.epoch, "设备连接版本已失效", 409);
        const snapshot = projectSnapshot(b.snapshot);
        run(
          "INSERT INTO provider_snapshots VALUES(?,?,?,?) ON CONFLICT(device_id,provider) DO UPDATE SET value=excluded.value,updated=excluded.updated",
          device.id,
          b.snapshot.provider,
          JSON.stringify(snapshot),
          clock(),
        );
        changed();
        json(res, { ok: true });
        return true;
      }
      if (path === "/api/runner/workspaces" && method === "GET") {
        json(
          res,
          all(
            "SELECT w.*,g.version grantVersion,g.enabled grantEnabled FROM workspaces w LEFT JOIN execution_grants g ON g.workspace_id=w.id JOIN channel_members cm ON cm.channel_id=w.channel_id AND cm.member_id=? WHERE w.device_id=?",
            device.user_id,
            device.id,
          ),
        );
        return true;
      }
      if (path === "/api/runner/workspaces" && method === "POST") {
        const b = await readJson(req);
        need(b.epoch === device.epoch, "设备连接版本已失效", 409);
        need(
          typeof b.path === "string" &&
            b.path.length > 0 &&
            b.path.length < 1000 &&
            typeof b.name === "string" &&
            b.name.length > 0 &&
            b.name.length <= 100,
          "工作区信息无效",
        );
        need(
          member(b.channelId, device.user_id),
          "设备所有者无权授权此项目",
          403,
        );
        const prior = get(
          "SELECT * FROM workspaces WHERE device_id=? AND channel_id=? AND path=?",
          device.id,
          b.channelId,
          b.path,
        );
        const id = prior?.id || randomUUID();
        if (!prior)
          run(
            "INSERT INTO workspaces VALUES(?,?,?,?,?,?)",
            id,
            device.id,
            b.channelId,
            b.name,
            b.path,
            new Date(clock()).toISOString(),
          );
        changed();
        json(res, { id }, prior ? 200 : 201);
        return true;
      }
      // No claim endpoint until execution isolation and account binding are actually verified.
      json(res, { error: "此执行能力尚未通过准入验证" }, 409);
      return true;
    }
    if (!user) return false;
    if (
      await verification.handle({
        req,
        res,
        user,
        device: null,
        path,
        method,
        readJson,
        json,
      })
    )
      return true;
    if (await commands.handle({ req, res, user, path, method, readJson, json }))
      return true;
    if (
      await collaboration.handle({
        req,
        res,
        user,
        path,
        method,
        readJson,
        json,
      })
    )
      return true;
    if (
      await scheduler.handle({
        req,
        res,
        user,
        device: null,
        path,
        method,
        url,
        json,
        readJson,
      })
    )
      return true;
    if (path === "/api/devices" && method === "GET") {
      json(
        res,
        all("SELECT * FROM devices WHERE user_id=?", user.id).map(safeDevice),
      );
      return true;
    }
    if (path === "/api/devices/pairing" && method === "POST") {
      const code = randomBytes(24).toString("base64url"),
        expires = clock() + 600000;
      run(
        "INSERT INTO device_pairings VALUES(?,?,?,0)",
        digest(code),
        user.id,
        expires,
      );
      json(res, { code, expires }, 201);
      return true;
    }
    const deviceMatch = /^\/api\/devices\/([^/]+)$/.exec(path);
    if (deviceMatch && method === "DELETE") {
      const d = ownedDevice(deviceMatch[1], user);
      transaction(() => {
        run("UPDATE devices SET revoked=1,epoch=epoch+1 WHERE id=?", d.id);
        for (const r of all(
          "SELECT * FROM task_runs WHERE device_id=? AND state IN ('running','cancel_requested')",
          d.id,
        )) {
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
          taskEvent(r.task_id, user.id, "device.revoked", {
            deviceId: d.id,
            runId: r.id,
          });
        }
      });
      changed();
      json(res, { ok: true });
      return true;
    }
    if (path === "/api/agent-profiles/desktop-sync" && method === "POST") {
      const b = await readJson(req);
      need(
        typeof b.installationId === "string" &&
          /^[a-f0-9-]{36}$/i.test(b.installationId),
        "设备标识无效",
      );
      const client = get(
        "SELECT * FROM client_devices WHERE id=? AND user_id=? AND kind='desktop'",
        b.installationId,
        user.id,
      );
      need(client, "请先登记本机客户端", 403);
      need(
        Array.isArray(b.snapshots) && b.snapshots.length <= providers.length,
        "快照数量无效",
      );
      const snapshots = b.snapshots.map((s) => {
        need(providers.includes(s?.provider), "不支持的CLI类型");
        return projectSnapshot(s);
      });
      need(
        new Set(snapshots.map((s) => s.provider)).size === snapshots.length,
        "重复的CLI快照",
      );
      const { deviceId: id, name: displayName } = desktopLabels(
        db,
        user.id,
      ).get(b.installationId);
      transaction(() => {
        run(
          "INSERT INTO devices(id,user_id,name,platform,release,token_hash,last_seen,capabilities) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,platform=excluded.platform,last_seen=excluded.last_seen,capabilities=excluded.capabilities",
          id,
          user.id,
          displayName,
          process.platform === "win32" ? "win32" : "desktop",
          client.platform,
          "desktop-discovery:" + id,
          clock(),
          JSON.stringify({
            discovery: true,
            discoveryOnly: true,
            chatProtocol: b.chatProtocol === 1 ? 1 : 0,
            computerProtocol: b.computerProtocol === 1 ? 1 : 0,
            mcpProtocol: b.mcpProtocol === 1 ? 1 : 0,
            chatProviders: Array.isArray(b.chatProviders)
              ? b.chatProviders.filter((p) => providers.includes(p))
              : ["codex", "antigravity"],
            executionAllowed: false,
            isolation: "unverified",
          }),
        );
        for (const snapshot of snapshots)
          run(
            "INSERT INTO provider_snapshots VALUES(?,?,?,?) ON CONFLICT(device_id,provider) DO UPDATE SET value=excluded.value,updated=excluded.updated",
            id,
            snapshot.provider,
            JSON.stringify(snapshot),
            clock(),
          );
      });
      changed();
      json(res, { ok: true, deviceId: id, executionAllowed: false });
      return true;
    }
    if (path === "/api/agent-profiles" && method === "GET") {
      json(res, readProfiles(user));
      return true;
    }
    const probe = /^\/api\/agent-profiles\/([^/]+)\/probe$/.exec(path);
    if (probe && method === "POST") {
      need(
        localDiscovery && user.role === "owner",
        "请在属于你的已配对执行端读取会员状态",
        403,
      );
      const agent = get("SELECT * FROM agents WHERE id=?", probe[1]);
      need(agent, "智能体不存在", 404);
      let device = get(
        "SELECT * FROM devices WHERE user_id=? AND token_hash LIKE 'local-coordinator:%' AND revoked=0",
        user.id,
      );
      if (!device) {
        const id = randomUUID();
        run(
          "INSERT INTO devices(id,user_id,name,platform,release,token_hash,last_seen,capabilities) VALUES(?,?,?,?,?,?,?,?)",
          id,
          user.id,
          "本机开发连接",
          process.platform,
          process.version,
          "local-coordinator:" + id,
          clock(),
          JSON.stringify({
            discovery: true,
            isolation: "unverified",
            executionAllowed: false,
          }),
        );
        device = get("SELECT * FROM devices WHERE id=?", id);
      }
      const snapshot = projectSnapshot(
        providers.includes(agent.provider)
          ? await discover(agent.provider)
          : {
              provider: agent.provider,
              status: "configuration_required",
              plan: null,
              models: [],
              quota: [],
              capturedAt: new Date(clock()).toISOString(),
              allowExtraCost: false,
              reason: "CLI已登记；请在目标电脑配置已支持的传输适配器",
            },
      );
      run(
        "INSERT INTO provider_snapshots VALUES(?,?,?,?) ON CONFLICT(device_id,provider) DO UPDATE SET value=excluded.value,updated=excluded.updated",
        device.id,
        agent.provider,
        JSON.stringify(snapshot),
        clock(),
      );
      run("UPDATE devices SET last_seen=? WHERE id=?", clock(), device.id);
      changed();
      json(res, snapshot);
      return true;
    }
    const login =
      /^\/api\/agent-profiles\/agent-codex\/login(?:\/([^/]+))?$/.exec(path);
    if (login) {
      need(
        localDiscovery && user.role === "owner",
        "登录需在属于你的已配对执行端进行",
        403,
      );
      if (!login[1] && method === "POST") {
        need(
          !get(
            "SELECT 1 FROM task_runs WHERE state IN ('running','cancel_requested','outcome_unknown') LIMIT 1",
          ),
          "配置域仍有活动或未核对运行，不能更换登录",
          409,
        );
        run(
          "UPDATE provider_snapshots SET updated=0 WHERE provider='codex' AND device_id IN (SELECT id FROM devices WHERE user_id=? AND token_hash LIKE 'local-coordinator:%')",
          user.id,
        );
        let flow;
        try {
          flow = await logins.start(user.id);
        } catch {
          need(false, "无法启动官方设备码登录；请确认Codex CLI可用", 502);
        }
        json(res, flow, 201);
        return true;
      }
      if (login[1] && method === "GET") {
        const flow = logins.get(login[1], user.id);
        need(flow, "登录请求不存在", 404);
        json(res, flow);
        return true;
      }
      if (login[1] && method === "DELETE") {
        const flow = await logins.cancel(login[1], user.id);
        need(flow, "登录请求不存在", 404);
        json(res, flow);
        return true;
      }
    }
    const selection = /^\/api\/agent-profiles\/([^/]+)\/selection$/.exec(path);
    if (selection && method === "PUT") {
      const agent = get("SELECT * FROM agents WHERE id=?", selection[1]);
      need(agent, "智能体不存在", 404);
      const b = await readJson(req);
      need(
        ["auto", "fixed"].includes(b.mode) && Number.isInteger(b.version),
        "模型选择格式无效",
      );
      const profiles = readProfiles(user).find((p) => p.agentId === agent.id);
      if (b.mode === "fixed")
        need(
          typeof b.model === "string" &&
            profiles.snapshots.some(
              (s) => !s.stale && s.models.some((m) => m.id === b.model),
            ),
          "模型不在本账号当前可发现目录中",
        );
      const version = transaction(() => {
        const prior =
          get(
            "SELECT version FROM agent_preferences WHERE user_id=? AND agent_id=?",
            user.id,
            agent.id,
          )?.version || 0;
        need(prior === b.version, "模型选择已在其他窗口更新", 409);
        run(
          "INSERT INTO agent_preferences VALUES(?,?,?,?,?) ON CONFLICT(user_id,agent_id) DO UPDATE SET model=excluded.model,mode=excluded.mode,version=excluded.version",
          user.id,
          agent.id,
          b.mode === "fixed" ? b.model : null,
          b.mode,
          prior + 1,
        );
        return prior + 1;
      });
      changed();
      json(res, {
        mode: b.mode,
        model: b.mode === "fixed" ? b.model : null,
        version,
      });
      return true;
    }
    if (path === "/api/tasks" && method === "GET") {
      expireLeases();
      const channel = url.searchParams.get("channelId");
      need(channel, "缺少会话标识");
      channelFor(channel, user);
      json(
        res,
        all(
          "SELECT * FROM tasks WHERE channel_id=? ORDER BY created",
          channel,
        ).map(safeTask),
      );
      return true;
    }
    if (path === "/api/tasks" && method === "POST") {
      const b = await readJson(req);
      channelFor(b.channelId, user);
      need(
        commands.canPlan(b.channelId, user.id),
        "你可以参与讨论，但此项目的电脑操作尚未由设备所有人授权",
        403,
      );
      need(
        typeof b.title === "string" &&
          b.title.trim().length > 0 &&
          b.title.length <= 150 &&
          typeof b.goal === "string" &&
          b.goal.length <= 16000,
        "任务内容无效",
      );
      need(
        typeof b.requestId === "string" &&
          b.requestId.length >= 8 &&
          b.requestId.length < 100,
        "缺少请求编号",
      );
      need(
        member(b.channelId, b.agentId) &&
          get("SELECT 1 FROM agents WHERE id=?", b.agentId),
        "请选择本群智能体",
      );
      need(
        Array.isArray(b.dependencies) && b.dependencies.length <= 50,
        "依赖格式无效",
      );
      const old = get(
        "SELECT * FROM tasks WHERE creator_id=? AND channel_id=? AND request_id=?",
        user.id,
        b.channelId,
        b.requestId,
      );
      if (old) {
        need(
          old.title === b.title.trim() &&
            old.goal === b.goal &&
            old.agent_id === b.agentId &&
            JSON.stringify(safeTask(old).dependencies.sort()) ===
              JSON.stringify([...new Set(b.dependencies)].sort()),
          "同一请求编号不能变更任务",
          409,
        );
        json(res, safeTask(old));
        return true;
      }
      for (const id of b.dependencies)
        need(
          get(
            "SELECT 1 FROM tasks WHERE id=? AND channel_id=?",
            id,
            b.channelId,
          ),
          "依赖任务不在当前项目",
        );
      const id = randomUUID();
      transaction(() => {
        run(
          "INSERT INTO tasks(id,channel_id,creator_id,title,goal,agent_id,state,request_id,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
          id,
          b.channelId,
          user.id,
          b.title.trim(),
          b.goal,
          b.agentId,
          "queued",
          b.requestId,
          clock(),
          clock(),
        );
        for (const dep of new Set(b.dependencies))
          run("INSERT INTO task_dependencies VALUES(?,?)", id, dep);
        commands.register(id, user.id, "execution");
        taskEvent(id, user.id, "task.created", {
          title: b.title.trim(),
          agentId: b.agentId,
        });
        messageService.notice(
          b.channelId,
          `已创建任务“${b.title.trim()}”，正在检查执行条件。`,
          "task-created-" + id,
        );
      });
      scheduler.dispatch();
      changed();
      json(res, safeTask(get("SELECT * FROM tasks WHERE id=?", id)), 201);
      return true;
    }
    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
    if (taskMatch && method === "PATCH") {
      const task = taskFor(taskMatch[1], user);
      need(
        task.creator_id === user.id || user.role === "owner",
        "无权更改此任务",
        403,
      );
      const b = await readJson(req);
      need(b.version === task.version, "任务已更新，请刷新", 409);
      need(
        ["pause", "resume", "cancel", "accept"].includes(b.action),
        "任务动作无效",
      );
      need(!["completed", "cancelled"].includes(task.state), "任务已结束", 409);
      transaction(() => {
        if (b.action === "accept") {
          need(task.state === "review", "任务没有待核验结果", 409);
          run(
            "UPDATE tasks SET state='completed',version=version+1,updated=? WHERE id=?",
            clock(),
            task.id,
          );
        } else if (b.action === "resume") {
          need(
            !all(
              "SELECT 1 FROM task_runs WHERE task_id=? AND state IN ('assigned','running','cancel_requested','outcome_unknown')",
              task.id,
            ).length,
            "旧运行尚未确认停止，不能恢复或迁移",
            409,
          );
          need(
            ["paused", "blocked"].includes(task.state),
            "任务不是可恢复状态",
            409,
          );
          run(
            "UPDATE tasks SET state='queued',version=version+1,updated=? WHERE id=?",
            clock(),
            task.id,
          );
        } else {
          const active = all(
            "SELECT * FROM task_runs WHERE task_id=? AND state IN ('assigned','running','cancel_requested','outcome_unknown')",
            task.id,
          );
          need(
            !active.some((r) => r.state === "outcome_unknown"),
            "旧运行结果未知，需执行端核对",
            409,
          );
          for (const r of active.filter((r) => r.state === "assigned"))
            run(
              "UPDATE task_runs SET state='cancelled_unstarted',updated=? WHERE id=?",
              clock(),
              r.id,
            );
          const started = active.filter((r) => r.state !== "assigned");
          for (const r of started)
            run(
              "UPDATE task_runs SET state='cancel_requested',updated=? WHERE id=?",
              clock(),
              r.id,
            );
          const state = started.length
            ? b.action === "pause"
              ? "pausing"
              : "cancelling"
            : b.action === "pause"
              ? "paused"
              : "cancelled";
          run(
            "UPDATE tasks SET state=?,version=version+1,updated=? WHERE id=?",
            state,
            clock(),
            task.id,
          );
        }
        taskEvent(task.id, user.id, "task." + b.action, {});
        messageService.notice(
          task.channel_id,
          `任务“${task.title}”${b.action === "accept" ? "已由人类确认通过核验" : `已收到${b.action === "pause" ? "暂停" : b.action === "resume" ? "恢复" : "取消"}请求`}。`,
          "task-" + b.action + "-" + task.id + "-" + task.version,
        );
      });
      changed();
      json(res, safeTask(get("SELECT * FROM tasks WHERE id=?", task.id)));
      return true;
    }
    const events = /^\/api\/tasks\/([^/]+)\/events$/.exec(path);
    if (events && method === "GET") {
      taskFor(events[1], user);
      json(
        res,
        all(
          "SELECT * FROM task_events WHERE task_id=? ORDER BY seq",
          events[1],
        ).map((e) => ({ ...e, details: JSON.parse(e.details) })),
      );
      return true;
    }
    return false;
  }
  return {
    handle,
    pump: () => collaboration.pump(),
    readProfiles,
    safeTask,
    expireLeases,
    maxConcurrent,
    snapshotFor,
    close: () => {
      clearInterval(coordinationTimer);
      return logins.close();
    },
  };
}
