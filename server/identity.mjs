import { randomInt, randomUUID, createHash } from "node:crypto";
const digest = (text) => createHash("sha256").update(text).digest("hex");
export const normalizeEmail = (value) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";
export function validatePassword(value, need) {
  need(
    typeof value === "string" && value.length >= 8 && value.length <= 12,
    "新密码应为8～12个字符",
  );
}
export function createIdentity({
  db,
  need,
  sendMail,
  passwordCheck,
  passwordHash,
  session,
  changed,
  publicRegistration = false,
}) {
  const sending = new Set();
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function consume(email, code, purpose, userId) {
    const challenge = get(
      "SELECT * FROM email_challenges WHERE email=? AND purpose=? AND user_id IS ? AND used=0 ORDER BY created DESC LIMIT 1",
      email,
      purpose,
      userId || null,
    );
    need(
      challenge && challenge.expires > Date.now() && challenge.attempts < 5,
      "验证码无效或已过期",
    );
    run(
      "UPDATE email_challenges SET attempts=attempts+1 WHERE id=?",
      challenge.id,
    );
    need(
      typeof code === "string" &&
        /^\d{6}$/.test(code) &&
        digest(challenge.id + ":" + code) === challenge.code_hash,
      "验证码不正确",
    );
    need(
      run(
        "UPDATE email_challenges SET used=1 WHERE id=? AND used=0",
        challenge.id,
      ).changes === 1,
      "验证码已使用",
    );
  }
  async function issue(body, user) {
    const email = normalizeEmail(body.email);
    need(
      email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
      "请输入有效邮箱",
    );
    const resetting = body.purpose === "reset";
    const target = resetting
      ? get(
          "SELECT u.* FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE p.email=? AND p.email_verified=1",
          email,
        )
      : null;
    const purpose = resetting ? "reset" : user ? "bind" : "signup";
    if (user && !resetting)
      need(
        typeof body.currentPassword === "string" &&
          body.currentPassword.length <= 128 &&
          (await passwordCheck(body.currentPassword, user.password)),
        "当前密码不正确",
        401,
      );
    else if (!resetting && !publicRegistration && get("SELECT 1 FROM users LIMIT 1")) {
      const invitation =
        typeof body.token === "string" &&
        get(
          "SELECT * FROM invites WHERE token=? AND used=0 AND expires>?",
          digest(body.token),
          Date.now(),
        );
      need(invitation, "仅持有效邀请的成员可以验证注册邮箱", 403);
    }
    need(
      resetting ||
        !get(
          "SELECT 1 FROM user_profiles WHERE email=? AND user_id<>?",
          email,
          user?.id || "",
        ),
      "此邮箱已绑定其他账号",
      409,
    );
    need(
      !get(
        "SELECT 1 FROM email_challenges WHERE email=? AND created>?",
        email,
        Date.now() - 60000,
      ),
      "请60秒后再获取验证码",
      429,
    );
    need(
      typeof sendMail === "function",
      "邮件服务尚未配置，请由管理员配置SMTP后再试",
      503,
    );
    need(!sending.has(email), "验证码正在发送，请稍候", 429);
    sending.add(email);
    const id = randomUUID(),
      code = String(randomInt(100000, 1000000));
    // Do not persist an apparently usable code if delivery fails; never log the code.
    try {
      if (!resetting || target)
        await sendMail({
          to: email,
          subject: "千机 · Qianji — email verification",
          text: `Your verification code is ${code}. It expires in 10 minutes. Do not share it in a project chat.`,
        });
    } catch {
      need(false, "验证码邮件发送失败，请稍后重试", 503);
    } finally {
      sending.delete(email);
    }
    run(
      "INSERT INTO email_challenges VALUES(?,?,?,?,?,?,0,0,?)",
      id,
      email,
      purpose,
      (resetting ? target?.id : user?.id) || null,
      digest(id + ":" + code),
      Date.now() + 600000,
      Date.now(),
    );
    return resetting
      ? { accepted: true, retryAfterSeconds: 60 }
      : { sent: true, retryAfterSeconds: 60 };
  }
  async function handle({
    path,
    method,
    user,
    req,
    res,
    readJson,
    json,
    transaction,
  }) {
    if (path === "/api/auth/email/code" && method === "POST") {
      json(res, await issue(await readJson(req), user));
      return true;
    }
    if (path === "/api/auth/password/reset" && method === "POST") {
      const b = await readJson(req),
        email = normalizeEmail(b.email);
      validatePassword(b.newPassword, need);
      const target = get(
        "SELECT u.* FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE p.email=? AND p.email_verified=1",
        email,
      );
      need(target, "验证码无效或已过期");
      consume(email, b.code, "reset", target.id);
      const password = await passwordHash(b.newPassword);
      transaction(() => {
        need(
          get(
            "SELECT 1 FROM user_profiles WHERE user_id=? AND email=? AND email_verified=1",
            target.id,
            email,
          ),
          "邮箱绑定已变化，请重新获取验证码",
          409,
        );
        need(
          run(
            "UPDATE users SET password=? WHERE id=? AND password=?",
            password,
            target.id,
            target.password,
          ).changes === 1,
          "密码已在其他窗口变更，请重新获取验证码",
          409,
        );
        run("DELETE FROM sessions WHERE user_id=?", target.id);
        run(
          "UPDATE email_challenges SET used=1 WHERE user_id=? AND purpose='reset'",
          target.id,
        );
      });
      changed();
      json(res, { changed: true, allSessionsRevoked: true });
      return true;
    }
    if (!user) return false;
    if (path === "/api/account/profile" && method === "PUT") {
      const b = await readJson(req);
      need(
        typeof b.name === "string" &&
          b.name.trim().length > 0 &&
          b.name.trim().length <= 40 &&
          ["zh-CN", "en"].includes(b.language),
        "资料格式无效",
      );
      const value = transaction(() => {
        const old = get("SELECT * FROM user_profiles WHERE user_id=?", user.id);
        need(
          (old?.version || 0) === b.version,
          "资料已在其他窗口更新，请刷新",
          409,
        );
        run(
          "INSERT INTO user_profiles(user_id,display_name,language,version) VALUES(?,?,?,1) ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,language=excluded.language,version=user_profiles.version+1",
          user.id,
          b.name.trim(),
          b.language,
        );
        return { version: (old?.version || 0) + 1 };
      });
      changed();
      json(res, value);
      return true;
    }
    if (path === "/api/account/password" && method === "POST") {
      const b = await readJson(req);
      validatePassword(b.newPassword, need);
      need(
        typeof b.currentPassword === "string" &&
          b.currentPassword.length <= 128 &&
          (await passwordCheck(b.currentPassword, user.password)),
        "当前密码不正确",
        401,
      );
      const password = await passwordHash(b.newPassword);
      transaction(() => {
        run("UPDATE users SET password=? WHERE id=?", password, user.id);
        run("DELETE FROM sessions WHERE user_id=?", user.id);
      });
      session(res, user.id);
      changed();
      json(res, { changed: true, otherSessionsRevoked: true });
      return true;
    }
    if (path === "/api/account/email" && method === "PUT") {
      const b = await readJson(req),
        email = normalizeEmail(b.email);
      need(
        typeof b.currentPassword === "string" &&
          b.currentPassword.length <= 128 &&
          (await passwordCheck(b.currentPassword, user.password)),
        "当前密码不正确",
        401,
      );
      need(
        !get(
          "SELECT 1 FROM user_profiles WHERE email=? AND user_id<>?",
          email,
          user.id,
        ),
        "此邮箱已绑定其他账号",
        409,
      );
      consume(email, b.code, "bind", user.id);
      run(
        "INSERT INTO user_profiles(user_id,email,email_verified,version) VALUES(?,?,1,1) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email,email_verified=1,version=user_profiles.version+1",
        user.id,
        email,
      );
      changed();
      json(res, { verified: true });
      return true;
    }
    return false;
  }
  return { consume, handle };
}
