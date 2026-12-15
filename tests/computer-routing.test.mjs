import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync, createHash } from "node:crypto";
import { backup } from "node:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { platformFixture } from "./fixtures/platform.mjs";
import { typedMentions } from "../server/messages.mjs";
import { openStore, STORE_SCHEMA_VERSION } from "../server/store.mjs";
import {
  createBackupArchive,
  restoreBackupArchive,
} from "../server/backup-archive.mjs";

test("typed mentions use local names, preserve UTF-16 offsets and reject ambiguity", () => {
  const names = [
    { id: "a", name: "Codex" },
    { id: "b", name: "Antigravity", provider: "antigravity" },
    { id: "c", name: "Codex Team" },
  ];
  const need = (ok, message) => {
    if (!ok) throw Error(message);
  };
  const body = "🙂 请@codex检查，＠反重力 审阅 @Codex Team。";
  const parsed = typedMentions(body, names, need);
  assert.deepEqual(
    parsed.map((m) => m.memberId),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    parsed.map((m) => body.slice(m.start, m.end)),
    ["@codex", "＠反重力", "@Codex Team"],
  );
  assert.deepEqual(typedMentions("mail@codex.test @所有人", names, need), []);
  assert.throws(() => typedMentions("@CodexFoo", names, need), /未找到/);
  assert.throws(
    () =>
      typedMentions("@Codex", [...names, { id: "other", name: "Codex" }], need),
    /同名/,
  );
});

const message = (body, options = {}) => ({
  body,
  requestId: randomUUID(),
  ...options,
});
const route = (channel) => "/channels/" + channel + "/messages";
const pick = ({ agentId, workspaceId, grantVersion }) => ({
  agentId,
  workspaceId,
  grantVersion,
});
const ok = async (pending) => {
  const r = await pending;
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.data));
  return r.data;
};

async function setup(t) {
  const f = await platformFixture(t);
  const request = (path, body) =>
    ok(f.owner(path, body ? "POST" : "GET", body));
  async function desktop() {
    const id = randomUUID();
    await request("/client-devices", {
      id,
      name: "Same PC",
      kind: "desktop",
      platform: "Windows",
    });
    await request("/agent-profiles/desktop-sync", {
      installationId: id,
      chatProtocol: 1,
      computerProtocol: 1,
      mcpProtocol: 1,
      chatProviders: ["codex", "antigravity", "qoder"],
      snapshots: ["codex", "antigravity", "qoder"].map((provider) => ({
        provider,
        status:
          provider === "codex" ? "authenticated_subscription" : "connected",
        models: [{ id: "fixture-mini", name: "Fixture", isDefault: true }],
        quota: [],
        capturedAt: new Date().toISOString(),
        allowExtraCost: false,
      })),
    });
    return id;
  }
  const pc = await desktop();
  const direct = (agentId = "agent-codex", call = f.owner) =>
    ok(
      call("/channels", "POST", {
        name: "Direct",
        kind: "direct",
        members: [agentId],
      }),
    );
  const targets = async (channel, call = f.owner) =>
    (await ok(call("/computer/targets?channelId=" + channel))).targets;
  const register = (channelId = f.channel, installationId = pc) =>
    request("/computer/workspaces", {
      installationId,
      localId: randomUUID(),
      channelId,
      path: "D:\\Fixture\\" + randomUUID(),
      name: "Same folder",
    });
  async function grant(w, agentId = "agent-codex", rights = { mcp: true }) {
    const saved = await ok(
      f.owner("/computer/workspaces/" + w.id + "/grants/" + agentId, "PUT", {
        version: 0,
        rights,
      }),
    );
    await request("/computer/grants/" + saved.id + "/decision", {
      version: 1,
      decision: "approve",
    });
    return saved.id;
  }
  const claim = async (installationId = pc) =>
    (await request("/discussions/claim", { installationId })).job;
  const complete = (job, installationId = pc) =>
    request("/discussions/" + job.id + "/complete", {
      installationId,
      leaseId: job.leaseId,
      read: true,
      ok: true,
      body: "Fixture reply",
    });
  return {
    ...f,
    request,
    pc,
    desktop,
    direct,
    targets,
    register,
    grant,
    claim,
    complete,
  };
}

test("identically named PCs keep matching labels and independent, non-transferable provider leases", async (t) => {
  const f = await setup(t),
    second = await f.desktop();
  const a = await f.register(),
    b = await f.register(f.channel, second),
    dm = await f.direct();
  await f.grant(a);
  await f.grant(b);
  const targets = await f.targets(dm.id);
  const one = targets.find((x) => x.workspaceId === a.id),
    two = targets.find((x) => x.workspaceId === b.id);
  const labels = await f.request("/client-devices");
  assert.notEqual(one.deviceName, two.deviceName);
  assert.equal(one.deviceName, labels.find((e) => e.id === f.pc).name);
  assert.equal(two.deviceName, labels.find((e) => e.id === second).name);
  for (const item of [one, two, one]) {
    await f.request(
      route(dm.id),
      message("Check this folder", { computerTarget: pick(item) }),
    );
  }
  const firstJob = await f.claim();
  assert.equal(firstJob.computerAccess.workspaceId, a.id);
  assert.equal(await f.claim(), null);
  const next = await f.claim(second);
  assert.equal(next.computerAccess.workspaceId, b.id);
  assert.equal(await f.claim(second), null);
  assert.equal(
    (
      await f.owner("/discussions/" + firstJob.id + "/complete", "POST", {
        installationId: second,
        leaseId: firstJob.leaseId,
        read: true,
        ok: true,
        body: "wrong PC",
      })
    ).status,
    409,
  );
  await f.complete(next, second);
  await f.complete(firstJob);
  const again = await f.claim();
  assert.equal(again.computerAccess.workspaceId, a.id);
  assert.ok(!again.context.some((m) => m.id === next.sourceMessageId));
  assert.equal(again.session.id, firstJob.session.id);
  await f.complete(again);
  await f.request("/client-devices", {
    id: second,
    name: "Studio",
    platform: "Windows",
    kind: "desktop",
  });
  const updated = await f.targets(dm.id);
  assert.equal(
    updated.find((x) => x.workspaceId === b.id).deviceName,
    "Studio",
  );
  assert.equal(
    updated.find((x) => x.workspaceId === a.id).deviceName,
    "Same PC",
  );
});

test("a full page of queued tasks pinned to a different PC never hides my own job", async (t) => {
  const f = await setup(t),
    second = await f.desktop();
  const a = await f.register(),
    b = await f.register(f.channel, second),
    dm = await f.direct();
  await f.grant(a);
  await f.grant(b);
  const targets = await f.targets(dm.id);
  for (let i = 0; i <= 50; i++) {
    const selected = targets.find(
      (e) => e.workspaceId === (i === 50 ? b.id : a.id),
    );
    await f.request(
      route(dm.id),
      message("Queued request " + i, { computerTarget: pick(selected) }),
    );
  }
  const own = await f.claim(second);
  assert.equal(own?.computerAccess.workspaceId, b.id);
  assert.equal(
    own.context.find((m) => m.id === own.sourceMessageId).body,
    "Queued request 50",
  );
  await f.complete(own, second);
  assert.equal(await f.claim(second), null);
  assert.equal((await f.claim()).computerAccess.workspaceId, a.id);
});

