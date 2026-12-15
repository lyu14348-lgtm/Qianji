import { createServer } from "node:http";
import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { readFile, writeFile, unlink, stat } from "node:fs/promises";
import { join, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHarmonyPush, configuredHarmonyPush } from "./harmony-push.mjs";
import { openStore } from "./store.mjs";
import { createControlPlane } from "./control-plane.mjs";
import { createMessageService } from "./messages.mjs";
import { createDiscussions } from "./discussions.mjs";
import { createWorkSessions } from "./work-sessions.mjs";
import { createDeskView } from "./desk-view.mjs";
import { createComputerAccess } from "./computer-access.mjs";
import { createInteractions } from "./interactions.mjs";
import { createNotificationHistory } from "./notification-history.mjs";
import {
  createIdentity,
  normalizeEmail,
  validatePassword,
} from "./identity.mjs";
import { createCommunity } from "./community.mjs";
import { configuredMailer } from "./mail.mjs";
import { readDeploymentConfig, matchesSetupToken } from "./deployment.mjs";
import { createSocial } from "./social.mjs";
import { createBackups, readBackupConfiguration } from "./backups.mjs";

const appVersion = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
).version;
const scrypt = promisify(scryptCallback);
export const defaultAppearance = {
  mode: "system",
  accent: "ocean",
  reduceTransparency: false,
  reduceMotion: false,
};
const hash = (v) => createHash("sha256").update(v).digest("hex");
const now = () => new Date().toISOString();
class Fault extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const need = (condition, message = "请求无效", status = 400) => {
  if (!condition) throw new Fault(status, message);
};
async function passwordHash(password) {
  const salt = randomBytes(16).toString("hex");
  const key = await scrypt(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return `${salt}:${key.toString("hex")}`;
}
async function passwordCheck(password, stored) {
  const [salt, want] = stored.split(":");
  const key = await scrypt(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return timingSafeEqual(key, Buffer.from(want, "hex"));
}
async function readBody(req, max = 128 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    need(size <= max, "文件或请求过大", 413);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  try {
    const limit = /\/(avatar|agent-icons)$/.test(req.url || "")
      ? 2 * 1024 * 1024
      : 128 * 1024;
    const value = JSON.parse((await readBody(req, limit)).toString());
    need(
      value && typeof value === "object" && !Array.isArray(value),
      "请求主体应为对象",
    );
    return value;
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw new Fault(400, "JSON格式无效");
  }
}
function identityInput(body) {
  need(
    typeof body.name === "string" &&
      body.name.trim().length >= 1 &&
      body.name.trim().length <= 40,
    "姓名应为1～40字",
  );
  validatePassword(body.password, need);
}

export function createApplication({
  dataDir = resolve("data"),
  origins = [
    "http://127.0.0.1:4173",
    "http://localhost:4173",
    "http://127.0.0.1:4318",
  ],
  serveStatic = false,
  discovery,
  localDiscovery = true,
  loginFactory,
  isolationVerifier,
  maxConcurrent = 3,
  sendMail = configuredMailer(),
  requireEmailVerification = true,
  setupToken,
  publicRegistration = false,
  ownerEmail = "",
  backupConfig = {},
  backupArchiveFactory,
  backupCloudFactory,
  pushTransport = null,
  pushInterval,
} = {}) {
  const { db, transaction } = openStore(dataDir);
  const allowedHosts = new Set([
    "127.0.0.1",
    "localhost",
    ...origins.map((origin) => new URL(origin).hostname.toLowerCase()),
  ]);
  const streams = new Set();
  const limits = new Map();
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function member(channel, id) {
    return !!get(
      "SELECT 1 FROM channel_members WHERE channel_id=? AND member_id=?",
      channel,
      id,
    );
  }
  function channelFor(id, user) {
    const channel = get("SELECT * FROM channels WHERE id=?", id);
    need(channel && member(id, user.id), "无法访问此会话", 404);
    return channel;
  }
  function requireMessageAccess(channel, user) {
    if (channel.kind === "direct")
      need(
        social.directPeer(channel.id, user.id).canMessage,
        "当前仅可查看历史消息。请先添加好友或加入共同项目群。",
        403,
      );
  }
  const identity = createIdentity({
    db,
    need,
    sendMail,
    passwordCheck,
    passwordHash,
    session,
    changed,
    publicRegistration,
  });
  const social = createSocial({ db, transaction, need, changed });
  const notificationHistory = createNotificationHistory({
    db,
    need,
    changed,
    transaction,
  });
  const community = createCommunity({
    db,
    transaction,
    need,
    changed,
    canContact: social.canContact,
    canViewProfile: social.canViewProfile,
    onClientDevice: (...args) => deskView.register(...args),
    onMembersRemoved: (...args) => deskView.removeMembers(...args),
  });
  function event(kind, id) {
    run(
      "INSERT INTO events(kind,entity_id,created) VALUES(?,?,?)",
      kind,
      id,
      now(),
    );
  }
  function changed() {
    for (const item of streams) {
      item.res.write("event: changed\ndata: {}\n\n");
    }
  }
  function sessionHash(req) {
    const cookie = String(req.headers.cookie || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith("tb_session="))
      ?.slice(11);
    return cookie ? hash(cookie) : null;
  }
  function notifySession(req) {
    const token = sessionHash(req);
    if (!token) return null;
    return (
      get(
        "SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>?",
        token,
        Date.now(),
      ) || null
    );
  }
  function rate(req) {
    const key = req.socket.remoteAddress || "local";
    const entry = limits.get(key) || { at: Date.now(), count: 0 };
    if (Date.now() - entry.at > 60000) {
      entry.at = Date.now();
      entry.count = 0;
    }
    entry.count++;
    limits.set(key, entry);
    need(entry.count <= 12, "尝试过于频繁，请一分钟后重试", 429);
  }
  function session(res, userId) {
    const token = randomBytes(32).toString("hex");
    run(
      "INSERT INTO sessions VALUES(?,?,?)",
      hash(token),
      userId,
      Date.now() + 7 * 86400000,
    );
    res.setHeader(
      "Set-Cookie",
      `tb_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${origins.every((x) => x.startsWith("https:")) ? "; Secure" : ""}`,
    );
  }
  const push = createHarmonyPush({
    db,
    need,
    transaction,
    transport: pushTransport,
    interval: pushInterval,
  });
  const messageService = createMessageService({ db, transaction, need });
  const computerAccess = createComputerAccess({
    db,
    transaction,
    need,
    changed,
    messageService,
  });
  const interactions = createInteractions({
    db,
    computerAccess,
    messageService,
    onPending: push.request,
    changed,
    clock: Date.now,
    need,
    transaction,
    dataDir,
    readBody,
  });
  const sessions = createWorkSessions({
    db,
    transaction,
    need,
    changed,
    computerAccess,
  });
  const deskView = createDeskView({ db, need, computerAccess, sessionHash });
  const discussions = createDiscussions({
    sessions,
    db,
    transaction,
    need,
    messageService,
    changed,
    computerAccess,
  });
  const messageRow = (row, viewer) => ({
    ...messageService.shape(row),
    ...computerAccess.messageTargets(row, viewer),
  });
  function json(res, data, status = 200) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  }
  const backups = createBackups({
    db,
    transaction,
    dataDir,
    need,
    changed,
    config: backupConfig,
    ...(backupArchiveFactory ? { archiveFactory: backupArchiveFactory } : {}),
    ...(backupCloudFactory ? { cloudFactory: backupCloudFactory } : {}),
  });
  const control = createControlPlane({
    db,
    transaction,
    need,
    changed,
    discover: discovery,
    localDiscovery,
    loginFactory,
    messageService,
    isolationVerifier,
    maxConcurrent,
    backups,
  });
  const server = createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    try {
      need(
        allowedHosts.has(
          String(req.headers.host || "")
            .split(":")[0]
            .toLowerCase(),
        ),
        "不接受此主机",
        403,
      );
      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      const method = req.method;
      if (
        !["GET", "HEAD"].includes(method) &&
        !path.startsWith("/api/runner/")
      ) {
        need(origins.includes(String(req.headers.origin)), "来源校验失败", 403);
        need(req.headers["x-tb-request"] === "1", "请求校验失败", 403);
      }
      if (path === "/api/health")
        return json(res, {
          ok: true,
          version: appVersion,
          schema: get("SELECT MAX(version) version FROM schema_version")
            .version,
          mode: localDiscovery ? "local" : "server",
          providerStatus: "requires_authenticated_discovery",
          executionReady: false,
        });
      if (path === "/api/bootstrap" && method === "GET")
        return json(res, {
          needsSetup: !get("SELECT 1 FROM users LIMIT 1"),
          registration: publicRegistration ? "email" : "invite-only",
          publicRegistration,
          emailRequired: requireEmailVerification,
          emailAvailable: typeof sendMail === "function",
          setupTokenRequired:
            !publicRegistration &&
            !!setupToken &&
            !get("SELECT 1 FROM users LIMIT 1"),
        });
      if (
        path === "/api/auth/email/code" ||
        path === "/api/auth/password/reset"
      ) {
        rate(req);
        if (
          setupToken &&
          !publicRegistration &&
          path === "/api/auth/email/code" &&
          method === "POST" &&
          !get("SELECT 1 FROM users LIMIT 1")
        ) {
          const body = await readJson(req);
          if (body.purpose !== "reset")
            need(
              matchesSetupToken(setupToken, body.setupToken),
              "请输入部署管理员提供的初始化口令",
              403,
            );
          const suppliedReadJson = async () => body;
          if (
            await identity.handle({
              req,
              res,
              path,
              method,
              user: notifySession(req),
              readJson: suppliedReadJson,
              json,
              transaction,
            })
          )
            return;
        }
        need(
          !req.headers["x-tb-user"] ||
            notifySession(req)?.id === req.headers["x-tb-user"],
          "账号已切换，请刷新页面",
          403,
        );
        if (
          await identity.handle({
            req,
            res,
            path,
            method,
            user: notifySession(req),
            readJson,
            json,
            transaction,
          })
        )
          return;
      }
      if (path === "/api/auth/register/verify" && method === "POST") {
        rate(req);
        need(publicRegistration, "此空间暂未开放注册", 403);
        const b = await readJson(req),
          email = normalizeEmail(b.email);
        need(
          !get("SELECT 1 FROM user_profiles WHERE email=?", email),
          "此邮箱已注册，请直接登录",
          409,
        );
        identity.consume(email, b.code, "signup");
        const registrationToken = randomBytes(32).toString("base64url");
        transaction(() => {
          run(
            "DELETE FROM registration_tickets WHERE expires<? OR email=?",
            Date.now(),
            email,
          );
          run(
            "INSERT INTO registration_tickets(token_hash,email,expires) VALUES(?,?,?)",
            hash(registrationToken),
            email,
            Date.now() + 600000,
          );
        });
        return json(res, { registrationToken, expiresInSeconds: 600 });
      }
      if (path === "/api/auth/register" && method === "POST") {
        rate(req);
        need(publicRegistration, "此空间暂未开放注册", 403);
        const b = await readJson(req),
          email = normalizeEmail(b.email);
        const language = b.language === undefined ? "zh-CN" : b.language;
        need(["zh-CN", "en"].includes(language), "请选择支持的界面语言");
        validatePassword(b.password, need);
        need(
          typeof b.registrationToken === "string" &&
            b.registrationToken.length <= 128,
          "请先验证邮箱",
        );
        const ticketHash = hash(b.registrationToken);
        const ticket = get(
          "SELECT * FROM registration_tickets WHERE token_hash=? AND email=? AND used=0 AND expires>?",
          ticketHash,
          email,
          Date.now(),
        );
        need(ticket, "邮箱验证已过期，请重新验证", 403);
        const password = await passwordHash(b.password),
          id = randomUUID(),
          displayName =
            (language === "en" ? "New friend " : "新朋友 ") + id.slice(0, 4);
        transaction(() => {
          need(
            !get("SELECT 1 FROM user_profiles WHERE email=?", email),
            "此邮箱已注册，请直接登录",
            409,
          );
          need(
            run(
              "UPDATE registration_tickets SET used=1 WHERE token_hash=? AND email=? AND used=0 AND expires>?",
              ticketHash,
              email,
              Date.now(),
            ).changes === 1,
            "邮箱验证已使用或过期",
            403,
          );
          run(
            "INSERT INTO users VALUES(?,?,?,?,?)",
            id,
            "uid_" + id,
            password,
            ownerEmail && email === normalizeEmail(ownerEmail)
              ? "owner"
              : "member",
            now(),
          );
          run(
            "INSERT INTO user_profiles(user_id,email,email_verified,display_name,language) VALUES(?,?,1,?,?)",
            id,
            email,
            displayName,
            language,
          );
          const channel = randomUUID();
          run(
            "INSERT INTO channels VALUES(?,?,?,?)",
            channel,
            language === "en" ? "My project group" : "我的项目群",
            "group",
            now(),
          );
          for (const memberId of [
            id,
            "agent-codex",
            "agent-antigravity",
            "agent-qoder",
          ])
            run("INSERT INTO channel_members VALUES(?,?)", channel, memberId);
          run("INSERT INTO channel_settings VALUES(?,?,0)", channel, id);
          event("workspace.created", channel);
        });
        session(res, id);
        changed();
        return json(res, { ok: true }, 201);
      }
      if (path === "/api/setup" && method === "POST") {
        rate(req);
        need(!get("SELECT 1 FROM users LIMIT 1"), "平台已初始化", 409);
        const b = await readJson(req);
        if (setupToken)
          need(
            matchesSetupToken(setupToken, b.setupToken),
            "请输入部署管理员提供的初始化口令",
            403,
          );
        identityInput(b);
        const password = await passwordHash(b.password);
        const id = randomUUID();
        const email = normalizeEmail(b.email);
        if (requireEmailVerification) identity.consume(email, b.code, "signup");
        transaction(() => {
          need(!get("SELECT 1 FROM users LIMIT 1"), "平台已初始化", 409);
          run(
            "INSERT INTO users VALUES(?,?,?,?,?)",
            id,
            requireEmailVerification ? "uid_" + id : b.name.trim(),
            password,
            "owner",
            now(),
          );
          if (email)
            run(
              "INSERT INTO user_profiles(user_id,email,email_verified,display_name) VALUES(?,?,?,?)",
              id,
              email,
              requireEmailVerification ? 1 : 0,
              b.name.trim(),
            );
          const channel = randomUUID();
          run(
            "INSERT INTO channels VALUES(?,?,?,?)",
            channel,
            "千机项目群",
            "group",
            now(),
          );
          for (const m of [
            id,
            "agent-codex",
            "agent-antigravity",
            "agent-qoder",
          ])
            run("INSERT INTO channel_members VALUES(?,?)", channel, m);
          run("INSERT INTO channel_settings VALUES(?,?,0)", channel, id);
          event("workspace.created", channel);
        });
        session(res, id);
        return json(res, { ok: true }, 201);
      }
      if (path === "/api/login" && method === "POST") {
        rate(req);
        const b = await readJson(req);
        need(
          typeof b.name === "string" &&
            typeof b.password === "string" &&
            b.password.length <= 128,
          "账号或密码不正确",
          401,
        );
        const u =
          get(
            "SELECT u.* FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE p.email=? AND p.email_verified=1",
            normalizeEmail(b.name),
          ) || get("SELECT * FROM users WHERE name=?", b.name.trim());
        const dummy = "0".repeat(32) + ":" + "0".repeat(128);
        need(
          (await passwordCheck(b.password, u?.password || dummy)) && u,
          "账号或密码不正确",
          401,
        );
        session(res, u.id);
        return json(res, { ok: true });
      }
      if (path === "/api/invites/redeem" && method === "POST") {
        rate(req);
        const b = await readJson(req);
        identityInput(b);
        need(typeof b.token === "string", "邀请无效");
        const token = hash(b.token);
        const invite = get("SELECT * FROM invites WHERE token=?", token);
        need(
          invite && !invite.used && invite.expires > Date.now(),
          "邀请无效或已过期",
          410,
        );
        const password = await passwordHash(b.password);
        const id = randomUUID();
        const email = normalizeEmail(b.email);
        if (requireEmailVerification) identity.consume(email, b.code, "signup");
        transaction(() => {
          need(
            requireEmailVerification ||
              !get("SELECT 1 FROM users WHERE name=?", b.name.trim()),
            "此姓名已被使用",
            409,
          );
          need(get("SELECT COUNT(*) n FROM users").n < 5, "内测成员已满", 409);
          need(
            run(
              "UPDATE invites SET used=1 WHERE token=? AND used=0 AND expires>?",
              token,
              Date.now(),
            ).changes === 1,
            "邀请已使用",
            410,
          );
          run(
            "INSERT INTO users VALUES(?,?,?,?,?)",
            id,
            requireEmailVerification ? "uid_" + id : b.name.trim(),
            password,
            "member",
            now(),
          );
          if (email)
            run(
              "INSERT INTO user_profiles(user_id,email,email_verified,display_name) VALUES(?,?,?,?)",
              id,
              email,
              requireEmailVerification ? 1 : 0,
              b.name.trim(),
            );
          for (const channel of JSON.parse(invite.channels))
            run("INSERT INTO channel_members VALUES(?,?)", channel, id);
          event("member.joined", id);
        });
        session(res, id);
        changed();
        return json(res, { ok: true }, 201);
      }
      if (!path.startsWith("/api/")) {
        if (serveStatic && method === "GET") {
          const root = resolve("dist");
          const requested = resolve(root, "." + decodeURIComponent(path));
          need(
            requested === root ||
              requested.startsWith(root + "/") ||
              requested.startsWith(root + "\\"),
            "路径无效",
            403,
          );
          let target = requested;
          try {
            if (!(await stat(target)).isFile())
              target = join(root, "index.html");
          } catch {
            target = join(root, "index.html");
          }
          const mime =
            {
              ".html": "text/html; charset=utf-8",
              ".js": "application/javascript",
              ".css": "text/css",
              ".png": "image/png",
              ".svg": "image/svg+xml",
            }[extname(target)] || "application/octet-stream";
          res.writeHead(200, { "Content-Type": mime });
          return res.end(await readFile(target));
        }
        throw new Fault(404, "未找到页面");
      }
      if (
        path.startsWith("/api/runner/") &&
        (await control.handle({
          req,
          res,
          user: null,
          path,
          method,
          url,
          json,
          readJson,
        }))
      )
        return;
      const user = notifySession(req);
      need(user, "请先登录", 401);
      need(
        !req.headers["x-tb-user"] || req.headers["x-tb-user"] === user.id,
        "账号已切换，请刷新页面",
        403,
      );
      if (
        await sessions.handle({
          path,
          method,
          req,
          res,
          user,
          url,
          readJson,
          json,
        })
      )
        return;
      if (
        await deskView.handle({ path, method, req, res, user, readJson, json })
      )
        return;
      if (path === "/api/push/harmony/open") {
        need(method === "POST", "不支持的请求", 405);
        need(req.headers["x-tb-user"] === user.id, "请刷新登录状态", 403);
        const route = push.open(user, sessionHash(req), await readJson(req));
        if (route.kind === "request") {
          need(interactions.pending(user).some((r) => r.id === route.id),
            "请求已处理或已失效", 410);
        } else if (route.kind === "approval") {
          const link = computerAccess.pendingLinks(computerAccess.pending(user))
            .find((entry) => entry.reminderId === route.id);
          need(link, "审批已处理或已失效", 410);
          route.id = link.key;
        }
        return json(res, route);
      }
      if (path === "/api/push/harmony") {
        if (method === "GET") return json(res, push.status());
        need(method === "POST", "不支持的请求", 405);
        need(req.headers["x-tb-user"] === user.id, "请刷新登录状态", 403);
        const body = await readJson(req);
        return json(res, push.update(user, sessionHash(req), body));
      }
      if (
        await backups.handle({
          req,
          res,
          user,
          path,
          method,
          url,
          json,
          readJson,
        })
      )
        return;
      if (path.startsWith("/api/account/") || path === "/api/auth/email/code")
        rate(req);
      if (
        await identity.handle({
          req,
          res,
          path,
          method,
          user,
          readJson,
          json,
          transaction,
        })
      )
        return;
      if (await social.handle({ req, res, path, method, user, readJson, json }))
        return;
      if (
        await community.handle({ req, res, path, method, user, readJson, json })
      )
        return;
      if (
        await control.handle({
          req,
          res,
          user,
          path,
          method,
          url,
          json,
          readJson,
        })
      )
        return;
      if (path === "/api/logout" && method === "POST") {
        const token = String(req.headers.cookie || "")
          .split(";")
          .map((s) => s.trim())
          .find((s) => s.startsWith("tb_session="))
          ?.slice(11);
        run("DELETE FROM sessions WHERE token=?", hash(token || ""));
        res.setHeader(
          "Set-Cookie",
          "tb_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
        );
        return json(res, { ok: true });
      }
      if (path === "/api/events" && method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write("event: ready\ndata: {}\n\n");
        const item = { res, userId: user.id };
        streams.add(item);
        const timer = setInterval(() => {
          if (!notifySession(req)) {
            res.end();
            return;
          }
          res.write(": heartbeat\n\n");
        }, 15000);
        req.on("close", () => {
          clearInterval(timer);
          streams.delete(item);
        });
        return;
      }
      if (path === "/api/state" && method === "GET") {
        const channels = all(
          "SELECT c.*,s.owner_id,s.dissolved,COALESCE(v.cleared_through,0) cleared_through,COALESCE(cs.seen_through,0) seen_through FROM channels c JOIN channel_members m ON m.channel_id=c.id LEFT JOIN channel_settings s ON s.channel_id=c.id LEFT JOIN channel_views v ON v.channel_id=c.id AND v.user_id=m.member_id LEFT JOIN conversation_seen cs ON cs.channel_id=c.id AND cs.user_id=m.member_id WHERE m.member_id=? AND (COALESCE(v.hidden,0)=0 OR EXISTS(SELECT 1 FROM messages msg WHERE msg.channel_id=c.id AND msg.seq>v.cleared_through))",
          user.id,
        ).map((c) => ({
          ...c,
          ...(c.kind === "direct" ? social.directPeer(c.id, user.id) : {}),
          unread: get(
            "SELECT COUNT(*) n FROM message_reads r JOIN messages msg ON msg.id=r.message_id WHERE r.member_id=? AND r.read_at IS NULL AND msg.channel_id=? AND msg.sender_id<>? AND msg.seq>?",
            user.id,
            c.id,
            user.id,
            Math.max(c.cleared_through, c.seen_through),
          ).n,
          members: all(
            "SELECT member_id FROM channel_members WHERE channel_id=?",
            c.id,
          ).map((m) => m.member_id),
          roles: Object.fromEntries(
            all(
              "SELECT agent_id,role FROM channel_roles WHERE channel_id=?",
              c.id,
            ).map((r) => [r.agent_id, r.role]),
          ),
          last:
            get(
              "SELECT id,seq,body,created,sender_id FROM messages WHERE channel_id=? AND seq>? ORDER BY seq DESC LIMIT 1",
              c.id,
              c.cleared_through,
            ) || null,
        }));
        const visible = new Set(channels.flatMap((c) => c.members));
        const contacts = social.snapshot(user);
        for (const friend of contacts.friends) visible.add(friend.id);
        visible.add(user.id);
        const users = all(
          "SELECT u.id,COALESCE(p.display_name,u.name) name,u.role,CASE WHEN p.avatar_id IS NOT NULL THEN '/api/avatars/'||p.avatar_id END avatarUrl FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id",
        ).filter((u) => visible.has(u.id));
        const agents = all(
          "SELECT a.*,c.owner_id,c.adapter,c.command_name commandName,c.avatar_source avatarUrl FROM agents a LEFT JOIN agent_catalog c ON c.agent_id=a.id",
        )
          .filter(
            (a) => visible.has(a.id) || a.owner_id === user.id || !a.owner_id,
          )
          .map((a) => {
            const latest = get(
              "SELECT s.value,s.updated FROM provider_snapshots s JOIN devices d ON d.id=s.device_id WHERE d.user_id=? AND d.revoked=0 AND s.provider=? ORDER BY s.updated DESC LIMIT 1",
              user.id,
              a.provider,
            );
            return {
              ...a,
              kind: "agent",
              status:
                latest && Date.now() - latest.updated < 300000
                  ? JSON.parse(latest.value).status
                  : "not_connected",
              model: null,
              quota: null,
            };
          });
        const prefs = get("SELECT * FROM preferences WHERE user_id=?", user.id);
        const notifications = all(
          `SELECT n.id,n.user_id,n.message_id,n.created,m.body,m.channel_id,m.sender_id,
                  CASE WHEN n.is_read OR m.seq<=COALESCE(cs.seen_through,0)
                    OR r.read_at IS NOT NULL THEN 1 ELSE 0 END AS is_read
             FROM notifications n
             JOIN messages m ON m.id=n.message_id
             JOIN channel_members cm ON cm.channel_id=m.channel_id AND cm.member_id=n.user_id
             LEFT JOIN channel_views v ON v.user_id=n.user_id AND v.channel_id=m.channel_id
             LEFT JOIN conversation_seen cs ON cs.user_id=n.user_id AND cs.channel_id=m.channel_id
             LEFT JOIN message_reads r ON r.message_id=m.id AND r.member_id=n.user_id
            WHERE n.user_id=? AND m.seq>COALESCE(v.cleared_through,0)
            ORDER BY n.created DESC,m.seq DESC LIMIT 100`,
          user.id,
        );
        const profile = get(
          "SELECT * FROM user_profiles WHERE user_id=?",
          user.id,
        );
        const approvals = computerAccess.pending(user);
        return json(res, {
          interactions: interactions.pending(user),
          approvalLinks: computerAccess.pendingLinks(approvals),
          me: {
            messageUnread: channels.reduce((sum, c) => sum + c.unread, 0),
            activityUnread: notificationHistory
              .list(user)
              .filter((n) => !n.is_read).length,
            backupUnread: backups.unread(user),
            computerPending: approvals.grants.length + approvals.operations.length,
            id: user.id,
            account: contacts.account,
            name: profile?.display_name || user.name,
            role: user.role,
            email: profile?.email || null,
            emailVerified: !!profile?.email_verified,
            avatarUrl: profile?.avatar_id
              ? "/api/avatars/" + profile.avatar_id
              : null,
            language: profile?.language || "zh-CN",
            profileVersion: profile?.version || 0,
          },
          members: [
            { id: "system", name: "系统", kind: "system", role: "平台通知" },
            ...users.map((u) => ({ ...u, kind: "human" })),
            ...agents,
          ],
          channels,
          social: contacts,
          notifications,
          appearance: prefs
            ? { ...JSON.parse(prefs.value), version: prefs.version }
            : { ...defaultAppearance, version: 0 },
        });
      }
      if (path === "/api/channels" && method === "POST") {
        const b = await readJson(req);
        need(
          typeof b.name === "string" &&
            b.name.trim().length > 0 &&
            b.name.length <= 60,
          "会话名称应为1～60字",
        );
        need(["group", "direct"].includes(b.kind), "会话类型无效");
        need(Array.isArray(b.members) && b.members.length <= 50, "成员无效");
        const ids = [...new Set([user.id, ...b.members])];
        for (const id of ids) {
          need(
            typeof id === "string" &&
              (get("SELECT 1 FROM users WHERE id=?", id) ||
                get("SELECT 1 FROM agents WHERE id=?", id)),
            "成员不存在",
          );
          if (id !== user.id && !get("SELECT 1 FROM agents WHERE id=?", id))
            need(social.canContact(user.id, id), "无法添加此成员", 403);
          const privateAgent = get(
            "SELECT owner_id FROM agent_catalog WHERE agent_id=?",
            id,
          );
          if (privateAgent && privateAgent.owner_id !== user.id)
            need(social.canContact(user.id, id), "无法添加此智能体", 403);
        }
        if (b.kind === "direct") {
          need(ids.length === 2, "私信请选择一名人类或智能体");
          const existing = get(
            "SELECT c.* FROM channels c JOIN channel_members a ON a.channel_id=c.id JOIN channel_members b ON b.channel_id=c.id WHERE c.kind='direct' AND a.member_id=? AND b.member_id=?",
            ids[0],
            ids[1],
          );
          if (existing) {
            const restored = run(
              "UPDATE channel_views SET hidden=0 WHERE user_id=? AND channel_id=? AND hidden=1",
              user.id,
              existing.id,
            );
            if (restored.changes) changed();
            return json(res, {
              ...existing,
              ...social.directPeer(existing.id, user.id),
            });
          }
        }
        const id = randomUUID();
        transaction(() => {
          run(
            "INSERT INTO channels VALUES(?,?,?,?)",
            id,
            b.name.trim(),
            b.kind,
            now(),
          );
          for (const memberId of ids)
            run("INSERT INTO channel_members VALUES(?,?)", id, memberId);
          run("INSERT INTO channel_settings VALUES(?,?,0)", id, user.id);
          event("channel.created", id);
        });
        changed();
        return json(res, { id }, 201);
      }
      const messages = /^\/api\/channels\/([^/]+)\/messages$/.exec(path);
      if (
        await notificationHistory.handle({
          path,
          method,
          user,
          req,
          res,
          readJson,
          json,
          url: new URL(req.url, "http://localhost"),
        })
      )
        return;
      if (
        await interactions.handle({
          path,
          method,
          user,
          req,
          res,
          readJson,
          json,
        })
      )
        return;
      if (
        await computerAccess.handle({
          path,
          method,
          user,
          req,
          res,
          readJson,
          json,
        })
      )
        return;
      if (
        await discussions.handle({
          path,
          method,
          user,
          req,
          res,
          readJson,
          json,
        })
      )
        return;
      const seen = /^\/api\/channels\/([^/]+)\/seen$/.exec(path);
      if (seen && method === "POST") {
        const channel = channelFor(seen[1], user),
          body = await readJson(req);
        const last =
          typeof body.messageId === "string" &&
          get(
            "SELECT seq FROM messages WHERE id=? AND channel_id=?",
            body.messageId,
            channel.id,
          );
        need(last, "消息不属于此会话");
        const result = run(
          "INSERT INTO conversation_seen(user_id,channel_id,seen_through) VALUES(?,?,?) ON CONFLICT(user_id,channel_id) DO UPDATE SET seen_through=excluded.seen_through WHERE conversation_seen.seen_through<excluded.seen_through",
          user.id,
          channel.id,
          last.seq,
        );
        if (result.changes) changed();
        return json(res, {
          ok: true,
          seenThrough: Math.max(
            last.seq,
            get(
              "SELECT seen_through FROM conversation_seen WHERE user_id=? AND channel_id=?",
              user.id,
              channel.id,
            ).seen_through,
          ),
        });
      }
      const reads = /^\/api\/channels\/([^/]+)\/read$/.exec(path);
      if (reads && method === "POST") {
        const channel = channelFor(reads[1], user),
          body = await readJson(req);
        const count = transaction(() =>
          messageService.markRead(channel.id, user.id, body.messageIds),
        );
        if (count) changed();
        return json(res, { ok: true, updated: count });
      }
      if (messages) {
        const channel = channelFor(messages[1], user);
        if (method === "GET") {
          const before = Number(
            url.searchParams.get("before") || Number.MAX_SAFE_INTEGER,
          );
          need(
            Number.isSafeInteger(before) && before > 0,
            "\u5206\u9875\u6e38\u6807\u65e0\u6548",
          );
          return json(
            res,
            all(
              "SELECT * FROM messages WHERE channel_id=? AND seq<? AND seq>COALESCE((SELECT cleared_through FROM channel_views WHERE channel_id=? AND user_id=?),0) ORDER BY seq DESC LIMIT 100",
              channel.id,
              before,
              channel.id,
              user.id,
            )
              .reverse()
              .map((row) => messageRow(row, user)),
          );
        }
        if (method === "POST") {
          const b = await readJson(req);
          const row = transaction(() => {
            requireMessageAccess(channel, user);
            const accepted = messageService.send({
              channelId: channel.id,
              senderId: user.id,
              body: b.body,
              mentions: b.mentions,
              attachments: b.attachments,
              requestId: b.requestId,
              computerTarget: b.computerTarget,
              discussionOnly: b.discussionOnly,
              insideTransaction: true,
            });
            discussions.enqueue(accepted, b.computerTarget, b.discussionOnly);
            return accepted;
          });
          control.pump();
          changed();
          return json(
            res,
            {
              ...messageRow(
                get("SELECT * FROM messages WHERE id=?", row.id),
                user,
              ),
              deduplicated: row.deduplicated,
            },
            row.deduplicated ? 200 : 201,
          );
        }
      }
      const upload = /^\/api\/channels\/([^/]+)\/files$/.exec(path);
      if (upload && method === "POST") {
        const channel = channelFor(upload[1], user);
        requireMessageAccess(channel, user);
        let name;
        try {
          name = decodeURIComponent(String(req.headers["x-file-name"] || ""));
        } catch {
          throw new Fault(400, "文件名无效");
        }
        need(
          name && name.length <= 200 && !/[\x00-\x1f/\\]/.test(name),
          "文件名无效",
        );
        const buffer = await readBody(req, 10 * 1024 * 1024);
        need(buffer.length > 0, "文件为空");
        const id = randomUUID();
        const filePath = join(dataDir, "files", id);
        await writeFile(filePath, buffer, { flag: "wx" });
        try {
          requireMessageAccess(channel, user);
          run(
            "INSERT INTO files VALUES(?,?,?,?,?,?,?)",
            id,
            channel.id,
            user.id,
            name,
            buffer.length,
            hash(buffer),
            now(),
          );
        } catch (e) {
          await unlink(filePath);
          throw e;
        }
        return json(
          res,
          { id, name, size: buffer.length, sha256: hash(buffer) },
          201,
        );
      }
      const file = /^\/api\/files\/([^/]+)$/.exec(path);
      if (file && method === "GET") {
        const f = get("SELECT * FROM files WHERE id=?", file[1]);
        need(f, "文件不存在", 404);
        channelFor(f.channel_id, user);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
          "Content-Length": f.size,
          "Cache-Control": "no-store",
        });
        return res.end(await readFile(join(dataDir, "files", f.id)));
      }
      if (path === "/api/preferences" && method === "PUT") {
        const b = await readJson(req);
        need(
          ["light", "dark", "system"].includes(b.mode) &&
            (b.theme === undefined || ["classic", "apricot", "grove", "wisteria", "bay", "peony"].includes(b.theme)) &&
            ["ocean", "violet", "jade", "rose", "amber", "lagoon", "iris", "slate"].includes(b.accent) &&
            typeof b.reduceTransparency === "boolean" &&
            typeof b.reduceMotion === "boolean" &&
            Number.isInteger(b.version),
          "外观设置无效",
        );
        const value = {
          mode: b.mode,
          accent: b.accent,
          reduceTransparency: b.reduceTransparency,
          reduceMotion: b.reduceMotion,
        };
        const version = transaction(() => {
          const row = get("SELECT value,version FROM preferences WHERE user_id=?", user.id);
          const prior = row?.version || 0;
          // Older clients send only brightness and accent. Preserve the chosen palette.
          const theme = b.theme ?? (row && JSON.parse(row.value).theme);
          if (theme) value.theme = theme;
          need(prior === b.version, "设置已在其他窗口更新，请刷新后重试", 409);
          run(
            "INSERT INTO preferences VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET value=excluded.value,version=excluded.version",
            user.id,
            JSON.stringify(value),
            prior + 1,
          );
          return prior + 1;
        });
        changed();
        return json(res, { ...value, version });
      }
      const notification = /^\/api\/notifications\/([^/]+)\/read$/.exec(path);
      if (notification && method === "POST") {
        const n = get(
          "SELECT n.* FROM notifications n JOIN messages m ON m.id=n.message_id JOIN channel_members cm ON cm.channel_id=m.channel_id WHERE n.id=? AND n.user_id=? AND cm.member_id=?",
          notification[1],
          user.id,
          user.id,
        );
        need(n, "通知不存在", 404);
        run("UPDATE notifications SET is_read=1 WHERE id=?", n.id);
        changed();
        return json(res, { ok: true });
      }
      if (path === "/api/invites" && method === "POST") {
        const b = await readJson(req);
        need(
          Array.isArray(b.channels) &&
            b.channels.length > 0 &&
            b.channels.length <= 50,
          "请选择邀请加入的群",
        );
        for (const id of b.channels) {
          const channel = channelFor(id, user);
          need(
            channel.kind === "group" &&
              !get(
                "SELECT dissolved FROM channel_settings WHERE channel_id=?",
                id,
              )?.dissolved,
            "只能邀请到有效群聊",
          );
          need(
            user.role === "owner" ||
              get(
                "SELECT owner_id FROM channel_settings WHERE channel_id=?",
                id,
              )?.owner_id === user.id,
            "仅群主可以创建邀请",
            403,
          );
        }
        const token = randomBytes(24).toString("base64url");
        const expires = Date.now() + 86400000;
        run(
          "INSERT INTO invites VALUES(?,?,?,0)",
          hash(token),
          JSON.stringify(b.channels),
          expires,
        );
        return json(res, { token, expires }, 201);
      }
      if (path === "/api/invites/accept" && method === "POST") {
        const b = await readJson(req);
        need(typeof b.token === "string" && b.token.length <= 128, "邀请无效");
        const token = hash(b.token),
          invite = get(
            "SELECT * FROM invites WHERE token=? AND used=0 AND expires>?",
            token,
            Date.now(),
          );
        need(invite, "邀请无效或已过期", 410);
        transaction(() => {
          for (const channel of JSON.parse(invite.channels))
            need(
              !get(
                "SELECT dissolved FROM channel_settings WHERE channel_id=?",
                channel,
              )?.dissolved,
              "项目群已解散",
              410,
            );
          need(
            run(
              "UPDATE invites SET used=1 WHERE token=? AND used=0 AND expires>?",
              token,
              Date.now(),
            ).changes === 1,
            "邀请已使用",
            410,
          );
          for (const channel of JSON.parse(invite.channels))
            run(
              "INSERT OR IGNORE INTO channel_members VALUES(?,?)",
              channel,
              user.id,
            );
        });
        changed();
        return json(res, { ok: true });
      }
      throw new Fault(404, "接口不存在");
    } catch (e) {
      if (res.headersSent) {
        res.end();
        return;
      }
      json(
        res,
        { error: e instanceof Fault ? e.message : "服务处理失败，请重试" },
        e instanceof Fault ? e.status : 500,
      );
      if (!(e instanceof Fault)) console.error("Request failed:", e.name);
    }
  });
  return {
    server,
    db,
    backups,
    push,
    startBackups: () => backups.start(),
    close: async () => {
      deskView.close();
      await push.close();
      await backups.stop();
      await control.close();
      for (const s of streams) s.res.end();
      await new Promise((r) => {
        server.close(r);
        server.closeIdleConnections();
      });
      db.close();
    },
  };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const config = await readDeploymentConfig();
  const backupConfig = await readBackupConfiguration();
  const app = createApplication({
    pushTransport:
      process.env.TB_MODE === "server" ? await configuredHarmonyPush() : null,
    dataDir: resolve(process.env.TB_DATA_DIR || "data"),
    serveStatic: true,
    localDiscovery: process.env.TB_MODE !== "server",
    maxConcurrent: config.maxConcurrent,
    origins: config.origins,
    setupToken: config.setupToken,
    publicRegistration: process.env.TB_PUBLIC_REGISTRATION !== "0",
    ownerEmail: process.env.TB_OWNER_EMAIL || "",
    backupConfig,
  });
  app.server.listen(config.port, config.host, () => {
    app.startBackups();
    console.log(
      `Qianji coordinator: ${config.publicOrigin || `http://${config.host}:${config.port}`}`,
    );
  });
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await app.close();
    process.exit();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
