import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createApplication } from "../server/index.mjs";
import { listenFixture } from "./fixtures/http.mjs";

const origin = "http://127.0.0.1:4173";
test("health version must match the shipped package version", async (t) => {
  const f = await fixture(t);
  const response = await fetch(f.base + "/api/health");
  const pkg = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).version, pkg.version);
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "three-body-test-"));
  const app = createApplication({
    dataDir: dir,
    requireEmailVerification: false,
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const base = await listenFixture(app.server);
  const pass = randomBytes(6).toString("hex");
  const client = () => {
    let cookie = "";
    return async (path, method = "GET", body, raw = false) => {
      const r = await fetch(base + "/api" + path, {
        method,
        signal: AbortSignal.timeout(5000),
        headers: {
          Origin: origin,
          "X-TB-Request": "1",
          ...(cookie ? { Cookie: cookie } : {}),
          ...(raw
            ? { "X-File-Name": encodeURIComponent("接口说明.md") }
            : { "Content-Type": "application/json" }),
        },
        body:
          body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
      if (r.headers.get("set-cookie"))
        cookie = r.headers.get("set-cookie").split(";")[0];
      return {
        status: r.status,
        data: r.headers.get("content-type")?.includes("application/json")
          ? await r.json()
          : await r.text(),
        headers: r.headers,
      };
    };
  };
  const owner = client();
  assert.equal(
    (await owner("/setup", "POST", { name: "测试所有者", password: pass }))
      .status,
    201,
  );
  const state = (await owner("/state")).data;
  const channel = state.channels[0].id;
  return { dir, app, base, pass, client, owner, state, channel };
}
async function member(f, name = "测试成员") {
  const invite = await f.owner("/invites", "POST", { channels: [f.channel] });
  const c = f.client();
  assert.equal(
    (
      await c("/invites/redeem", "POST", {
        token: invite.data.token,
        name,
        password: f.pass,
      })
    ).status,
    201,
  );
  return { call: c, state: (await c("/state")).data, token: invite.data.token };
}
const payload = (body, mentions = [], attachments = []) => ({
  body,
  mentions,
  attachments,
  requestId: randomBytes(10).toString("hex"),
});

test("read receipts require an explicit visible-message acknowledgement, snapshot recipients and reject cross-group forgery", async (t) => {
  const f = await fixture(t),
    a = await member(f);
  const sent = (
    await f.owner(
      `/channels/${f.channel}/messages`,
      "POST",
      payload("请确认这条消息"),
    )
  ).data;
  assert.equal(sent.reads.length, 4);
  assert.ok(sent.reads.every((r) => r.readAt === null));
  await a.call(`/channels/${f.channel}/messages`);
  assert.ok(
    (await f.owner(`/channels/${f.channel}/messages`)).data[0].reads.every(
      (r) => r.readAt === null,
    ),
    "loading messages is not reading",
  );
  assert.equal(
    (
      await a.call(`/channels/${f.channel}/read`, "POST", {
        messageIds: [sent.id],
      })
    ).data.updated,
    1,
  );
  const read = (await f.owner(`/channels/${f.channel}/messages`)).data[0].reads;
  assert.ok(read.find((r) => r.memberId === a.state.me.id).readAt > 0);
  assert.ok(
    read
      .filter((r) => r.memberId.startsWith("agent-"))
      .every((r) => r.readAt === null),
  );
  assert.equal(
    (
      await a.call(`/channels/${f.channel}/read`, "POST", {
        messageIds: [sent.id],
      })
    ).data.updated,
    0,
  );
  const b = await member(f, "后来成员");
  assert.equal(
    (
      await b.call(`/channels/${f.channel}/read`, "POST", {
        messageIds: [sent.id],
      })
    ).data.updated,
    0,
  );
  assert.equal(
    (await f.owner(`/channels/${f.channel}/messages`)).data[0].reads.length,
    4,
  );
  const direct = (
    await f.owner("/channels", "POST", {
      kind: "direct",
      name: "私聊",
      members: ["agent-codex"],
    })
  ).data;
  const privateMessage = (
    await f.owner(
      `/channels/${direct.id}/messages`,
      "POST",
      payload("私密消息"),
    )
  ).data;
  assert.equal(
    (
      await a.call(`/channels/${direct.id}/read`, "POST", {
        messageIds: [privateMessage.id],
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await a.call(`/channels/${f.channel}/read`, "POST", {
        messageIds: [sent.id, privateMessage.id],
      })
    ).status,
    400,
  );
});

test("@all queues one chat turn per agent; the owning desktop claims it, reads only delivered context and publishes one reply", async (t) => {
  const f = await fixture(t),
    a = await member(f);
  const body = payload("@所有人 请打个招呼", [
    { kind: "all", start: 0, end: 4 },
  ]);
  const sent = (await f.owner(`/channels/${f.channel}/messages`, "POST", body))
    .data;
  assert.equal(
    sent.deliveries.find((d) => d.memberId === "agent-codex").status,
    "waiting_device",
  );
  assert.equal(
    sent.deliveries.find((d) => d.memberId === "agent-antigravity").status,
    "waiting_device",
  );
  await f.owner(`/channels/${f.channel}/messages`, "POST", body);
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM discussion_jobs").get().n,
    3,
  );
  assert.equal(
    (
      await f.owner("/discussions/claim", "POST", {
        installationId: crypto.randomUUID(),
      })
    ).status,
    403,
  );
  const installationId = crypto.randomUUID();
  await f.owner("/client-devices", "POST", {
    id: installationId,
    name: "Test PC",
    kind: "desktop",
    platform: "Windows",
  });
  const synced = await f.owner("/agent-profiles/desktop-sync", "POST", {
    installationId,
    snapshots: [
      {
        provider: "codex",
        status: "authenticated_subscription",
        plan: "Pro",
        models: [
          { id: "fixture-mini", name: "Fixture model", isDefault: true },
        ],
        quota: [],
        capturedAt: new Date().toISOString(),
        allowExtraCost: false,
      },
    ],
  });
  assert.equal(synced.status, 200);
  const claim = await f.owner("/discussions/claim", "POST", { installationId });
  assert.equal(claim.status, 200);
  assert.ok(claim.data.job);
  const job = claim.data.job;
  assert.equal(job.sourceMessageId, sent.id);
  assert.equal(
    (await f.owner("/discussions/claim", "POST", { installationId })).data.job,
    null,
  );
  assert.ok(
    (await f.owner(`/channels/${f.channel}/messages`)).data[0].reads.every(
      (r) => r.readAt === null,
    ),
    "claim is not model consumption",
  );
  const completion = {
    installationId,
    leaseId: job.leaseId,
    ok: true,
    read: true,
    body: "你好，我是 Codex",
  };
  assert.equal(
    (await a.call(`/discussions/${job.id}/complete`, "POST", completion))
      .status,
    404,
  );
  assert.equal(
    (
      await f.owner(`/discussions/${job.id}/complete`, "POST", {
        ...completion,
        leaseId: "forged",
      })
    ).status,
    409,
  );
  assert.equal(
    (await f.owner(`/discussions/${job.id}/complete`, "POST", completion))
      .status,
    200,
  );
  assert.equal(
    (await f.owner(`/discussions/${job.id}/complete`, "POST", completion)).data
      .deduplicated,
    true,
  );
  const messages = (await f.owner(`/channels/${f.channel}/messages`)).data;
  assert.equal(messages.filter((m) => m.sender_id === "agent-codex").length, 1);
  assert.ok(
    messages[0].reads.find((r) => r.memberId === "agent-codex").readAt > 0,
  );
  assert.equal(
    messages[0].reads.find((r) => r.memberId === "agent-antigravity").readAt,
    null,
  );
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM tasks").get().n,
    0,
    "chat grants no computer tasks",
  );
  await f.owner("/agent-profiles/desktop-sync", "POST", {
    installationId,
    chatProtocol: 1,
    snapshots: [
      {
        provider: "antigravity",
        status: "connected",
        plan: null,
        models: [
          { id: "gemini-4-neon-high", name: "Neon high", isDefault: true },
          { id: "gemini-4-neon-low", name: "Neon low" },
        ],
        quota: [],
        capturedAt: new Date().toISOString(),
        allowExtraCost: false,
      },
    ],
  });
  const peer = (await f.owner("/discussions/claim", "POST", { installationId }))
    .data.job;
  assert.equal(peer.agentId, "agent-antigravity");
  assert.equal(peer.model, "gemini-4-neon-low");
  assert.ok(
    peer.context.some((m) => m.sender_id === "agent-codex"),
    "a later peer sees earlier public replies",
  );
  assert.equal(
    (
      await f.owner(`/discussions/${peer.id}/complete`, "POST", {
        installationId,
        leaseId: peer.leaseId,
        ok: false,
        read: false,
        body: "",
        reason: "region_unavailable",
      })
    ).status,
    200,
  );
  const final = (await f.owner(`/channels/${f.channel}/messages`)).data;
  assert.equal(
    final[0].reads.find((r) => r.memberId === "agent-antigravity").readAt,
    null,
  );
  assert.equal(
    final[0].deliveries.find((r) => r.memberId === "agent-antigravity").status,
    "region_unavailable",
  );
});

test("Qoder mention requires a capable upgraded desktop and records one reply without computer authority", async (t) => {
  const f = await fixture(t);
  const installationId = crypto.randomUUID();
  await f.owner("/client-devices", "POST", {
    id: installationId,
    name: "Qoder PC",
    kind: "desktop",
    platform: "Windows",
  });
  const sync = {
    installationId,
    chatProtocol: 1,
    snapshots: [
      {
        provider: "qoder",
        status: "connected",
        plan: null,
        models: [
          { id: "ultimate", name: "Ultimate", isDefault: true },
          { id: "efficient", name: "Efficient" },
        ],
        quota: [],
        capturedAt: new Date().toISOString(),
        allowExtraCost: false,
      },
    ],
  };
  await f.owner("/agent-profiles/desktop-sync", "POST", sync);
  const sent = (
    await f.owner(
      `/channels/${f.channel}/messages`,
      "POST",
      payload("@Qoder hello", [
        { kind: "member", memberId: "agent-qoder", start: 0, end: 6 },
      ]),
    )
  ).data;
  assert.equal(
    sent.deliveries.find((d) => d.memberId === "agent-qoder").status,
    "desktop_update_required",
  );
  assert.equal(
    (await f.owner("/discussions/claim", "POST", { installationId })).data.job,
    null,
  );
  assert.equal(
    (await f.owner(`/channels/${f.channel}/messages`)).data[0].deliveries.find(
      (d) => d.memberId === "agent-qoder",
    ).status,
    "desktop_update_required",
  );
  await f.owner("/agent-profiles/desktop-sync", "POST", {
    ...sync,
    chatProviders: ["codex", "antigravity", "qoder"],
  });
  const job = (await f.owner("/discussions/claim", "POST", { installationId }))
    .data.job;
  assert.equal(job.provider, "qoder");
  assert.equal(job.model, "efficient");
  assert.equal(
    (await f.owner(`/channels/${f.channel}/messages`)).data[0].reads.find(
      (r) => r.memberId === "agent-qoder",
    ).readAt,
    null,
  );
  const answer = {
    installationId,
    leaseId: job.leaseId,
    ok: true,
    read: true,
    body: "Qoder reply",
  };
  assert.equal(
    (await f.owner(`/discussions/${job.id}/complete`, "POST", answer)).status,
    200,
  );
  assert.equal(
    (await f.owner(`/discussions/${job.id}/complete`, "POST", answer)).data
      .deduplicated,
    true,
  );
  const messages = (await f.owner(`/channels/${f.channel}/messages`)).data;
  assert.equal(messages.filter((m) => m.sender_id === "agent-qoder").length, 1);
  assert.ok(
    messages[0].reads.find((r) => r.memberId === "agent-qoder").readAt > 0,
  );
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM tasks").get().n, 0);
});

test("initialization is one-time; password hashed; same-origin writes required; logout revokes session", async (t) => {
  const f = await fixture(t);
  assert.equal(
    (await f.owner("/setup", "POST", { name: "覆盖所有者", password: f.pass }))
      .status,
    409,
  );
  assert.equal((await f.client()("/state")).status, 401);
  const row = f.app.db.prepare("SELECT password FROM users LIMIT 1").get();
  assert.notEqual(row.password, f.pass);
  assert.ok(!JSON.stringify(row).includes(f.pass));
  const r = await fetch(f.base + "/api/login", {
    method: "POST",
    headers: {
      Origin: "https://external.invalid",
      "X-TB-Request": "1",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "测试所有者", password: f.pass }),
  });
  assert.equal(r.status, 403);
  assert.equal((await f.owner("/logout", "POST")).status, 200);
  assert.equal((await f.owner("/state")).status, 401);
});
test("all mentions snapshot current recipients, stay idempotent, no fake agent consumption", async (t) => {
  const f = await fixture(t);
  const a = await member(f);
  const message = payload("@所有人 请同步进度", [
    { kind: "all", start: 0, end: 4 },
  ]);
  const first = await f.owner(
    `/channels/${f.channel}/messages`,
    "POST",
    message,
  );
  assert.equal(first.status, 201);
  assert.equal(first.data.deliveries.length, 4);
  assert.equal(
    first.data.deliveries.filter((d) => d.status === "waiting_device").length,
    3,
  );
  const repeat = await f.owner(
    `/channels/${f.channel}/messages`,
    "POST",
    message,
  );
  assert.equal(repeat.data.id, first.data.id);
  assert.equal((await a.call("/state")).data.notifications.length, 1);
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM messages").get().n, 1);
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/messages`, "POST", {
        ...message,
        body: "不同消息",
      })
    ).status,
    409,
  );
  const b = await member(f, "后加入成员");
  assert.equal((await b.call("/state")).data.notifications.length, 0);
  assert.equal(
    (await f.owner(`/channels/${f.channel}/messages`, "GET")).data[0].deliveries
      .length,
    4,
  );
});
test("member mention notifies exact target; plain @ text does not forge mention semantics", async (t) => {
  const f = await fixture(t);
  const a = await member(f);
  const body = "@测试成员 请确认";
  const sent = await f.owner(
    `/channels/${f.channel}/messages`,
    "POST",
    payload(body, [
      { kind: "member", memberId: a.state.me.id, start: 0, end: 5 },
    ]),
  );
  assert.equal(sent.status, 201);
  assert.deepEqual(
    sent.data.deliveries.map((d) => d.memberId),
    [a.state.me.id],
  );
  await f.owner(
    `/channels/${f.channel}/messages`,
    "POST",
    payload("@所有人 这只是普通文字"),
  );
  assert.equal((await a.call("/state")).data.notifications.length, 1);
  const n = (await a.call("/state")).data.notifications[0];
  assert.equal(
    (await f.owner(`/notifications/${n.id}/read`, "POST")).status,
    404,
  );
  assert.equal(
    (await a.call(`/notifications/${n.id}/read`, "POST")).status,
    200,
  );
  assert.equal((await a.call("/state")).data.notifications[0].is_read, 1);
  assert.equal(
    (
      await f.owner(
        `/channels/${f.channel}/messages`,
        "POST",
        payload("@不存在", [
          { kind: "member", memberId: "unknown", start: 0, end: 4 },
        ]),
      )
    ).status,
    400,
  );
});
test("private conversations reject all; revoked members cannot access messages, files or notifications", async (t) => {
  const f = await fixture(t);
  const a = await member(f);
  const b = await member(f, "第三人");
  const direct = await f.owner("/channels", "POST", {
    kind: "direct",
    name: "私信测试",
    members: [a.state.me.id],
  });
  assert.equal(direct.status, 201);
  assert.equal(
    (await b.call(`/channels/${direct.data.id}/messages`)).status,
    404,
  );
  assert.equal(
    (
      await f.owner(
        `/channels/${direct.data.id}/messages`,
        "POST",
        payload("@所有人", [{ kind: "all", start: 0, end: 4 }]),
      )
    ).status,
    400,
  );
  const uploaded = await f.owner(
    `/channels/${f.channel}/files`,
    "POST",
    "persisted bytes",
    true,
  );
  assert.equal(uploaded.status, 201);
  const file = uploaded.data;
  assert.equal((await a.call(`/files/${file.id}`)).data, "persisted bytes");
  assert.match(
    (await a.call(`/files/${file.id}`)).headers.get("content-disposition"),
    /^attachment;/,
  );
  f.app.db
    .prepare("DELETE FROM channel_members WHERE channel_id=? AND member_id=?")
    .run(f.channel, a.state.me.id);
  assert.equal((await a.call(`/channels/${f.channel}/messages`)).status, 404);
  assert.equal((await a.call(`/files/${file.id}`)).status, 404);
  assert.ok(
    !(await a.call("/state")).data.channels.some((c) => c.id === f.channel),
  );
  assert.equal(
    (
      await f.owner(
        `/channels/${f.channel}/messages`,
        "POST",
        payload("@测试成员", [
          { kind: "member", memberId: a.state.me.id, start: 0, end: 5 },
        ]),
      )
    ).status,
    400,
  );
});
test("appearance uses optimistic versioning and account isolation; invite tokens one use", async (t) => {
  const f = await fixture(t);
  const a = await member(f);
  const value = { ...f.state.appearance, theme: "wisteria", accent: "violet", mode: "dark" };
  assert.equal((await f.owner("/preferences", "PUT", value)).data.version, 1);
  assert.equal((await f.owner("/preferences", "PUT", value)).status, 409);
  assert.equal((await f.owner("/state")).data.appearance.accent, "violet");
  assert.equal((await f.owner("/state")).data.appearance.theme, "wisteria");
  assert.equal((await f.owner("/preferences","PUT",{...value,theme:"invalid",version:1})).status,400);
  const legacy = {...f.state.appearance,version:1,accent:"jade"};
  assert.equal((await f.owner("/preferences","PUT",legacy)).data.theme,"wisteria");
  assert.equal((await a.call("/state")).data.appearance.accent, "ocean");
  assert.equal(
    (await a.call("/invites", "POST", { channels: [f.channel] })).status,
    403,
  );
  assert.equal(
    (
      await f.client()("/invites/redeem", "POST", {
        token: a.token,
        name: "重复邀请",
        password: f.pass,
      })
    ).status,
    410,
  );
  assert.equal(
    (
      await f.owner("/preferences", "PUT", {
        ...value,
        version: 1,
        accent: "url(external)",
      })
    ).status,
    400,
  );
});
test("messages and binary attachments survive coordinator restart", async (t) => {
  const f = await fixture(t);
  const uploaded = (
    await f.owner(`/channels/${f.channel}/files`, "POST", "文件内容", true)
  ).data;
  const sent = await f.owner(
    `/channels/${f.channel}/messages`,
    "POST",
    payload("持久保存", [], [uploaded.id]),
  );
  assert.equal(sent.status, 201);
  assert.equal(
    (await readFile(join(f.dir, "files", uploaded.id))).toString(),
    "文件内容",
  );
  assert.equal(
    f.app.db.prepare("PRAGMA journal_mode").get().journal_mode,
    "wal",
  );
  // Open a second independent connection, equivalent to a new process's view of committed state.
  const second = createApplication({ dataDir: f.dir });
  try {
    const row = second.db
      .prepare("SELECT * FROM messages WHERE id=?")
      .get(sent.data.id);
    assert.equal(row.body, "持久保存");
    assert.equal(JSON.parse(row.attachments)[0], uploaded.id);
  } finally {
    second.db.close();
  }
});