test("a dropped completion response can be retried without duplicate replies or work", async (t) => {
  const f = await setup(t),
    w = await f.register(),
    dm = await f.direct();
  await f.grant(w);
  await f.request(route(dm.id), message("Review once"));
  const job = await f.claim();
  const { deliverDesktopReceipt } = await import("../src/desktop-receipt.ts");
  let attempts = 0;
  await deliverDesktopReceipt(
    async () => {
      const result = await f.complete(job);
      if (++attempts === 1) throw { status: 0 };
      assert.equal(result.deduplicated, true);
    },
    () => true,
    async () => {},
  );
  assert.equal(attempts, 2);
  assert.equal(
    (await f.request(route(dm.id))).filter((m) => m.body === "Fixture reply")
      .length,
    1,
  );
  assert.equal(await f.claim(), null);
});
test("desktop results stop retrying when the account, lease or permission is gone", async () => {
  const { deliverDesktopReceipt } = await import("../src/desktop-receipt.ts");
  let active = true,
    attempts = 0;
  assert.equal(
    await deliverDesktopReceipt(
      async () => {
        attempts++;
        throw { status: 503 };
      },
      () => active,
      async () => {
        active = false;
      },
    ),
    false,
  );
  assert.equal(attempts, 1);
  for (const status of [401, 403, 409, 422]) {
    await assert.rejects(
      deliverDesktopReceipt(
        async () => {
          throw { status };
        },
        () => true,
        async () => assert.fail("must not replay"),
      ),
      { status },
    );
  }
});

