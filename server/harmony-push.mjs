import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  randomBytes,
  sign,
} from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const encode = (body) =>
  Buffer.from(JSON.stringify(body)).toString("base64url");

// Huawei Push Kit, HarmonyOS v3. Never serialize provider errors, device
// addresses, authorization headers or any portion of a message into logs.
export function harmonyTransport({
  projectId,
  account,
  request = fetch,
  clock = Date.now,
}) {
  if (
    !/^\d{6,30}$/.test(projectId) ||
    typeof account.key_id !== "string" ||
    !account.key_id ||
    typeof account.sub_account !== "string" ||
    !account.sub_account ||
    (account.project_id != null && String(account.project_id) !== projectId)
  )
    throw Error("Push account configuration mismatch");
  const key = createPrivateKey(account.private_key);
  if (
    key.asymmetricKeyType !== "rsa" ||
    key.asymmetricKeyDetails.modulusLength < 2048
  )
    throw Error("Unsupported push key");
  const vaultKey = createHash("sha256")
    .update("three-body/push/devices/v1:" + projectId)
    .update(key.export({ format: "der", type: "pkcs8" }))
    .digest();
  let cached = "",
    renew = 0;
  function auth() {
    const now = Math.floor(clock() / 1000);
    if (cached && now < renew) return cached;
    const claims =
      encode({ alg: "PS256", typ: "JWT", kid: account.key_id }) +
      "." +
      encode({
        iss: account.sub_account,
        aud: "https://oauth-login.cloud.huawei.com/oauth2/v3/token",
        iat: now,
        exp: now + 3600,
      });
    cached =
      claims +
      "." +
      sign("sha256", Buffer.from(claims), {
        key,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      }).toString("base64url");
    renew = now + 3300;
    return cached;
  }
  return {
    seal(token, scope) {
      const iv = randomBytes(12),
        c = createCipheriv("aes-256-gcm", vaultKey, iv);
      c.setAAD(Buffer.from(scope));
      const buffer = Buffer.concat([c.update(token, "utf8"), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), buffer]).toString("base64");
    },
    open(blob, scope) {
      const buf = Buffer.from(blob, "base64"),
        c = createDecipheriv("aes-256-gcm", vaultKey, buf.subarray(0, 12));
      c.setAuthTag(buf.subarray(12, 28));
      c.setAAD(Buffer.from(scope));
      return Buffer.concat([c.update(buf.subarray(28)), c.final()]).toString(
        "utf8",
      );
    },
    async send(token, english, signal, requestTtl = 0, noticeId = "") {
      const response = await request(
        "https://push-api.cloud.huawei.com/v3/" + projectId + "/messages:send",
        {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            Authorization: "Bearer " + auth(),
            "Content-Type": "application/json",
            "push-type": "0",
          },
          body: JSON.stringify({
            payload: {
              notification: {
                category: "IM",
                title: english ? "Qianji" : "千机",
                body: requestTtl
                  ? english
                    ? "A task needs your input. Open Qianji to review it."
                    : "有任务等待你处理，请打开千机查看。"
                  : english
                    ? "You have new messages. Open Qianji to view them."
                    : "有新消息，打开千机查看。",
                foregroundShow: false,
                clickAction: {
                  actionType: 0,
                  ...(noticeId ? { data: { tbNotice: noticeId, tbInbox: "v1" } } : {}),
                },
              },
            },
            target: { token: [token] },
            pushOptions: { ttl: requestTtl || 300 },
          }),
        },
      );
      if (response.status === 401) renew = 0;
      const data = await response.json().catch(() => null);
      if (response.ok && String(data?.code) === "80000000") return "sent";
      if (String(data?.code) === "80300007") return "invalid";
      return "retry";
    },
  };
}
export async function configuredHarmonyPush(env = process.env) {
  const path = env.TB_HARMONY_PUSH_ACCOUNT;
  if (!path) return null;
  try {
    if (!isAbsolute(path)) throw Error();
    const meta = await lstat(path);
    if (
      !meta.isFile() ||
      meta.size > 32768 ||
      (process.platform !== "win32" && meta.mode & 0o007)
    )
      throw Error();
    return harmonyTransport({
      projectId: env.TB_HARMONY_PUSH_PROJECT || "",
      account: JSON.parse(await readFile(path, "utf8")),
    });
  } catch {
    console.warn("HarmonyOS push unavailable. Verify server account settings.");
    return null;
  }
}
const scopeOf = (r) =>
  JSON.stringify([r.user_id, r.installation_id, r.session_hash]);
