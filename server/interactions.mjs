import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";
import { writeFile, unlink } from "node:fs/promises";

const MAX_FILE = 10 * 1024 * 1024;
const interactive = new Set(["phone", "code", "qr"]);
const plain = (v, n) =>
  typeof v === "string" &&
  v.length <= n &&
  v.trim().length > 0 &&
  !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(v);
const digest = (b) => createHash("sha256").update(b).digest("hex");

// The in-flight rendezvous is deliberately volatile. A restarted service cannot
// replay a human answer, a screen crop or a file release authorization.
export function createInteractions({
  db,
  computerAccess,
  messageService,
  onPending,
  changed,
  clock = Date.now,
  need,
  transaction,
  dataDir,
  readBody,
}) {
  const items = new Map();
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const personName = (id) =>
    get(
      "SELECT COALESCE(p.display_name,u.name) AS name FROM users u LEFT JOIN user_profiles p ON u.id=p.user_id WHERE u.id=?",
      id,
    )?.name;
  const agentName = (job) =>
    get("SELECT name FROM agents WHERE id=?", job.agent_id)?.name;
  function forget(item) {
    clearTimeout(item.timer);
    items.delete(item.id);
    item.answer = null;
    item.image = undefined;
  }
  function expire(item, ms) {
    clearTimeout(item.timer);
    item.timer = setTimeout(() => {
      forget(item);
      changed();
    }, ms);
    item.timer.unref?.();
  }
  function check(item, user) {
    need(item && item.owner === user.id, "请求不存在", 404);
    need(item.expires > clock(), "请求已过期", 410);
    const { job, access } = computerAccess.authorizeRun(
      item.jobId,
      user,
      item.keys,
    );
    need(
      job.channel_id === item.channelId &&
        access.grantId === item.grant &&
        access.version === item.version,
      "授权已变更",
      409,
    );
    return job;
  }
  function view(item) {
    const {
      id,
      jobId,
      channelId,
      sourceMessageId,
      requesterName,
      ownerName,
      agentName,
      deviceName,
      workspaceName,
      kind,
      prompt,
      expires,
    } = item;
    return {
      id,
      jobId,
      channelId,
      sourceMessageId,
      requesterName,
      ownerName,
      agentName,
      deviceName,
      workspaceName,
      kind,
      prompt,
      expires,
    };
  }
  function pending(user) {
    const active = [];
    for (const item of items.values()) {
      if (item.owner !== user.id) continue;
      try {
        check(item, user);
      } catch {
        forget(item);
        continue;
      }
      if (item.state === "pending") active.push(view(item));
    }
    return active;
  }
  // Called just before dispatch. The push service receives neither the form
  // nor its contents and cannot replay an answered or revoked request.
  function isPending(owner, id) {
    const item = items.get(id);
    if (!item || item.state !== "pending" || item.owner !== owner) return false;
    try {
      check(item, { id: owner });
      return true;
    } catch {
      return false;
    }
  }
  function start(user, id, b) {
    const { job, access } = computerAccess.authorizeRun(id, user, b);
    need(
      ["question", "confirm", "phone", "code", "qr", "file"].includes(b.kind) &&
        plain(b.prompt, 500),
      "请求格式错误",
    );
    need(!b.target || plain(b.target, 500), "目标无效");
    const source = get(
      "SELECT sender_id FROM messages WHERE id=?",
      job.message_id,
    );
    const channel = get(
      "SELECT kind,name FROM channels WHERE id=?",
      job.channel_id,
    );
    need(source && channel, "来源已失效", 409);
    if (interactive.has(b.kind)) {
      need(
        source.sender_id === user.id &&
          access.rights.mcp === true &&
          plain(b.target, 500),
        "仅本人可在已授权设备上验证",
        403,
      );
    }
    if (b.kind === "qr") {
      need(
        typeof b.image === "string" &&
          b.image.length < 750000 &&
          /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(b.image),
        "无效的二维码图片",
      );
      const bytes = Buffer.from(b.image.slice(22), "base64");
      need(
        bytes.length > 24 &&
          bytes.readUInt32BE(16) <= 1024 &&
          bytes.readUInt32BE(20) <= 1024,
        "图片尺寸超限",
      );
    } else need(!b.image, "此请求不能携带图片");
    let file,
      target = b.target || "";
    if (b.kind === "file") {
      const x = b.file;
      need(access.rights.read === true, "没有文件读取授权", 403);
      need(
        x &&
          plain(x.name, 200) &&
          !/[\x00-\x1f/\\:]/.test(x.name) &&
          Number.isSafeInteger(x.size) &&
          x.size > 0 &&
          x.size <= MAX_FILE &&
          /^[a-f0-9]{64}$/.test(x.hash),
        "成果文件信息无效",
      );
      file = { name: x.name, size: x.size, hash: x.hash };
      target =
        (channel.kind === "direct"
          ? "本人私信"
          : "群内所有成员 · " + channel.name) +
        " · " +
        x.name +
        " · " +
        x.size +
        " B";
    }
    pending(user);
    need(
      ![...items.values()].some((it) => it.jobId === id),
      "此任务有尚未完成的请求",
      409,
    );
    const ttl = interactive.has(b.kind) ? 120000 : 600000;
    const item = {
      id: randomUUID(),
      jobId: id,
      sourceMessageId: job.message_id,
      grant: access.grantId,
      version: access.version,
      channelId: job.channel_id,
      requesterName: personName(source.sender_id),
      ownerName: personName(user.id),
      agentName: agentName(job),
      deviceName: access.deviceName,
      workspaceName: access.name,
      keys: { installationId: b.installationId, leaseId: b.leaseId },
      owner: user.id,
      kind: b.kind,
      prompt: b.kind === "file" ? "确认将这份文件发送到原会话？" : b.prompt,
      target,
      image: b.image,
      file,
      expires: clock() + ttl,
      state: "pending",
    };
    items.set(item.id, item);
    expire(item, ttl);
    onPending?.(item.owner, item.id, item.expires, isPending);
    changed();
    return view(item);
  }
  async function publish(item, user, b) {
    const { file } = item;
    need(item.state === "release" && file, "需先获得文件发送许可", 403);
    need(
      typeof b.content === "string" &&
        b.content.length === 4 * Math.ceil(file.size / 3),
      "文件大小不符",
    );
    const bytes = Buffer.from(b.content, "base64");
    need(
      bytes.length === file.size && digest(bytes) === file.hash,
      "文件已更改，需重新确认",
      409,
    );
    const id = randomUUID(),
      path = join(dataDir, "files", id);
    item.state = "uploading";
    try {
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      try {
        const job = check(item, user);
        const message = transaction(() => {
          db.prepare("INSERT INTO files VALUES(?,?,?,?,?,?,?)").run(
            id,
            job.channel_id,
            user.id,
            file.name,
            file.size,
            file.hash,
            new Date(clock()).toISOString(),
          );
          return messageService.send({
            channelId: job.channel_id,
            senderId: job.agent_id,
            body: "已交付文件 · " + file.name,
            attachments: [id],
            requestId: "result-" + item.id,
            insideTransaction: true,
          });
        });
        return {
          ok: true,
          messageId: message.id,
          name: file.name,
          size: file.size,
          sha256: file.hash,
        };
      } catch (error) {
        await unlink(path).catch(() => {});
        throw error;
      }
    } finally {
      forget(item);
      changed();
    }
  }
  async function handle({ path, method, user, req, res, readJson, json }) {
    const create = /^\/api\/computer\/runs\/([a-f0-9-]+)\/interactions$/.exec(
      path,
    );
    const route =
      /^\/api\/computer\/interactions\/([a-f0-9-]+)(?:\/(answer|poll|deliver))?$/.exec(
        path,
      );
    if (!create && !route) return false;
    res.setHeader("Cache-Control", "no-store");
    need(method === (create || route[2] ? "POST" : "GET"), "不支持的方法", 405);
    let b;
    if (method === "POST") {
      if (route?.[2] === "deliver" || create) {
        const raw = await readBody(req, create ? 760000 : 14 * 1024 * 1024);
        try {
          b = JSON.parse(raw.toString());
        } catch {
          need(false, "JSON 格式无效");
        }
        need(b && typeof b === "object" && !Array.isArray(b), "请求主体无效");
      } else b = await readJson(req);
    }
    if (create) {
      json(res, start(user, create[1], b));
      return true;
    }
    const item = items.get(route[1]);
    check(item, user);
    const action = route[2];
    if (!action || action === "answer") {
      need(item.state === "pending", "此请求已处理", 409);
      if (!action) {
        json(res, { ...view(item), target: item.target, image: item.image });
        return true;
      }
      const { decision, value } = b;
      const sensitive = ["phone", "code"].includes(item.kind);
      need(
        ["submit", "cancel"].includes(decision) ||
          (sensitive && decision === "manual"),
        "决定无效",
      );
      const input =
        decision === "submit" && (sensitive || item.kind === "question");
      if (input) {
        need(plain(value, 1000), "请填写有效内容");
        if (sensitive) {
          const origin = String(req.headers.origin || "");
          need(
            /^https:\/\//.test(origin) ||
              /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(origin),
            "请使用安全连接或在原电脑完成",
            403,
          );
        }
        if (sensitive)
          need(
            (item.kind === "phone" ? /^\+?[0-9]{6,16}$/ : /^[0-9]{4,10}$/).test(
              value,
            ),
            "号码或验证码格式无效",
          );
      } else need(value === undefined || value === "", "无需提供输入内容");
      item.state = "answered";
      item.image = undefined;
      item.answer = { decision, ...(input ? { value } : {}) };
      if (sensitive) {
        item.expires = Math.min(item.expires, clock() + 30000);
        expire(item, 30000);
      }
      changed();
      json(res, { ok: true });
      return true;
    }
    need(
      typeof b.leaseId === "string" &&
        b.leaseId === item.keys.leaseId &&
        b.installationId === item.keys.installationId,
      "请在原电脑继续",
      403,
    );
    if (action === "deliver") {
      json(res, await publish(item, user, b));
      return true;
    }
    if (item.state === "pending") {
      json(res, { state: "pending" });
      return true;
    }
    need(item.state === "answered", "请求结果已领取", 409);
    const answer = item.answer;
    if (["phone", "code"].includes(item.kind) && answer.decision === "submit") {
      answer.remainingMs = Math.max(0, item.expires - clock());
    }
    if (item.file && answer.decision === "submit") {
      item.state = "release";
      item.answer = null;
      item.expires = clock() + 120000;
      expire(item, 120000);
    } else forget(item);
    json(res, { state: "answered", ...answer });
    return true;
  }
  return { pending, handle };
}