test("work sessions pin the queued target, isolate switched history and require the right lease", async (t) => {
  const f = await setup(t),
    w = await f.register(),
    dm = await f.direct();
  await f.grant(w);
  const scope = { channelId: dm.id, agentId: "agent-codex", workspaceId: w.id };
  const read = async (p = scope) =>
    f.request("/work-sessions?" + new URLSearchParams(p));
  const act = (action, v, fields = {}) =>
    f.request("/work-sessions", {
      ...scope,
      action,
      revision: v.revision,
      id: v.currentId,
      ...fields,
    });
  const v1 = await read();
  assert.equal(v1.sessions.length, 1);
  const a = await act("save", v1, {
    personalNotes: "English UI",
    notes: "keep the first idea",
    sharedNotes: "group theme",
  });
  assert.equal(
    (
      await f.owner("/work-sessions", "POST", {
        ...scope,
        action: "compact",
        id: v1.currentId,
        revision: v1.revision,
      })
    ).status,
    409,
  );
  await f.request(route(dm.id), message("first task"));
  const b = await act("create", a, { title: "Second" });
  const first = await f.claim();
  assert.equal(first.session.id, a.currentId);
  assert.equal(first.session.canResume, true);
  assert.match(first.session.memory, /keep the first idea/);
  const api = "/computer/runs/" + first.id + "/session";
  const verify = await f.request(api, {
    leaseId: first.leaseId,
    installationId: f.pc,
  });
  assert.equal(verify.sourceBody, "first task");
  assert.deepEqual(verify.session, first.session);
  assert.equal(
    (
      await f.owner(api, "POST", {
        leaseId: randomUUID(),
        installationId: f.pc,
      })
    ).status,
    409,
  );
  await f.complete(first);
  await f.request(route(dm.id), message("second task"));
  const second = await f.claim();
  assert.equal(second.session.id, b.currentId);
  assert.equal(second.context.length, 1);
  assert.doesNotMatch(second.session.memory, /first/);
  assert.match(second.session.memory, /English UI/);
  assert.match(second.session.memory, /group theme/);
  await f.complete(second);
  const after = await act("select", b, { id: v1.currentId });
  const c = await act("compact", after);
  const record = c.sessions.find((v) => v.id === a.currentId);
  assert.equal(record.turns, 1);
  assert.match(record.summary, /first task/);
  assert.doesNotMatch(record.summary, /second task/);
  const g = await read({ ...scope, channelId: f.channel });
  assert.equal(g.personalNotes, "");
  assert.equal(g.sharedNotes, "group theme");
  assert.match(g.sessions[0].nativeKey, /^[a-f0-9]{64}$/);
  assert.notEqual(g.sessions[0].nativeKey, record.nativeKey);
  assert.equal(g.provider, "codex");
  assert.equal(
    (
      await f.owner("/work-sessions", "POST", {
        ...scope,
        channelId: f.channel,
        id: g.currentId,
        action: "save",
        personalNotes: "no",
        revision: g.revision,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.owner("/work-sessions", "POST", {
        ...scope,
        id: c.currentId,
        action: "save",
        notes: "password: sample",
        revision: c.revision,
      })
    ).status,
    400,
  );
  await act("delete", c, { id: b.currentId });
  assert.equal((await read()).sessions.length, 1);
});
test("rapid messages stay in send order, never mark a future request read and keep the preceding delayed reply", async (t) => {
  const f = await setup(t),
    dm = await f.direct();
  await f.grant(await f.register());
  const post = (body) => f.request(route(dm.id), message(body));
  const a = await post("first-only"),
    b = await post("second-only"),
    c = await post("future-only");
  // Resolve a millisecond tie with the authoritative message sequence.
  f.app.db
    .prepare("UPDATE discussion_jobs SET created=? WHERE channel_id=?")
    .run(Date.now(), dm.id);
  const first = await f.claim();
  assert.equal(first.sourceMessageId, a.id);
  assert.deepEqual(
    first.context.map((m) => m.id),
    [a.id],
  );
  await f.complete(first);
  const messages = await f.request(route(dm.id));
  for (const pending of [b.id, c.id]) {
    const row = messages.find((m) => m.id === pending);
    assert.equal(
      row.reads.find((r) => r.memberId === first.agentId).readAt,
      null,
    );
  }
  const second = await f.claim();
  assert.equal(second.sourceMessageId, b.id);
  assert.ok(second.context.some((m) => m.body === "Fixture reply"));
  assert.ok(!second.context.some((m) => m.id === c.id));
  assert.match(second.session.memory, /first-only/);
  assert.doesNotMatch(second.session.memory, /future-only/);
  await f.complete(second);
  assert.equal((await f.claim()).sourceMessageId, c.id);
});
test("same group and agent keep two explicitly selected PCs apart, and switching back restores just that project", async (t) => {
  const f = await setup(t),
    otherPC = await f.desktop();
  const first = await f.register(),
    second = await f.register(f.channel, otherPC);
  await f.grant(first);
  await f.grant(second);
  const run = async (w, pc, body) => {
    const target = (await f.targets(f.channel)).find(
      (x) => x.workspaceId === w.id,
    );
    await f.request(
      route(f.channel),
      message("@Codex " + body, {
        computerTarget: pick(target),
      }),
    );
    const job = await f.claim(pc);
    assert.equal(job.computerAccess.workspaceId, w.id);
    await f.request("/discussions/" + job.id + "/complete", {
      installationId: pc,
      leaseId: job.leaseId,
      ok: true,
      read: true,
      body: "receipt-" + body,
    });
    return job;
  };
  const a = await run(first, f.pc, "project-A");
  const b = await run(second, otherPC, "project-B");
  assert.notEqual(a.session.nativeKey, b.session.nativeKey);
  assert.doesNotMatch(
    JSON.stringify([b.context, b.session.memory]),
    /project-A/,
  );
  const back = await run(first, f.pc, "continue");
  assert.equal(a.session.id, back.session.id);
  assert.match(back.session.memory, /receipt-project-A/);
  assert.doesNotMatch(
    JSON.stringify([back.context, back.session.memory]),
    /project-B/,
  );
});
test("the seventh turn, full-length notes and the end of long decisions survive digest rotation", async (t) => {
  const f = await setup(t),
    dm = await f.direct(),
    w = await f.register();
  await f.grant(w);
  const scope = { channelId: dm.id, agentId: "agent-codex", workspaceId: w.id };
  const v = await f.request("/work-sessions?" + new URLSearchParams(scope));
  await f.request("/work-sessions", {
    ...scope,
    id: v.currentId,
    action: "save",
    revision: v.revision,
    notes: "SESSION_END".padStart(1800, "文"),
    personalNotes: "PERSONAL_END".padStart(1800, "文"),
    sharedNotes: "SHARED_END".padStart(1800, "文"),
  });
  for (let i = 0; i < 16; i++) {
    await f.request(
      route(dm.id),
      message("request-" + i + "文".repeat(700) + "decision-" + i),
    );
    const j = await f.claim();
    assert.ok(j.session.memory.length <= 9600);
    for (const text of ["SESSION_END", "PERSONAL_END", "SHARED_END"])
      assert.ok(j.session.memory.includes(text));
    if (i > 0) assert.ok(j.session.memory.includes("decision-0"));
    if (i === 15) {
      assert.equal(j.session.compactCount, 1);
      assert.ok(j.session.memory.includes("decision-14"));
    }
    await f.complete(j);
  }
});
test("automatic digest spans the history window, retains raw messages and respects project boundaries", async (t) => {
  const f = await setup(t),
    dm = await f.direct();
  const scope = { channelId: dm.id, agentId: "agent-codex", workspaceId: "" };
  for (let i = 0; i < 8; i++) {
    await f.request(
      route(dm.id),
      message("turn " + i, { discussionOnly: true }),
    );
    const j = await f.claim();
    assert.equal(j.session.canResume, false);
    await f.complete(j);
  }
  const view = await f.request("/work-sessions?" + new URLSearchParams(scope));
  assert.equal(view.sessions[0].compactCount, 1);
  assert.match(view.sessions[0].summary, /turn 0/);
  assert.match(view.sessions[0].summary, /turn 7/);
  const w = await f.register();
  await f.grant(w);
  await f.request(route(dm.id), message("independent"));
  const j = await f.claim();
  assert.notEqual(j.session.id, view.currentId);
  assert.equal(j.context.length, 1);
});
test("a paired desktop preview is private, single-viewer and expires when either endpoint stops", async (t) => {
  const f = await setup(t),
    w = await f.register(),
    dm = await f.direct();
  await f.grant(w);
  const scope = { channelId: dm.id, agentId: "agent-codex", workspaceId: w.id };
  const a = await f.request("/computer/desk-view/start", {
    ...scope,
    installationId: f.pc,
  });
  assert.match(a.code, /^\d{8}$/);
  const { host, code } = a;
  const publish = (image) =>
    f.request("/computer/desk-view/publish", { host, image });
  assert.equal((await publish()).watching, false);
  const tok = randomUUID();
  f.app.db
    .prepare("INSERT INTO sessions VALUES(?,?,?)")
    .run(
      createHash("sha256").update(tok).digest("hex"),
      f.user.id,
      Date.now() + 60000,
    );
  const phone = (path, body) =>
    f.owner("/desk-view/" + path, "POST", body, undefined, {
      Cookie: "tb_session=" + tok,
    });
  assert.equal((await phone("join", { ...scope, code: "bad" })).status, 403);
  const { viewer } = await ok(phone("join", { ...scope, code }));
  assert.equal((await phone("join", { ...scope, code })).status, 403);
  assert.equal((await publish()).watching, true);
  assert.deepEqual(await ok(phone("frame", { viewer })), { seq: 0, image: "" });
  const image = Buffer.from([255, 216, 255, 224, 0, 255, 217]).toString(
    "base64",
  );
  await publish(image);
  assert.equal(
    (await f.owner("/desk-view/frame", "POST", { viewer })).status,
    410,
  );
  assert.deepEqual(await ok(phone("frame", { viewer })), { seq: 1, image });
  await ok(phone("stop", { viewer }));
  assert.equal((await phone("frame", { viewer })).status, 410);
  assert.equal(
    (await f.owner("/computer/desk-view/publish", "POST", { host })).status,
    410,
  );
});
test("owner DM uses the only approved project binding, keeps DM isolation and single-use app approval", async (t) => {
  const f = await setup(t);
  const w = await f.register();
  await f.grant(w);
  const dm = await f.direct();
  const [choice] = await f.targets(dm.id);
  assert.equal(choice.workspaceId, w.id);
  assert.equal(choice.channelId, f.channel);
  assert.equal(choice.rights.mcp, true);
  assert.ok(!("path" in choice) && !("localId" in choice));
  const sent = await f.request(route(dm.id), message("Access this test page"));
  assert.equal(sent.computerTarget.workspaceId, w.id);
  const job = await f.claim();
  assert.equal(job.channelId, dm.id);
  assert.equal(job.computerAccess.channelId, f.channel);
  assert.ok(job.context.every((m) => m.channel_id === dm.id));
  const keys = { installationId: f.pc, leaseId: job.leaseId };
  const ops = "/computer/runs/" + job.id + "/operations";
  const digest = "a".repeat(64);
  const op = await f.request(ops, {
    ...keys,
    kind: "mcp",
    digest,
    summary: { tool: "fixture" },
  });
  assert.equal(op.state, "pending");
  const path = "/computer/operations/" + op.id;
  assert.equal(
    (await f.owner(path + "/consume", "POST", { ...keys, digest })).status,
    409,
  );
  await f.request(path + "/decision", { decision: "approve" });
  await f.request(path + "/consume", { ...keys, digest });
  assert.equal(
    (await f.owner(path + "/consume", "POST", { ...keys, digest })).status,
    409,
  );
  await f.request(path + "/complete", { ...keys, ok: true, result: "Fixture" });
  await f.complete(job);
  assert.equal((await f.request(route(dm.id))).at(-1).body, "Fixture reply");
  assert.ok(
    !(await f.request(route(f.channel))).some(
      (m) => m.body === "Fixture reply",
    ),
  );
});

test("registering in a DM does not require a group, and does not confer group or other-agent rights", async (t) => {
  const f = await setup(t);
  const dm = await f.direct();
  const w = await f.register(dm.id);
  await f.grant(w);
  assert.equal((await f.targets(dm.id)).length, 1);
  assert.deepEqual(await f.targets(f.channel), []);
  assert.deepEqual(await f.targets((await f.direct("agent-qoder")).id), []);
  const [choice] = await f.targets(dm.id);
  assert.equal(
    (
      await f.owner(
        route(f.channel),
        "POST",
        message("@Codex test", { computerTarget: pick(choice) }),
      )
    ).status,
    409,
  );
  await f.request(route(dm.id), message("Read test state"));
  const job = await f.claim();
  assert.equal(job.computerAccess.channelId, dm.id);
  assert.equal(job.computerAccess.workspaceId, w.id);
});

test("same names on two computers never select by display order or online status, targeted retries are idempotent", async (t) => {
  const f = await setup(t);
  const other = await f.desktop();
  const a = await f.register(),
    b = await f.register(f.channel, other);
  await f.grant(a);
  await f.grant(b, "agent-codex", { read: true });
  const dm = await f.direct();
  const options = await f.targets(dm.id);
  assert.equal(options.length, 2);
  const selected = pick(options.find((r) => r.workspaceId === a.id));
  const alternate = pick(options.find((r) => r.workspaceId === b.id));
  for (const [channel, body] of [
    [dm.id, "hello"],
    [f.channel, "@Codex test"],
  ]) {
    const denied = await f.owner(route(channel), "POST", message(body));
    assert.equal(denied.status, 409);
    assert.match(denied.data.error, /多个可用目标/);
  }
  assert.equal(await f.claim(), null);
  assert.equal(await f.claim(other), null);
  const explicit = message("test", { computerTarget: selected });
  const seen = f.app.db.prepare("UPDATE devices SET last_seen=? WHERE id=?");
  seen.run(0, a.device_id);
  const accepted = await f.request(route(f.channel), explicit);
  assert.equal(accepted.computerTarget.online, false);
  assert.equal(accepted.deliveries[0].status, "waiting_device");
  seen.run(Date.now(), a.device_id);
  assert.deepEqual(
    accepted.deliveries.map((d) => d.memberId),
    ["agent-codex"],
  );
  assert.equal(
    (await f.request(route(f.channel), explicit)).deduplicated,
    true,
  );
  assert.equal(
    (
      await f.owner(route(f.channel), "POST", {
        ...explicit,
        computerTarget: alternate,
      })
    ).status,
    409,
  );
  assert.equal(await f.claim(other), null);
  const job = await f.claim();
  assert.equal(job.computerAccess.workspaceId, a.id);
  assert.equal(job.computerAccess.rights.mcp, true);
  await f.complete(job);
  await f.request(route(dm.id), message("test", { computerTarget: alternate }));
  assert.equal(await f.claim(), null);
  const dmJob = await f.claim(other);
  assert.equal(dmJob.computerAccess.workspaceId, b.id);
  assert.equal(dmJob.computerAccess.rights.mcp, false);
  await f.complete(dmJob, other);
  await f.request(route(dm.id), message("chat only", { discussionOnly: true }));
  assert.equal((await f.claim()).computerAccess, null);
  assert.equal(
    (
      await f.owner(
        route(dm.id),
        "POST",
        message("impossible", {
          computerTarget: selected,
          discussionOnly: true,
        }),
      )
    ).status,
    400,
  );
});

test("raw @ restricts dispatch, multiple named agents may each act, anonymous group turns stay discussion-only", async (t) => {
  const f = await setup(t);
  const w = await f.register();
  await f.grant(w);
  await f.grant(w, "agent-antigravity");
  const choice = pick(
    (await f.targets(f.channel)).find((t) => t.agentId === "agent-codex"),
  );
  assert.equal(
    (
      await f.owner(
        route(f.channel),
        "POST",
        message("@反重力 test", { computerTarget: choice }),
      )
    ).status,
    409,
  );
  assert.equal(
    (await f.owner(route(f.channel), "POST", message("@unknown test"))).status,
    409,
  );
  const one = await f.request(route(f.channel), message("@Codex检查文件"));
  assert.deepEqual(
    one.deliveries.map((d) => d.memberId),
    ["agent-codex"],
  );
  const job = await f.claim();
  assert.equal(job.computerAccess.workspaceId, w.id);
  assert.equal(await f.claim(), null);
  await f.complete(job);
  const pair = await f.request(
    route(f.channel),
    message("@Codex 请操作，@反重力 请协同"),
  );
  assert.equal(pair.computerTargets.length, 2);
  for (let i = 0; i < 2; i++) {
    const named = await f.claim();
    assert.equal(named.computerAccess.workspaceId, w.id);
    await f.complete(named);
  }
  for (const msg of [
    message("plain group message"),
    message("@所有人 讨论", { mentions: [{ kind: "all", start: 0, end: 4 }] }),
  ]) {
    await f.request(route(f.channel), msg);
    for (let i = 0; i < 3; i++) {
      const discussion = await f.claim();
      assert.equal(discussion.computerAccess, null);
      await f.complete(discussion);
    }
  }
});

test("a queued turn never gains a new grant or switches to another folder after revocation", async (t) => {
  const f = await setup(t);
  const dm = await f.direct();
  await f.request(route(dm.id), message("Hello before approval"));
  const w = await f.register();
  const grant = await f.grant(w);
  const old = await f.claim();
  assert.equal(old.computerAccess, null);
  await f.complete(old);
  const computerTarget = pick((await f.targets(dm.id))[0]);
  const sent = await f.request(
    route(dm.id),
    message("Pinned", { computerTarget }),
  );
  await f.grant(await f.register());
  await f.request("/computer/grants/" + grant + "/decision", {
    decision: "revoke",
    version: 2,
  });
  assert.equal(await f.claim(), null);
  const stored = (await f.request(route(dm.id))).find((m) => m.id === sent.id);
  assert.equal(stored.deliveries[0].status, "permission_revoked");
  assert.equal(
    (await f.owner(route(dm.id), "POST", message("stale", { computerTarget })))
      .status,
    409,
  );
});

test("project commanders cannot use another owner's DM. Revoking and regranting does not resume the old job", async (t) => {
  const f = await setup(t);
  const peer = f.client();
  const invite = await f.request("/invites", { channels: [f.channel] });
  await ok(
    peer("/invites/redeem", "POST", {
      token: invite.token,
      name: "Peer",
      password: "fixture123",
    }),
  );
  const memberId = (await ok(peer("/state"))).me.id;
  const w = await f.register();
  await f.grant(w);
  const dm = await f.direct();
  const theirs = await f.direct("agent-codex", peer);
  assert.equal(
    (await peer("/computer/targets?channelId=" + dm.id)).status,
    404,
  );
  const [choice] = await f.targets(f.channel);
  assert.deepEqual(await f.targets(f.channel, peer), []);
  assert.equal(
    (
      await peer(
        route(f.channel),
        "POST",
        message("unauthorized", { computerTarget: pick(choice) }),
      )
    ).status,
    409,
  );
  const grant = (allowed, version) =>
    ok(
      f.owner("/workspaces/" + w.id + "/commanders", "PUT", {
        memberId,
        allowed,
        version,
      }),
    );
  await grant(true, 0);
  assert.deepEqual(await f.targets(theirs.id, peer), []);
  assert.equal((await f.targets(f.channel, peer)).length, 1);
  await f.request(route(dm.id), message("Private task"));
  const privateJob = await f.claim();
  const privateOp = await f.request(
    "/computer/runs/" + privateJob.id + "/operations",
    {
      installationId: f.pc,
      leaseId: privateJob.leaseId,
      kind: "mcp",
      summary: { tool: "PRIVATE_OPERATION_IN_DM" },
      digest: "a".repeat(64),
    },
  );
  const summaryPath = "/computer/workspaces?channelId=" + f.channel;
  assert.match(
    JSON.stringify(await f.request(summaryPath)),
    /PRIVATE_OPERATION_IN_DM/,
  );
  assert.doesNotMatch(
    JSON.stringify(await ok(peer(summaryPath))),
    /PRIVATE_OPERATION_IN_DM/,
  );
  await f.request("/computer/operations/" + privateOp.id + "/decision", {
    decision: "deny",
  });
  await f.complete(privateJob);
  const msg = await ok(peer(route(f.channel), "POST", message("@Codex test")));
  assert.equal(msg.computerTarget.workspaceId, w.id);
  assert.equal(
    (await f.request(route(f.channel))).find((m) => m.id === msg.id)
      .computerTarget,
    undefined,
  );
  const job = await f.claim();
  const keys = { installationId: f.pc, leaseId: job.leaseId };
  const live = "/computer/runs/" + job.id;
  const op = await f.request(live + "/operations", {
    ...keys,
    kind: "mcp",
    summary: { tool: "fixture" },
    digest: "b".repeat(64),
  });
  await grant(false, 1);
  await grant(true, 2);
  const notice = (await f.request("/notification-history")).items.find(
    (n) => n.operationId === op.id,
  );
  assert.equal(notice.resolved, true);
  assert.equal(
    (await f.request(route(f.channel)))
      .find((m) => m.id === msg.id)
      .deliveries.find((d) => d.memberId === job.agentId).status,
    "permission_revoked",
  );
  assert.equal((await f.owner(live, "POST", keys)).status, 409);
  assert.equal(
    (
      await f.owner("/computer/operations/" + op.id + "/decision", "POST", {
        decision: "approve",
      })
    ).status,
    409,
  );
  assert.equal((await f.request("/computer/pending")).operations.length, 0);
});

test("v16 migration and v17 backup restore quarantine pre-bound commands, operations and leases", async (t) => {
  const f = await setup(t);
  const w = await f.register();
  await f.grant(w);
  await f.request(route(f.channel), message("@Codex fixture"));
  const job = await f.claim();
  await f.request("/computer/runs/" + job.id + "/operations", {
    installationId: f.pc,
    leaseId: job.leaseId,
    kind: "mcp",
    summary: { tool: "fixture" },
    digest: "c".repeat(64),
  });
  const secureDirectory = (path) =>
    mkdir(path, { recursive: true, mode: 0o700 });
  const passphrase = "test-only passphrase";
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: {
      type: "pkcs8",
      format: "pem",
      cipher: "aes-256-cbc",
      passphrase,
    },
  });
  for (const version of [16, 17]) {
    const source = join(f.dir, "isolated-source-" + version);
    await secureDirectory(source);
    await backup(f.app.db, join(source, "three-body.sqlite"));
    const { db } = openStore(source);
    let archive;
    try {
      if (version === 16)
        db.exec(
          "DROP TABLE computer_command_versions; DELETE FROM schema_version WHERE version=17",
        );
      archive = await createBackupArchive({
        db,
        dataDir: source,
        outputDir: join(f.dir, "fixture-backups"),
        publicKey: keys.publicKey,
        secureDirectory,
      });
    } finally {
      db.close();
    }
    const destination = join(f.dir, "quarantined-" + version);
    await restoreBackupArchive({
      archive: archive.path,
      expectedSha256: archive.sha256,
      destination,
      privateKey: keys.privateKey,
      passphrase,
      sourceStopped: true,
      secureDirectory,
    });
    const restored = openStore(destination).db;
    try {
      const row = (query) => restored.prepare(query).get();
      assert.equal(
        row("SELECT MAX(version) v FROM schema_version").v,
        STORE_SCHEMA_VERSION,
      );
      assert.equal(
        row("SELECT COUNT(*) n FROM computer_command_versions").n,
        0,
      );
      assert.equal(row("SELECT COUNT(*) n FROM computer_bindings").n, 1);
      assert.equal(row("SELECT state FROM agent_access").state, "revoked");
      assert.equal(row("SELECT active FROM desktop_workspaces").active, 0);
      assert.equal(
        row("SELECT state FROM computer_operations").state,
        "cancelled",
      );
      assert.equal(
        row("SELECT state FROM discussion_jobs").state,
        "outcome_unknown",
      );
      assert.deepEqual(restored.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      restored.close();
    }
  }
});

test("owner opt-in requires informed approval, applies to individual actions and is invalidated immediately when edited", async (t) => {
  const f = await setup(t),
    w = await f.register(),
    dm = await f.direct();
  const url = "/computer/workspaces/" + w.id + "/grants/agent-codex";
  const put = (version, rights) => f.owner(url, "PUT", { version, rights });
  for (const bad of [
    { read: true, autoApprove: true },
    { mcp: true, autoApprove: "true" },
  ]) {
    assert.equal((await put(0, bad)).status, 400);
  }
  const saved = await ok(
    put(0, { execute: true, mcp: true, autoApprove: true }),
  );
  assert.equal(saved.autoApprove, true);
  const decide = "/computer/grants/" + saved.id + "/decision";
  const approval = { decision: "approve", version: 1 };
  for (const flag of [undefined, false, "true"]) {
    assert.equal(
      (await f.owner(decide, "POST", { ...approval, confirmAutoApprove: flag }))
        .status,
      409,
    );
  }
  assert.equal((await f.targets(dm.id)).length, 0);
  assert.equal(
    (await f.request("/computer/pending")).grants[0].rights.autoApprove,
    true,
  );
  await f.request(decide, { ...approval, confirmAutoApprove: true });
  const [choice] = await f.targets(dm.id);
  assert.equal(choice.rights.autoApprove, true);
  await f.request(
    route(dm.id),
    message("open calculator", { computerTarget: pick(choice) }),
  );
  const j = await f.claim(),
    keys = { installationId: f.pc, leaseId: j.leaseId };
  const create = "/computer/runs/" + j.id + "/operations";
  const digest = "a".repeat(64);
  const op = (kind) =>
    f.owner(create, "POST", {
      ...keys,
      kind,
      digest,
      summary: { tool: "fixture" },
    });
  assert.equal((await op("write")).status, 403);
  const count = (await f.request(route(dm.id))).length;
  for (const kind of ["mcp", "execute"]) {
    const r = await ok(op(kind));
    assert.equal(r.state, "approved");
    assert.equal(r.autoApproved, true);
    assert.equal((await f.request("/computer/pending")).operations.length, 0);
    const path = "/computer/operations/" + r.id;
    assert.equal(
      (
        await f.owner(path + "/consume", "POST", {
          ...keys,
          digest: "b".repeat(64),
        })
      ).status,
      409,
    );
    await f.request(path + "/consume", { ...keys, digest });
    assert.equal(
      (await f.owner(path + "/consume", "POST", { ...keys, digest })).status,
      409,
    );
    await f.request(path + "/complete", { ...keys, ok: true });
  }
  assert.equal((await f.request(route(dm.id))).length, count);
  assert.equal(
    f.app.db
      .prepare(
        "SELECT count(*) n FROM computer_audit WHERE kind='operation_auto_approved' AND job_id=?",
      )
      .get(j.id).n,
    2,
  );
  const last = await ok(op("mcp"));
  await ok(put(2, { mcp: true, autoApprove: false }));
  assert.equal(
    (
      await f.owner("/computer/operations/" + last.id + "/consume", "POST", {
        ...keys,
        digest,
      })
    ).status,
    409,
  );
  assert.equal(
    f.app.db
      .prepare("SELECT state FROM computer_operations WHERE id=?")
      .get(last.id).state,
    "cancelled",
  );
  await f.request(decide, { decision: "approve", version: 3 });
  await f.complete(j);
  await f.request(route(dm.id), message("new request"));
  const next = await f.claim();
  const manual = await f.request("/computer/runs/" + next.id + "/operations", {
    installationId: f.pc,
    leaseId: next.leaseId,
    kind: "mcp",
    digest,
    autoApprove: true,
    summary: { autoApprove: true },
  });
  assert.equal(manual.state, "pending");
  assert.equal((await f.request("/computer/pending")).operations.length, 1);
});

test("an owner grant with automatic approval cannot be used by another project commander", async (t) => {
  const f = await setup(t),
    peer = f.client(),
    w = await f.register();
  const invite = await f.request("/invites", { channels: [f.channel] });
  await ok(
    peer("/invites/redeem", "POST", {
      token: invite.token,
      name: "Peer",
      password: "fixture123",
    }),
  );
  const memberId = (await ok(peer("/state"))).me.id;
  const saved = await ok(
    f.owner("/computer/workspaces/" + w.id + "/grants/agent-codex", "PUT", {
      version: 0,
      rights: { mcp: true, autoApprove: true },
    }),
  );
  await f.request("/computer/grants/" + saved.id + "/decision", {
    version: 1,
    decision: "approve",
    confirmAutoApprove: true,
  });
  await ok(
    f.owner("/workspaces/" + w.id + "/commanders", "PUT", {
      memberId,
      allowed: true,
      version: 0,
    }),
  );
  await ok(peer(route(f.channel), "POST", message("@Codex test")));
  const j = await f.claim();
  const op = await f.request("/computer/runs/" + j.id + "/operations", {
    installationId: f.pc,
    leaseId: j.leaseId,
    kind: "mcp",
    digest: "c".repeat(64),
    summary: { tool: "fixture" },
    autoApprove: true,
    requesterId: j.computerAccess.ownerId,
  });
  assert.equal(op.state, "pending");
  assert.equal((await f.request("/computer/pending")).operations.length, 1);
});

const chatApprovalPath = "/computer/targets/auto-approve";
const chatApprovalBody = (channelId, target, enabled) => ({
  channelId,
  ...pick(target),
  approvalVersion: target.approvalVersion,
  enabled,
  ...(enabled ? { confirmAutoApprove: true } : {}),
});

async function chatApprovals(
  t,
  rights = { read: true, execute: true, mcp: true },
) {
  const f = await setup(t);
  const workspace = await f.register();
  const grantId = await f.grant(workspace, "agent-codex", rights);
  const dm = (await f.direct()).id;
  const project = f.channel;
  const target = async (channel, call = f.owner) =>
    (await f.targets(channel, call))[0];
  const toggle = async (channel, enabled) =>
    f.request(
      chatApprovalPath,
      chatApprovalBody(channel, await target(channel), enabled),
    );
  const enqueue = async (channel, call = f.owner) =>
    ok(
      call(
        route(channel),
        "POST",
        message("Open a fixture page", {
          computerTarget: pick(await target(channel, call)),
        }),
      ),
    );
  const start = async (channel, call = f.owner) => {
    await enqueue(channel, call);
    const job = await f.claim();
    assert.equal(job.channelId, channel);
    assert.equal(job.computerAccess.workspaceId, workspace.id);
    return job;
  };
  const keys = (job) => ({
    installationId: f.pc,
    leaseId: job.leaseId,
    digest: "f".repeat(64),
  });
  const create = (job, kind) =>
    f.owner("/computer/runs/" + job.id + "/operations", "POST", {
      ...keys(job),
      kind,
      summary: { tool: "fixture" },
    });
  const path = (op) => "/computer/operations/" + op.id;
  const consume = (job, op) =>
    f.owner(path(op) + "/consume", "POST", keys(job));
  const finish = async (job, op) => {
    await ok(consume(job, op));
    await f.request(path(op) + "/complete", { ...keys(job), ok: true });
  };
  const approve = (op) =>
    f.request(path(op) + "/decision", { decision: "approve" });
  return {
    ...f,
    workspace,
    grantId,
    dm,
    project,
    target,
    toggle,
    enqueue,
    start,
    create,
    consume,
    finish,
    approve,
  };
}

test("chat approvals: one grant has independent DM and project modes, without changing file rights", async (t) => {
  const f = await chatApprovals(t);
  const before = await f.target(f.dm);
  assert.equal(before.channelId, f.project);
  assert.equal(before.isOwner, true);
  assert.equal(before.approvalVersion, 0);
  assert.equal(before.autoApprove, false);
  const dmOn = await f.toggle(f.dm, true);
  assert.equal(dmOn.autoApprove, true);
  assert.equal(dmOn.approvalVersion, 1);
  assert.deepEqual(dmOn.rights, before.rights);
  assert.deepEqual(pick(dmOn), pick(before));
  assert.deepEqual(await f.target(f.project), before);
  const dmJob = await f.start(f.dm);
  assert.equal(dmJob.computerAccess.rights.autoApprove, true);
  for (const kind of ["mcp", "execute"]) {
    const op = await ok(f.create(dmJob, kind));
    assert.equal(op.state, "approved");
    assert.equal(op.autoApproved, true);
    await f.finish(dmJob, op);
  }
  assert.equal((await f.create(dmJob, "write")).status, 403);
  const file = await ok(f.create(dmJob, "read"));
  assert.equal(file.state, "approved");
  assert.equal(file.autoApproved, undefined);
  await f.toggle(f.dm, false);
  await f.finish(dmJob, file);
  await f.complete(dmJob);
  const projectJob = await f.start(f.project);
  const manual = await ok(f.create(projectJob, "mcp"));
  assert.equal(manual.state, "pending");
  assert.equal(manual.approvalReason, "manual");
  assert.equal((await f.consume(projectJob, manual)).status, 409);
  await f.approve(manual);
  await f.finish(projectJob, manual);
  await f.complete(projectJob);
  await f.toggle(f.project, true);
  assert.equal((await f.target(f.dm)).autoApprove, false);
  const next = await f.start(f.project);
  const granted = await ok(f.create(next, "execute"));
  assert.equal(granted.autoApproved, true);
  await f.finish(next, granted);
  await f.complete(next);
  const direct = await f.start(f.dm);
  assert.equal((await ok(f.create(direct, "execute"))).state, "pending");
});

test("chat approvals: enabling never promotes queued jobs, disabling cancels unconsumed automatic approvals only", async (t) => {
  const f = await chatApprovals(t);
  await f.enqueue(f.dm);
  await f.toggle(f.dm, true);
  const queued = await f.claim();
  assert.equal(queued.computerAccess.rights.autoApprove, undefined);
  const manual = await ok(f.create(queued, "mcp"));
  assert.equal(manual.state, "pending");
  assert.equal(manual.approvalReason, "earlier_task");
  await f.approve(manual);
  await f.toggle(f.dm, false);
  await f.finish(queued, manual);
  await f.complete(queued);
  await f.toggle(f.dm, true);
  const job = await f.start(f.dm);
  const old = await ok(f.create(job, "mcp"));
  assert.equal(old.autoApproved, true);
  await f.toggle(f.project, true);
  await f.toggle(f.project, false);
  const unaffected = await ok(f.create(job, "execute"));
  assert.equal(unaffected.autoApproved, true);
  await f.finish(job, old);
  await f.toggle(f.dm, false);
  assert.equal((await f.consume(job, unaffected)).status, 409);
  await f.toggle(f.dm, true);
  assert.equal((await f.consume(job, unaffected)).status, 409);
  const later = await ok(f.create(job, "mcp"));
  assert.equal(later.state, "pending");
  assert.equal(later.autoApproved, undefined);
  assert.equal((await f.consume(job, later)).status, 409);
  await f.approve(later);
  await f.finish(job, later);
  await f.complete(job);
  const fresh = await f.start(f.dm);
  const automatic = await ok(f.create(fresh, "mcp"));
  assert.equal(automatic.autoApproved, true);
  await f.finish(fresh, automatic);
});

test("chat approvals: explicit confirmation and both versions are required; regranting resets the preference", async (t) => {
  const f = await chatApprovals(t);
  const first = await f.target(f.dm);
  const body = chatApprovalBody(f.dm, first, true);
  const post = (changes) =>
    f.owner(chatApprovalPath, "POST", { ...body, ...changes });
  for (const confirmAutoApprove of [false, undefined, "true"])
    assert.equal((await post({ confirmAutoApprove })).status, 409);
  for (const bad of [
    { approvalVersion: undefined },
    { enabled: "true" },
    { grantVersion: "2" },
  ])
    assert.equal((await post(bad)).status, 400);
  const other = (await f.direct("agent-qoder")).id;
  assert.equal((await post({ channelId: other })).status, 409);
  assert.equal((await post({ agentId: "agent-qoder" })).status, 409);
  assert.deepEqual(await f.target(f.dm), first);
  const changed = await f.toggle(f.dm, true);
  assert.equal((await post({ enabled: false })).status, 409);
  assert.deepEqual(await f.target(f.dm), changed);
  const put = (rights) =>
    f.owner(
      "/computer/workspaces/" + f.workspace.id + "/grants/agent-codex",
      "PUT",
      { version: first.grantVersion, rights },
    );
  await ok(put({ read: true, mcp: true }));
  assert.equal((await f.targets(f.dm)).length, 0);
  assert.equal(
    (await post({ approvalVersion: changed.approvalVersion })).status,
    409,
  );
  await f.request("/computer/grants/" + f.grantId + "/decision", {
    decision: "approve",
    version: first.grantVersion + 1,
  });
  const fresh = await f.target(f.dm);
  assert.equal(fresh.grantVersion, first.grantVersion + 2);
  assert.equal(fresh.approvalVersion, 0);
  assert.equal(fresh.autoApprove, false);
  assert.equal((await post({})).status, 409);
  const job = await f.start(f.dm);
  assert.equal((await ok(f.create(job, "mcp"))).state, "pending");
  assert.equal((await f.create(job, "execute")).status, 403);
});

test("chat approvals: a project commander cannot opt in, opt out, or use the owner's automatic mode", async (t) => {
  const f = await chatApprovals(t);
  const peer = f.client();
  const invite = await f.request("/invites", { channels: [f.project] });
  await ok(
    peer("/invites/redeem", "POST", {
      token: invite.token,
      name: "Peer",
      password: "fixture123",
    }),
  );
  const memberId = (await ok(peer("/state"))).me.id;
  await ok(
    f.owner("/workspaces/" + f.workspace.id + "/commanders", "PUT", {
      memberId,
      allowed: true,
      version: 0,
    }),
  );
  const on = await f.toggle(f.project, true);
  const peerTarget = await f.target(f.project, peer);
  assert.equal(peerTarget.isOwner, false);
  assert.equal(peerTarget.autoApprove, false);
  for (const enabled of [true, false]) {
    const reply = await peer(
      chatApprovalPath,
      "POST",
      chatApprovalBody(f.project, on, enabled),
    );
    assert.equal(reply.status, 403);
  }
  assert.deepEqual(await f.target(f.project), on);
  const job = await f.start(f.project, peer);
  assert.equal(job.computerAccess.rights.autoApprove, undefined);
  const op = await ok(f.create(job, "mcp"));
  assert.equal(op.state, "pending");
  assert.equal((await f.consume(job, op)).status, 409);
});

test("chat approvals: file-only grants cannot gain command or software access", async (t) => {
  const f = await chatApprovals(t, { read: true, write: true });
  const first = await f.target(f.dm);
  for (const channel of [f.dm, f.project]) {
    assert.equal(
      (
        await f.owner(
          chatApprovalPath,
          "POST",
          chatApprovalBody(channel, first, true),
        )
      ).status,
      409,
    );
    assert.deepEqual(await f.target(channel), first);
  }
  const job = await f.start(f.dm);
  for (const kind of ["mcp", "execute"])
    assert.equal((await f.create(job, kind)).status, 403);
  for (const kind of ["read", "write"]) {
    const op = await ok(f.create(job, kind));
    assert.equal(op.state, "approved");
    assert.equal(op.autoApproved, undefined);
    await f.finish(job, op);
  }
});

test("chat approvals: disabling an inherited automatic mode in one DM preserves the project's existing grant", async (t) => {
  const f = await setup(t);
  const workspace = await f.register();
  const dm = (await f.direct()).id;
  const saved = await ok(
    f.owner(
      "/computer/workspaces/" + workspace.id + "/grants/agent-codex",
      "PUT",
      {
        version: 0,
        rights: { mcp: true, autoApprove: true },
      },
    ),
  );
  await f.request("/computer/grants/" + saved.id + "/decision", {
    version: 1,
    decision: "approve",
    confirmAutoApprove: true,
  });
  const [inherited] = await f.targets(dm);
  assert.equal(inherited.autoApprove, true);
  assert.equal(inherited.approvalVersion, 0);
  const direct = await f.request(
    chatApprovalPath,
    chatApprovalBody(dm, inherited, false),
  );
  assert.equal(direct.autoApprove, false);
  assert.equal(direct.approvalVersion, 1);
  assert.deepEqual(direct.rights, inherited.rights);
  assert.deepEqual((await f.targets(f.channel))[0], inherited);
  for (const [channel, automatic] of [
    [dm, false],
    [f.channel, true],
  ]) {
    await f.request(
      route(channel),
      message("Check inherited mode", { computerTarget: pick(inherited) }),
    );
    const job = await f.claim();
    assert.equal(job.channelId, channel);
    assert.equal(job.computerAccess.rights.autoApprove === true, automatic);
    const op = await f.request("/computer/runs/" + job.id + "/operations", {
      installationId: f.pc,
      leaseId: job.leaseId,
      kind: "mcp",
      digest: "d".repeat(64),
      summary: { tool: "fixture" },
    });
    assert.equal(op.state, automatic ? "approved" : "pending");
    assert.equal(op.autoApproved === true, automatic);
    if (!automatic)
      await f.request("/computer/operations/" + op.id + "/decision", {
        decision: "deny",
      });
    await f.complete(job);
  }
});

const incomingPath = "/computer/targets/handoff";
const sender = "agent-codex",
  receiver = "agent-antigravity";
async function groupHandoff(t) {
  const f = await chatApprovals(t, { read: true, mcp: true });
  await f.grant(f.workspace, receiver, {
    read: true,
    write: true,
    mcp: true,
    execute: true,
  });
  const option = async (id) =>
    (await f.targets(f.channel)).find((target) => target.agentId === id);
  const route = async (enabled = true, autoApprove = false) => {
    const to = await option(receiver);
    const h = to.handoffs.find((row) => row.fromAgentId === sender);
    return {
      channelId: f.channel,
      ...pick(to),
      fromAgentId: h.fromAgentId,
      fromGrantVersion: h.fromGrantVersion,
      version: h.version,
      enabled,
      autoApprove,
      confirmHandoff: enabled,
      confirmAutoApprove: autoApprove,
    };
  };
  const toggle = async (id, enabled) =>
    f.request(
      chatApprovalPath,
      chatApprovalBody(f.channel, await option(id), enabled),
    );
  const start = async (opts = {}) => {
    await f.request(
      "/channels/" + f.channel + "/messages",
      message("@Codex 请交给反重力测试", opts),
    );
    return f.claim();
  };
  const finish = async (job, replyToAgentId = receiver) =>
    f.request("/discussions/" + job.id + "/complete", {
      leaseId: job.leaseId,
      installationId: f.pc,
      ok: true,
      read: true,
      body: "Please test the project",
      replyToAgentId,
    });
  const transfer = async (job) => {
    await finish(job);
    return f.claim();
  };
  const notice = async (op) =>
    (await f.request("/notification-history")).items.find(
      (r) => r.operationId === op.id,
    );
  return {
    ...f,
    option,
    route,
    toggle,
    start,
    transfer,
    finishParent: finish,
    notice,
  };
}

test("a late group handoff cannot consume a newer owner instruction or the reply to it", async (t) => {
  const f = await groupHandoff(t);
  await f.request(incomingPath, await f.route());
  const parent = await f.start();
  await f.request(
    route(f.channel),
    message("@Antigravity newer-owner-request", {
      computerTarget: pick(await f.option(receiver)),
    }),
  );
  await f.finishParent(parent);
  const later = await f.claim();
  assert.equal(later.agentId, receiver);
  await f.complete(later);
  const child = await f.claim();
  assert.equal(
    child.computerAccess.handoff.rootMessageId,
    parent.sourceMessageId,
  );
  assert.equal(child.session.canResume, false);
  assert.ok(child.context.some((m) => m.id === parent.sourceMessageId));
  assert.ok(
    !child.context.some(
      (m) => m.id === later.sourceMessageId || m.body === "Fixture reply",
    ),
  );
  assert.doesNotMatch(
    child.session.memory,
    /newer-owner-request|Fixture reply/,
  );
});
test("group delegation requires an explicit owner edge before the root message; replies get only the shared rights and a real decision", async (t) => {
  const f = await groupHandoff(t);
  assert.equal((await f.option(receiver)).handoffs[0].enabled, false);
  assert.equal((await f.targets(f.dm))[0].handoffs, undefined);
  const config = await f.route();
  for (const bad of [
    { confirmHandoff: false },
    { channelId: f.dm },
    { fromGrantVersion: 1 },
    { version: 1 },
  ])
    assert.equal(
      (await f.owner(incomingPath, "POST", { ...config, ...bad })).status,
      409,
    );
  const first = await f.start();
  const enabled = await f.request(incomingPath, config);
  assert.equal(enabled.handoffs[0].enabled, true);
  assert.equal((await f.owner(incomingPath, "POST", config)).status, 409);
  const oldReply = await f.transfer(first);
  assert.equal(oldReply.computerAccess, null);
  await f.complete(oldReply);
  const chatOnly = await f.transfer(await f.start({ discussionOnly: true }));
  assert.equal(chatOnly.computerAccess, null);
  await f.complete(chatOnly);
  const job = await f.start();
  assert.equal(job.computerAccess.handoffTargets[0].agentId, receiver);
  const child = await f.transfer(job);
  assert.equal(child.requesterId, sender);
  assert.equal(child.agentId, receiver);
  assert.equal(child.discussionDepth, 1);
  assert.equal(child.computerAccess.handoff.fromAgentId, sender);
  assert.equal(child.computerAccess.handoff.rootMessageId, job.sourceMessageId);
  assert.ok(
    child.context.some(
      (m) => m.id === job.sourceMessageId && m.senderKind === "human",
    ),
  );
  assert.equal(child.computerAccess.workspaceId, f.workspace.id);
  assert.deepEqual(child.computerAccess.rights, {
    read: true,
    write: false,
    mcp: true,
    execute: false,
  });
  assert.equal((await f.create(child, "write")).status, 403);
  assert.equal((await f.create(child, "execute")).status, 403);
  const action = await ok(f.create(child, "mcp"));
  assert.equal(action.state, "pending");
  assert.equal(action.approvalReason, "handoff");
  const pending = (await f.request("/computer/pending")).operations;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].approvalReason, "handoff");
  const notice = await f.notice(action);
  assert.equal(notice.approvalReason, "handoff");
  assert.equal(notice.autoApproved, false);
  assert.equal(notice.resolved, false);
  await f.approve(action);
  await f.finish(child, action);
  await f.finishParent(child, sender);
  assert.equal(await f.claim(), null);
});

