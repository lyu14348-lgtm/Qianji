import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateKeyPairSync,
  verify,
  constants,
  randomUUID,
} from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
import { handoffFixture } from "./fixtures/handoff.mjs";
import {
  harmonyTransport,
  createHarmonyPush,
  configuredHarmonyPush,
} from "../server/harmony-push.mjs";
import { createMessageService } from "../server/messages.mjs";
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const account = {
  key_id: "fixture",
  sub_account: "push-test",
  private_key: privateKey.export({ format: "pem", type: "pkcs8" }),
};
const base = "/push/harmony";
const click = (f,installationId,data) => f.owner(base+"/open","POST",{
  installationId, noticeId:data.tbNotice,
},undefined,{"X-TB-User":f.user.id});
async function inputFixture(t) {
  const calls = [], responses = [];
  const h = await handoffFixture(t, {
    browser: true,
    pushInterval: 0,
    pushTransport: harmonyTransport({
      projectId: "12345678",
      account,
      request: async (_, init) => {
        calls.push(JSON.parse(init.body));
        return Response.json({ code: responses.shift() || "80000000" });
      },
    }),
  });
  const job = await h.issue("A private task");
  const key = { installationId: h.installationId, leaseId: job.leaseId };
  const installationId = randomUUID(), original = "fixture-" + randomUUID();
  await h.call("/client-devices", "POST", {
    id: installationId, name: "fixture", platform: "HarmonyOS 6", kind: "mobile",
  });
  async function bind(enabled, token = original) {
    const r = await h.f.owner(
      base, "POST", { installationId, enabled, ...(enabled ? { token } : {}) },
      undefined, { "X-TB-User": h.f.user.id },
    );
    assert.equal(r.status, 200);
  }
  await bind(true);
  const issue = async (kind = "phone") => {
    const { id } = await h.call("/computer/runs/" + job.id + "/interactions", "POST", {
      ...key, prompt: "Private prompt", target: "https://private.invalid", kind,
      ...(kind === "qr" ? { image:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5kAAAAASUVORK5CYII=" } : {}),
    });
    const path = "/computer/interactions/" + id;
    return {
      id,
      async finish() {
        await h.call(path + "/answer", "POST", { decision: "cancel" });
        assert.equal((await h.call(path + "/poll", "POST", key)).decision, "cancel");
      },
    };
  };
  const pump = () => Promise.all([h.f.app.push.dispatch(), h.f.app.push.dispatch()]);
  return { h, issue, calls, responses, original, pump, bind, installationId, job, key };
}
test("tapping a request notification opens only that pending form, never submits or replays it",async(t)=>{
  const {h,issue,calls,pump,installationId}=await inputFixture(t);
  const action=await issue("code");
  await pump();
  const data=calls[0].payload.notification.clickAction.data;
  assert.match(data.tbNotice,/^[a-f0-9]{32}$/);
  assert.equal((await click(h.f,randomUUID(),data)).status,410);
  assert.deepEqual((await click(h.f,installationId,data)).data,{kind:"request",id:action.id});
  assert.equal((await click(h.f,installationId,data)).status,410);
  await action.finish();
  const closed=await issue("phone");
  await pump();
  await closed.finish();
  assert.equal((await click(h.f,installationId,calls[1].payload.notification.clickAction.data)).status,410);
});
test("an approval tap maps to the exact active owner decision and never grants access",async(t)=>{
  const {h,calls,pump,installationId,job,key}=await inputFixture(t);
  for(const closeFirst of [false,true]){
    const op=await h.call("/computer/runs/"+job.id+"/operations","POST",{
      ...key,kind:"mcp",summary:{program:"fixture",args:[],cwd:"."},digest:"a".repeat(64),
    });
    h.f.app.db.exec("UPDATE harmony_push_queue SET due=0");
    await pump();
    const data=calls.at(-1).payload.notification.clickAction.data;
    assert.ok(!JSON.stringify(data).includes(op.id));
    const deny=()=>h.call("/computer/operations/"+op.id+"/decision","POST",{decision:"deny"});
    if(closeFirst)await deny();
    const r=await click(h.f,installationId,data);
    if(closeFirst)assert.equal(r.status,410);
    else{
      assert.deepEqual(r.data,{kind:"approval",id:"operation:"+op.id});
      assert.equal((await h.call("/computer/pending")).operations[0].id,op.id);
      await deny();
    }
  }
});
test("live phone, code and QR requests trigger a short, private system alert without a persistent message", async (t) => {
  const { h, issue, calls, pump, original } = await inputFixture(t);
  const before = await h.call(h.messages);
  for (const kind of ["phone", "code", "qr"]) {
    const action = await issue(kind);
    await pump();
    await pump();
    assert.equal(calls.length, 1);
    const data = calls.pop();
    assert.deepEqual(data.target.token, [original]);
    assert.equal(data.payload.notification.foregroundShow, false);
    assert.match(data.payload.notification.body, /待.*处理|needs your input/);
    assert.ok(data.pushOptions.ttl > 0 && data.pushOptions.ttl <= 120);
    for (const phrase of [action.id, "Private prompt", "private.invalid", "iVBORw", h.f.user.id])
      assert.ok(!JSON.stringify(data).includes(phrase));
    await action.finish();
  }
  assert.deepEqual(await h.call(h.messages), before);
  assert.equal(h.f.app.db.prepare("SELECT COUNT(*) n FROM harmony_push_queue").get().n, 0);
});
test("a live request shares one delivery with other due messages and never repeats on refresh", async (t) => {
  const { h, issue, calls, pump, bind } = await inputFixture(t);
  const request = await issue();
  const db = h.f.app.db;
  const messages = createMessageService({ db, transaction: (fn) => fn(), need: (v, msg) => assert.ok(v, msg) });
  messages.privateMessage({
    agentId: h.agent, recipientId: h.f.user.id, sourceChannelId: h.channel,
    body: "Test only", requestId: randomUUID(),
  });
  db.exec("UPDATE harmony_push_queue SET due=0");
  await bind(true);
  await pump();
  await pump();
  assert.equal(calls.length, 1);
  assert.ok(calls[0].pushOptions.ttl <= 120);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM harmony_push_queue").get().n, 0);
  await request.finish();
});
test("resolved, unsubscribed, rotated and revoked live forms do not trigger stale alerts", async (t) => {
  const { h, issue, calls, bind, pump } = await inputFixture(t);
  await (await issue()).finish();
  await pump();
  const disabled = await issue();
  await bind(false);
  await bind(true);
  await pump();
  await disabled.finish();
  const rotated = await issue();
  await bind(true, "fixture-" + randomUUID());
  await pump();
  await rotated.finish();
  await issue();
  await h.call("/computer/workspaces/" + h.workspace.id + "/revoke", "POST", {});
  await pump();
  assert.equal(calls.length, 0);
});
async function fixture(t, configured = true) {
  const calls = [],
    responses = [],
    transport = harmonyTransport({
      projectId: "12345678",
      account,
      request: async (url, init) => {
        calls.push({ url, init });
        const code = responses.shift() || "80000000";
        return Response.json({ code });
      },
    });
  const f = await platformFixture(t, {
    pushTransport: configured ? transport : null,
    pushInterval: 0,
  });
  const id = randomUUID(),
    token = "test-" + randomUUID(),
    db = f.app.db;
  const query = (q, ...a) => db.prepare(q).get(...a);
  const bind = (enabled = true, value = token, installationId = id) =>
    f.owner(
      base,
      "POST",
      { installationId, enabled, ...(enabled ? { token: value } : {}) },
      undefined,
      { "X-TB-User": f.user.id },
    );
  async function register(kind = "mobile") {
    assert.equal(
      (
        await f.owner("/client-devices", "POST", {
          id,
          name: "fixture",
          platform: "HarmonyOS 6",
          kind,
        })
      ).status,
      200,
    );
  }
  const messages = createMessageService({
    db,
    transaction: (fn) => fn(),
    need: (v, msg) => assert.ok(v, msg),
  });
  const send = () =>
    messages.privateMessage({
      agentId: "agent-codex",
      recipientId: f.user.id,
      sourceChannelId: f.channel,
      body: "private test text",
      requestId: randomUUID(),
    });
  const pump = async () => {
    db.exec("UPDATE harmony_push_queue SET due=0");
    await Promise.all([f.app.push.dispatch(), f.app.push.dispatch()]);
  };
  return {
    ...f,
    query,
    bind,
    register,
    send,
    pump,
    db,
    token,
    id,
    calls,
    responses,
    messages,
  };
}
test("push disabled without a configured service, no token is collected", async (t) => {
  assert.equal(await configuredHarmonyPush({}), null);
  const f = await fixture(t, false);
  await f.register();
  assert.equal((await f.owner(base)).data.configured, false);
  assert.equal((await f.bind()).data.configured, false);
  assert.equal(f.query("SELECT COUNT(*) n FROM harmony_push_devices").n, 0);
});
test("a private message notification is bound to the signed-in device and still-current chat", async(t)=>{
  const f=await fixture(t);
  await f.register();
  await f.bind();
  const notify=async()=>{
    const {channelId}=f.send();
    await f.pump();
    const data=JSON.parse(f.calls.at(-1).init.body).payload.notification.clickAction.data;
    assert.ok(!JSON.stringify(data).includes(channelId));
    return {channelId,data};
  };
  const first=await notify();
  const restarted=createHarmonyPush({
    db:f.db, interval:0, need:(ok,_,status)=>{if(!ok)throw new Error(String(status));},
  });
  assert.throws(()=>restarted.open(f.user, f.query("SELECT session_hash FROM harmony_push_devices").session_hash,
    {installationId:f.id,noticeId:first.data.tbNotice}),/410/);
  await restarted.close();
  await f.bind(true);
  assert.deepEqual((await click(f,f.id,first.data)).data,{kind:"message",id:first.channelId});
  assert.equal((await click(f,f.id,first.data)).status,410);
  const second=await notify();
  await f.bind(false);
  await f.bind(true);
  assert.equal((await click(f,f.id,second.data)).status,410);
  const third=await notify();
  f.db.prepare("DELETE FROM channel_members WHERE channel_id=? AND member_id=?").run(third.channelId,f.user.id);
  assert.equal((await click(f,f.id,third.data)).status,410);
});
test("push subscription needs a signed-in registered handset and the matching account", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.client()(base)).status, 401);
  assert.equal((await f.bind()).status, 409);
  await f.register("desktop");
  assert.equal((await f.bind()).status, 409);
  await f.register();
  assert.equal(
    (
      await f.owner(base, "POST", {
        enabled: true,
        token: f.token,
        installationId: f.id,
      })
    ).status,
    403,
  );
  assert.equal((await f.bind(true, "bad token")).status, 400);
  assert.equal((await f.bind()).status, 200);
  assert.equal(
    JSON.stringify(f.query("SELECT * FROM harmony_push_devices")).includes(
      f.token,
    ),
    false,
  );
  assert.equal(
    JSON.stringify((await f.owner("/client-devices")).data).includes(f.token),
    false,
  );
});
test("private and group messages coalesce, Huawei request is PS256, redacted and background-only", async (t) => {
  const f = await fixture(t);
  await f.register();
  await f.bind();
  f.send();
  f.messages.send({
    senderId: "agent-codex",
    channelId: f.channel,
    body: "group test text",
    requestId: randomUUID(),
  });
  assert.equal(f.query("SELECT COUNT(*) n FROM harmony_push_queue").n, 2);
  await f.bind();
  await f.pump();
  await f.pump();
  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0];
  assert.equal(
    url,
    "https://push-api.cloud.huawei.com/v3/12345678/messages:send",
  );
  assert.equal(init.redirect, "error");
  assert.equal(init.headers["push-type"], "0");
  const [head, body, sig] = init.headers.Authorization.slice(7).split(".");
  const parse = (v) => JSON.parse(Buffer.from(v, "base64url"));
  assert.equal(parse(head).alg, "PS256");
  assert.equal(parse(body).exp - parse(body).iat, 3600);
  assert.ok(
    verify(
      "sha256",
      Buffer.from(head + "." + body),
      {
        key: publicKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      },
      Buffer.from(sig, "base64url"),
    ),
  );
  const payload = JSON.parse(init.body);
  assert.deepEqual(payload.target.token, [f.token]);
  assert.equal(payload.payload.notification.foregroundShow, false);
  assert.equal(payload.payload.notification.clickAction.actionType, 0);
  assert.ok(!init.body.includes("test text") && !init.body.includes(f.user.id));
});
test("read, signed out, removed, rotated and disabled recipients get no stale delivery", async (t) => {
  const f = await fixture(t);
  await f.register();
  await f.bind();
  const { messageId, channelId } = f.send();
  f.messages.markRead(channelId, f.user.id, [messageId]);
  await f.pump();
  f.send();
  await f.bind(true, "new-" + randomUUID());
  await f.pump();
  f.send();
  await f.bind(false);
  await f.pump();
  await f.bind();
  f.send();
  f.db
    .prepare("DELETE FROM channel_members WHERE member_id=? AND channel_id=?")
    .run(f.user.id, channelId);
  await f.pump();
  f.db
    .prepare("INSERT INTO channel_members VALUES(?,?)")
    .run(channelId, f.user.id);
  f.send();
  await f.owner("/logout", "POST", {});
  await f.pump();
  assert.equal(f.calls.length, 0);
  assert.equal(f.query("SELECT COUNT(*) n FROM harmony_push_devices").n, 0);
});
test("retry transient push errors, drop invalid tokens and skip expired sessions", async (t) => {
  const f = await fixture(t);
  await f.register();
  await f.bind();
  f.send();
  f.responses.push("temporary", "80300007");
  await f.pump();
  assert.equal(f.query("SELECT attempts FROM harmony_push_queue").attempts, 1);
  await f.pump();
  assert.equal(f.query("SELECT COUNT(*) n FROM harmony_push_devices").n, 0);
  await f.bind();
  f.send();
  f.db.exec("UPDATE sessions SET expires=0");
  await f.pump();
  assert.equal(f.calls.length, 2);
  assert.equal(f.query("SELECT COUNT(*) n FROM harmony_push_queue").n, 0);
});
