import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplication } from "../server/index.mjs";
import { validatePassword } from "../server/identity.mjs";
import { listenFixture } from "./fixtures/http.mjs";
async function fixture(t, mailEnabled = true) {
  const dir = await mkdtemp(join(tmpdir(), "three-body-identity-code-")),
    mailbox = [];
  const app = createApplication({
    dataDir: dir,
    localDiscovery: false,
    sendMail: mailEnabled
      ? async (m) => {
          mailbox.push(m);
        }
      : null,
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  await listenFixture(app.server);
  function client() {
    let cookie = "";
    return async (path, method = "GET", body) => {
      const r = await fetch(
        "http://127.0.0.1:" + app.server.address().port + "/api" + path,
        {
          method,
          signal: AbortSignal.timeout(5000),
          headers: {
            "Content-Type": "application/json",
            Origin: "http://127.0.0.1:4173",
            "X-TB-Request": "1",
            ...(cookie ? { Cookie: cookie } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
      );
      if (r.headers.get("set-cookie"))
        cookie = r.headers.get("set-cookie").split(";")[0];
      return { status: r.status, data: await r.json() };
    };
  }
  return {
    app,
    client,
    mailbox,
    owner: client(),
    code: () => mailbox.at(-1).text.match(/\b\d{6}\b/)[0],
  };
}
test("new accounts require a one-time email proof; login accepts verified email and 8–12 character passwords", async (t) => {
  const f = await fixture(t),
    input = {
      name: "Fixture owner",
      password: "test-pass-12",
      email: "OWNER@example.invalid",
    };
  assert.equal((await f.owner("/setup", "POST", input)).status, 400);
  assert.equal(
    (await f.owner("/auth/email/code", "POST", { email: input.email })).status,
    200,
  );
  assert.equal(f.mailbox.length, 1);
  const challenge = f.app.db.prepare("SELECT * FROM email_challenges").get();
  assert.equal(challenge.code_hash.length, 64);
  assert.notEqual(challenge.code_hash, f.code());
  assert.equal(
    (await f.owner("/setup", "POST", { ...input, code: f.code() })).status,
    201,
  );
  const me = (await f.owner("/state")).data.me;
  assert.equal(me.email, "owner@example.invalid");
  assert.equal(me.emailVerified, true);
  assert.equal(
    (
      await f.client()("/login", "POST", {
        name: "OWNER@example.invalid",
        password: input.password,
      })
    ).status,
    200,
  );
  assert.equal(
    (await f.owner("/setup", "POST", { ...input, code: f.code() })).status,
    409,
  );
});
test("email code failures are counted, expire, and never pretend delivery when SMTP is missing", async (t) => {
  const f = await fixture(t);
  await f.owner("/auth/email/code", "POST", { email: "code@example.invalid" });
  const input = {
    name: "Fixture",
    password: "12345678",
    email: "code@example.invalid",
  };
  for (let i = 0; i < 5; i++)
    assert.equal(
      (await f.owner("/setup", "POST", { ...input, code: "000000" })).status,
      400,
    );
  assert.equal(
    f.app.db.prepare("SELECT attempts FROM email_challenges").get().attempts,
    5,
  );
  assert.equal(
    (await f.owner("/setup", "POST", { ...input, code: f.code() })).status,
    400,
  );
  const missing = await fixture(t, false);
  assert.equal(
    (
      await missing.owner("/auth/email/code", "POST", {
        email: "none@example.invalid",
      })
    ).status,
    503,
  );
  assert.equal(missing.mailbox.length, 0);
  const expired = await fixture(t);
  await expired.owner("/auth/email/code", "POST", { email: input.email });
  expired.app.db.prepare("UPDATE email_challenges SET expires=0").run();
  assert.equal(
    (await expired.owner("/setup", "POST", { ...input, code: expired.code() }))
      .status,
    400,
  );
});
test("new password policy accepts both boundaries and rejects values outside the requested 8–12 range", () => {
  const need = (condition) => {
    if (!condition) throw new Error("Invalid password");
  };
  for (const length of [8, 12])
    assert.doesNotThrow(() => validatePassword("a".repeat(length), need));
  for (const length of [7, 13])
    assert.throws(() => validatePassword("a".repeat(length), need));
});
test("changing a password requires the current password and revokes other platform sessions", async (t) => {
  const f = await fixture(t),
    password = "old-pass-123";
  await f.owner("/auth/email/code", "POST", { email: "owner@example.invalid" });
  await f.owner("/setup", "POST", {
    name: "Fixture",
    password,
    email: "owner@example.invalid",
    code: f.code(),
  });
  const other = f.client();
  await other("/login", "POST", { name: "owner@example.invalid", password });
  assert.equal(
    (
      await f.owner("/account/password", "POST", {
        currentPassword: "wrong",
        newPassword: "new-pass-123",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await f.owner("/account/password", "POST", {
        currentPassword: password,
        newPassword: "short",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.owner("/account/password", "POST", {
        currentPassword: password,
        newPassword: "new-pass-123",
      })
    ).status,
    200,
  );
  assert.equal((await other("/state")).status, 401);
  assert.equal((await f.owner("/state")).status, 200);
});

async function recoveryAccount(t) {
  const f = await fixture(t),
    email = "recovery@example.invalid",
    password = "old-pass-123";
  await f.owner("/auth/email/code", "POST", { email });
  await f.owner("/setup", "POST", {
    name: "Recovery fixture",
    email,
    password,
    code: f.code(),
  });
  f.app.db.prepare("UPDATE email_challenges SET created=0").run();
  return { ...f, email, password };
}
test("verified email recovery changes the password once and revokes all platform sessions", async (t) => {
  const f = await recoveryAccount(t),
    other = f.client(),
    anonymous = f.client();
  await other("/login", "POST", { name: f.email, password: f.password });
  assert.equal(
    (
      await anonymous("/auth/email/code", "POST", {
        email: f.email,
        purpose: "reset",
      })
    ).status,
    200,
  );
  const code = f.code(),
    body = { email: f.email, code, newPassword: "new-pass-123" };
  const result = await anonymous("/auth/password/reset", "POST", body);
  assert.equal(result.status, 200);
  assert.equal(result.data.allSessionsRevoked, true);
  assert.equal((await f.owner("/state")).status, 401);
  assert.equal((await other("/state")).status, 401);
  assert.equal(
    (await anonymous("/auth/password/reset", "POST", body)).status,
    400,
  );
  assert.equal(
    (await anonymous("/login", "POST", { name: f.email, password: f.password }))
      .status,
    401,
  );
  assert.equal(
    (
      await anonymous("/login", "POST", {
        name: f.email,
        password: body.newPassword,
      })
    ).status,
    200,
  );
});
test("recovery requests do not reveal account existence and never send unknown-address mail", async (t) => {
  const f = await recoveryAccount(t),
    anonymous = f.client(),
    mailCount = f.mailbox.length;
  const unknown = await anonymous("/auth/email/code", "POST", {
    email: "unknown@example.invalid",
    purpose: "reset",
  });
  assert.equal(unknown.status, 200);
  assert.equal(f.mailbox.length, mailCount);
  const known = await anonymous("/auth/email/code", "POST", {
    email: f.email,
    purpose: "reset",
  });
  assert.deepEqual(known, unknown);
  assert.equal(f.mailbox.length, mailCount + 1);
  assert.equal(
    (
      await anonymous("/auth/password/reset", "POST", {
        email: "unknown@example.invalid",
        code: f.code(),
        newPassword: "new-pass-123",
      })
    ).status,
    400,
  );
});
test("recovery codes are purpose bound, attempt limited, and cannot bypass password length", async (t) => {
  const f = await recoveryAccount(t),
    anonymous = f.client();
  await f.owner("/auth/email/code", "POST", {
    email: "other@example.invalid",
    currentPassword: f.password,
  });
  const bindCode = f.code();
  assert.equal(
    (
      await anonymous("/auth/password/reset", "POST", {
        email: f.email,
        code: bindCode,
        newPassword: "new-pass-123",
      })
    ).status,
    400,
  );
  await anonymous("/auth/email/code", "POST", {
    email: f.email,
    purpose: "reset",
  });
  const code = f.code();
  assert.equal(
    (
      await anonymous("/auth/password/reset", "POST", {
        email: f.email,
        code,
        newPassword: "short",
      })
    ).status,
    400,
  );
  assert.equal(
    f.app.db
      .prepare(
        "SELECT attempts FROM email_challenges WHERE purpose='reset' AND email=?",
      )
      .get(f.email).attempts,
    0,
  );
  for (let i = 0; i < 5; i++)
    assert.equal(
      (
        await anonymous("/auth/password/reset", "POST", {
          email: f.email,
          code: "000000",
          newPassword: "new-pass-123",
        })
      ).status,
      400,
    );
  assert.equal(
    (
      await anonymous("/auth/password/reset", "POST", {
        email: f.email,
        code,
        newPassword: "new-pass-123",
      })
    ).status,
    400,
  );
  assert.equal((await f.owner("/state")).status, 200);
});