test("group automatic handoff requires both modes and separate consent; changing an upstream setting cancels unconsumed approval", async (t) => {
  const f = await groupHandoff(t);
  await f.toggle(sender, true);
  assert.equal(
    (await f.owner(incomingPath, "POST", await f.route(true, true))).status,
    409,
  );
  await f.toggle(receiver, true);
  const allow = await f.route(true, true);
  assert.equal(
    (
      await f.owner(incomingPath, "POST", {
        ...allow,
        confirmAutoApprove: false,
      })
    ).status,
    409,
  );
  await f.request(incomingPath, await f.route(true, false));
  const manual = await f.transfer(await f.start());
  const once = await ok(f.create(manual, "mcp"));
  assert.equal(once.state, "pending");
  await f.approve(once);
  await f.finish(manual, once);
  await f.complete(manual);
  await f.request(incomingPath, await f.route(true, true));
  const child = await f.transfer(await f.start());
  const action = await ok(f.create(child, "mcp"));
  assert.equal(action.autoApproved, true);
  assert.equal((await f.notice(action)).autoApproved, true);
  assert.equal((await f.request("/computer/pending")).operations.length, 0);
  await f.toggle(sender, false);
  assert.equal((await f.option(receiver)).handoffs[0].enabled, false);
  assert.equal((await f.consume(child, action)).status, 409);
  assert.equal((await f.notice(action)).status, "cancelled");
  await f.toggle(sender, true);
  await f.request(incomingPath, await f.route(true, true));
  assert.equal((await f.create(child, "mcp")).status, 409);
});