export function createHarmonyPush({
  db,
  need,
  transaction,
  transport,
  clock = Date.now,
  interval = 3000,
}) {
  const run = (sql, ...args) => db.prepare(sql).run(...args),
    get = (sql, ...args) => db.prepare(sql).get(...args);
  const status = () => ({ ok: true, configured: !!transport });
  // Live forms have no chat message or persistent queue row. Bind a short
  // reminder to each current installation and session, never a raw token.
  const requests = new Map();
  // Only a random, single-use handle leaves the coordinator. A restart
  // invalidates old taps. The handle grants no access by itself.
  const opens = new Map();
  function remember(target, messageId, interactionId, expires) {
    const id = randomBytes(16).toString("hex");
    if (opens.size >= 4096) opens.delete(opens.keys().next().value);
    opens.set(id, {
      scope: scopeOf(target), tokenHash: target.token_hash, messageId,
      interactionId, expires,
    });
    return id;
  }
  function open(user, session, body) {
    const { installationId, noticeId } = body;
    const expired = "通知已失效，请查看当前消息和待办";
    const item = opens.get(noticeId);
    need(item && item.expires > clock(), expired, 410);
    need(typeof installationId === "string" && item.scope === scopeOf({
      user_id: user.id, session_hash: session, installation_id: installationId,
    }) && get(
      "SELECT 1 FROM harmony_push_devices WHERE token_hash=? AND user_id=? AND session_hash=? AND installation_id=?",
      item.tokenHash, user.id, session, installationId,
    ), expired, 410);
    opens.delete(noticeId);
    if (item.interactionId) return { kind: "request", id: item.interactionId };
    const row = get(
      `SELECT m.id,m.channel_id,m.request_id,a.kind FROM messages m
       JOIN channel_members cm ON cm.channel_id=m.channel_id AND cm.member_id=?
       JOIN actors a ON a.id=m.sender_id
       JOIN channel_settings cs ON cs.channel_id=m.channel_id AND cs.dissolved=0
       LEFT JOIN channel_views v ON v.channel_id=m.channel_id AND v.user_id=cm.member_id
       WHERE m.id=? AND m.seq>COALESCE(v.cleared_through,0) AND COALESCE(v.hidden,0)=0`,
      user.id, item.messageId,
    );
    need(row, expired, 410);
    if (row.kind === "agent" && /^(?:operation|access)-request-/.test(row.request_id))
      return { kind: "approval", id: row.id };
    return { kind: "message", id: row.channel_id };
  }
  function request(owner, id, expires, pending) {
    if (!transport || abort.signal.aborted) return;
    const now = clock();
    const devices = db.prepare(
      `SELECT token_hash, installation_id, p.user_id, session_hash
         FROM harmony_push_devices p JOIN sessions s ON s.token=p.session_hash
        WHERE p.user_id=? AND s.user_id=p.user_id AND s.expires>?`,
    ).all(owner, now);
    for (const device of devices) {
      const key = device.token_hash;
      const queue = requests.get(key) ?? new Map();
      queue.set(id, { scope: scopeOf(device), expires, pending, due: now, tries: 0 });
      requests.set(key, queue);
    }
  }
  function pruneRequests(owner, installation) {
    for (const [id, item] of opens) {
      const [userId, installationId] = JSON.parse(item.scope);
      if (userId === owner && installationId === installation)
        opens.delete(id);
    }
    for (const [key, queue] of requests) {
      const device = get(
        "SELECT installation_id,user_id,session_hash FROM harmony_push_devices WHERE token_hash=?",
        key,
      );
      const scope = device && scopeOf(device);
      for (const [id, item] of queue)
        if (scope !== item.scope) queue.delete(id);
      if (!queue.size) requests.delete(key);
    }
  }
  function update(user, session, body) {
    const { enabled, token, installationId: id } = body;
    need(
      typeof enabled === "boolean" &&
        typeof id === "string" &&
        /^[a-f0-9-]{36}$/.test(id),
      "请核对本机通知设置",
    );
    need(
      get(
        "SELECT 1 FROM sessions WHERE token=? AND user_id=? AND expires>?",
        session,
        user.id,
        clock(),
      ),
      "请重新登录",
      401,
    );
    if (!enabled) {
      run(
        "DELETE FROM harmony_push_devices WHERE installation_id=? AND user_id=? AND session_hash=?",
        id,
        user.id,
        session,
      );
      pruneRequests(user.id, id);
      return status();
    }
    need(
      get(
        "SELECT 1 FROM client_devices WHERE id=? AND user_id=? AND kind='mobile' AND platform LIKE 'HarmonyOS%'",
        id,
        user.id,
      ),
      "请先连接本机",
      409,
    );
    if (!transport) return status();
    need(
      typeof token === "string" && /^[!-~]{16,4096}$/.test(token),
      "通知服务暂时无法连接",
    );
    const d = hash(token),
      blob = transport.seal(
        token,
        scopeOf({
          user_id: user.id,
          installation_id: id,
          session_hash: session,
        }),
      );
    transaction(() => {
      // On a token rotation, device sign-in change or account switch, discard
      // the old private queue as well as its binding. A refresh is idempotent.
      run(
        `DELETE FROM harmony_push_devices WHERE (token_hash=? OR (installation_id=? AND user_id=?))
        AND NOT (token_hash=? AND installation_id=? AND user_id=? AND session_hash=?)`,
        d,
        id,
        user.id,
        d,
        id,
        user.id,
        session,
      );
      run(
        `INSERT INTO harmony_push_devices VALUES(?,?,?,?,?,?)
        ON CONFLICT(token_hash) DO UPDATE SET sealed_token=excluded.sealed_token,updated=excluded.updated`,
        d,
        blob,
        id,
        user.id,
        session,
        clock(),
      );
    });
    pruneRequests();
    return status();
  }
  const abort = new AbortController();
  let running = null;
  async function flush() {
    const now = clock();
    for (const [id, item] of opens) if (item.expires <= now) opens.delete(id);
    run(
      "DELETE FROM harmony_push_devices WHERE NOT EXISTS(SELECT 1 FROM sessions WHERE token=session_hash AND expires>?)",
      now,
    );
    run(
      "DELETE FROM harmony_push_queue WHERE created<? OR attempts>=4",
      now - 300000,
    );
    if (!transport || abort.signal.aborted) return;
    const devices = db
      .prepare(
        "SELECT token_hash,MIN(due) first_due FROM harmony_push_queue WHERE due<=? GROUP BY token_hash ORDER BY first_due LIMIT 24",
      )
      .all(now);
    for (const [token_hash, queue] of requests) {
      for (const [id, item] of queue)
        if (item.expires <= now + 1000 || item.tries >= 4) queue.delete(id);
      if (!queue.size) requests.delete(token_hash);
      else if (!devices.some((d) => d.token_hash === token_hash)) {
        const first_due = Math.min(...Array.from(queue.values(), (r) => r.due));
        if (first_due <= now) devices.push({ token_hash, first_due });
      }
    }
    devices.sort((a, b) => a.first_due - b.first_due);
    await Promise.all(
      devices.slice(0, 24).map(async ({ token_hash: d }) => {
        const target = get(
          `SELECT p.*,u.language FROM harmony_push_devices p JOIN sessions s ON s.token=p.session_hash AND s.user_id=p.user_id
          JOIN client_devices cd ON cd.id=p.installation_id AND cd.user_id=p.user_id AND cd.kind='mobile'
          LEFT JOIN user_profiles u ON u.user_id=p.user_id WHERE p.token_hash=? AND s.expires>?`,
          d,
          now,
        );
        if (!target) {
          requests.delete(d);
          run("DELETE FROM harmony_push_devices WHERE token_hash=?", d);
          return;
        }
        // Recheck membership and read state at dispatch, not just at enqueue.
        run(
          `DELETE FROM harmony_push_queue WHERE token_hash=? AND NOT EXISTS(
        SELECT 1 FROM messages m JOIN channel_members cm ON cm.channel_id=m.channel_id AND cm.member_id=?
        JOIN message_reads mr ON mr.message_id=m.id AND mr.member_id=cm.member_id AND mr.read_at IS NULL
        JOIN channel_settings cs ON cs.channel_id=m.channel_id AND cs.dissolved=0
        LEFT JOIN conversation_seen v ON v.channel_id=m.channel_id AND v.user_id=cm.member_id
        WHERE m.id=harmony_push_queue.message_id AND m.sender_id<>cm.member_id AND m.seq>COALESCE(v.seen_through,0))`,
          d,
          target.user_id,
        );
        const row = get(
          "SELECT MAX(rowid) last,MAX(attempts) tries FROM harmony_push_queue WHERE token_hash=? AND due<=?",
          d,
          now,
        );
        const queue = requests.get(d);
        const reminders = [];
        let requestTtl = 0;
        if (queue) {
          for (const [id, item] of queue) {
            if (item.scope !== scopeOf(target) || !item.pending(target.user_id, id)) {
              queue.delete(id);
            } else if (item.due <= now) {
              reminders.push([id, item]);
              const ttl = Math.floor((item.expires - now) / 1000);
              requestTtl = Math.min(requestTtl || 300, ttl);
            }
          }
          if (!queue.size) requests.delete(d);
        }
        if (!row.last && !reminders.length) return;
        let token;
        try {
          token = transport.open(target.sealed_token, scopeOf(target));
        } catch {
          requests.delete(d);
          run("DELETE FROM harmony_push_devices WHERE token_hash=?", d);
          return;
        }
        let result = "retry";
        const reminder = reminders.at(-1);
        const message = row.last && get(
          `SELECT q.message_id FROM harmony_push_queue q
           JOIN messages m ON m.id=q.message_id
           WHERE q.token_hash=? AND q.due<=? AND q.rowid<=?
           ORDER BY (m.request_id LIKE 'operation-request-%' OR m.request_id LIKE 'access-request-%') DESC,
                    q.rowid DESC LIMIT 1`,
          d, now, row.last,
        );
        const noticeId = remember(target, message?.message_id, reminder?.[0],
          Math.min(now + 900000, reminder?.[1].expires ?? Infinity));
        try {
          result = await transport.send(
            token,
            target.language === "en",
            AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
            requestTtl,
            noticeId,
          );
        } catch {}
        if (result !== "sent") opens.delete(noticeId);
        if (abort.signal.aborted) return;
        if (
          !get(
            "SELECT 1 FROM harmony_push_devices WHERE token_hash=? AND session_hash=? AND user_id=? AND installation_id=?",
            d,
            target.session_hash,
            target.user_id,
            target.installation_id,
          )
        )
          return;
        for (const [id, item] of reminders) {
          if (result === "sent" || result === "invalid") queue.delete(id);
          else item.due = clock() + 5000 * 3 ** item.tries++;
        }
        if (requests.get(d) === queue && queue && !queue.size) requests.delete(d);
        if (result === "invalid")
          run("DELETE FROM harmony_push_devices WHERE token_hash=?", d);
        else if (result === "sent")
          run(
            "DELETE FROM harmony_push_queue WHERE token_hash=? AND due<=? AND rowid<=?",
            d,
            now,
            row.last,
          );
        else
          run(
            "UPDATE harmony_push_queue SET attempts=attempts+1,due=? WHERE token_hash=? AND due<=? AND rowid<=?",
            clock() + 5000 * 3 ** row.tries,
            d,
            now,
            row.last,
          );
      }),
    );
  }
  const dispatch = () =>
    running ??
    (running = flush().finally(() => {
      running = null;
    }));
  const timer =
    transport && interval
      ? setInterval(
          () => dispatch().catch(() => console.warn("Push dispatch deferred.")),
          interval,
        ).unref()
      : null;
  return {
    update,
    status,
    request,
    open,
    dispatch,
    async close() {
      clearInterval(timer);
      requests.clear();
      opens.clear();
      abort.abort();
      await running?.catch(() => {});
    },
  };
}