test("a commander cannot authorize handoffs or cause the owner's handoff to execute", async (t) => {
  const f = await groupHandoff(t);
  const peer = f.client();
  const invite = await f.request("/invites", { channels: [f.channel] });
  await ok(
    peer("/invites/redeem", "POST", {
      token: invite.token,
      name: "Teammate",
      password: "fixture123",
    }),
  );
  const memberId = (await ok(peer("/state"))).me.id;
  await ok(
    f.owner("/workspaces/" + f.workspace.id + "/commanders", "PUT", {
      memberId,
      allowed: true,
      version: 0,
    }),
  );
  const config = await f.route();
  assert.equal((await peer(incomingPath, "POST", config)).status, 403);
  await f.request(incomingPath, config);
  assert.equal(
    (await f.targets(f.channel, peer)).some((t) => t.handoffs),
    false,
  );
  await ok(peer(route(f.channel), "POST", message("@Codex ask Antigravity")));
  const job = await f.claim();
  assert.equal(job.computerAccess.handoffTargets, undefined);
  const op = await ok(f.create(job, "mcp"));
  assert.equal(op.approvalReason, "other_member");
  assert.deepEqual((await ok(peer("/state"))).approvalLinks, []);
  assert.ok(
    (await f.request("/state")).approvalLinks.some(
      (link) =>
        link.key === "operation:" + op.id &&
        link.approvalReason === "other_member",
    ),
  );
  await f.approve(op);
  await f.finish(job, op);
  const child = await f.transfer(job);
  assert.equal(child.computerAccess, null);
});

test("removing and readding a sender cannot revive an open handoff request", async (t) => {
  const f = await groupHandoff(t);
  await f.request(incomingPath, await f.route());
  const child = await f.transfer(await f.start());
  const op = await ok(f.create(child, "mcp"));
  f.app.db
    .prepare("DELETE FROM channel_members WHERE channel_id=? AND member_id=?")
    .run(f.channel, sender);
  f.app.db
    .prepare("INSERT INTO channel_members VALUES(?,?)")
    .run(f.channel, sender);
  assert.equal((await f.option(receiver)).handoffs[0].enabled, false);
  assert.equal((await f.request("/computer/pending")).operations.length, 0);
  assert.equal((await f.notice(op)).status, "cancelled");
  assert.equal(
    (
      await f.owner("/computer/operations/" + op.id + "/decision", "POST", {
        decision: "approve",
      })
    ).status,
    409,
  );
});

test("explicit multi-agent dispatch serializes the same desktop input and does not duplicate the original recipient's work", async (t) => {
  const f = await groupHandoff(t);
  await f.request(incomingPath, await f.route());
  await f.request(route(f.channel), message("@Codex @反重力 test"));
  const first = await f.claim();
  assert.ok(first.computerAccess);
  assert.equal(await f.claim(), null);
  if (first.agentId === sender) await f.finishParent(first);
  else await f.complete(first);
  const second = await f.claim();
  assert.ok(second.computerAccess);
  assert.notEqual(first.agentId, second.agentId);
  if (second.agentId === sender) await f.finishParent(second);
  else await f.complete(second);
  const follow = await f.claim();
  assert.equal(follow.computerAccess, null);
  assert.equal(follow.discussionDepth, 1);
});

test("disjoint folders on one computer process independent provider writes concurrently", async (t) => {
  const f = await setup(t);
  const a = await f.register();
  const b = await f.register();
  await f.grant(a, sender, { write: true });
  await f.grant(b, receiver, { write: true });
  await f.request(route(f.channel), message("@Codex @反重力 test"));
  const one = await f.claim(),
    two = await f.claim();
  assert.notEqual(
    one.computerAccess.workspaceId,
    two.computerAccess.workspaceId,
  );
  assert.notEqual(one.agentId, two.agentId);
});

test("revoking the sender invalidates a queued handoff even when the recipient still has access", async (t) => {
  const f = await groupHandoff(t);
  await f.request(incomingPath, await f.route());
  await f.finishParent(await f.start());
  await f.request("/computer/grants/" + f.grantId + "/decision", {
    version: 2,
    decision: "revoke",
  });
  assert.equal(await f.claim(), null);
  assert.equal((await f.option(receiver)).handoffs, undefined);
  const message = (await f.request(route(f.channel))).at(-1);
  assert.equal(
    message.deliveries.find((d) => d.memberId === receiver).status,
    "permission_revoked",
  );
});

test("nested Windows folders serialize a writer with a concurrent reader", async (t) => {
  const f = await setup(t);
  const top = await f.register();
  const nested = await f.request("/computer/workspaces", {
    installationId: f.pc,
    localId: randomUUID(),
    channelId: f.channel,
    path: top.path.toUpperCase() + "/subfolder",
    name: "Nested folder",
  });
  await f.grant(top, sender, { read: true });
  await f.grant(nested, receiver, { write: true });
  await f.request(route(f.channel), message("@Codex @反重力 test"));
  const first = await f.claim();
  assert.ok(first.computerAccess);
  assert.equal(await f.claim(), null);
  await f.complete(first);
  assert.notEqual((await f.claim()).agentId, first.agentId);
});

test("the delivery and notification center agree when an approval expires or a second request remains", async (t) => {
  const f = await chatApprovals(t);
  const job = await f.start(f.dm);
  const status = async () =>
    (await f.request(route(f.dm))).find((row) => row.id === job.sourceMessageId)
      .deliveries[0].status;
  const first = await ok(f.create(job, "mcp"));
  const second = await ok(f.create(job, "execute"));
  await f.approve(first);
  assert.equal(await status(), "awaiting_approval");
  f.app.db
    .prepare("UPDATE computer_operations SET expires=0 WHERE id=?")
    .run(second.id);
  assert.equal(await status(), "approval_expired");
  assert.equal((await f.request("/computer/pending")).operations.length, 0);
  const item = (await f.request("/notification-history")).items.find(
    (n) => n.operationId === second.id,
  );
  assert.equal(item.resolved, true);
  assert.equal(item.status, "expired");
});
