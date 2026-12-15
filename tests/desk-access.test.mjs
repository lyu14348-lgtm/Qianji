import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";

const image = Buffer.from([255, 216, 255, 224, 0, 255, 217]).toString("base64");
async function ok(response) {
  const { status, data } = await response;
  assert.equal(status, 200, JSON.stringify(data));
  return data;
}
async function denied(response, status) {
  assert.equal((await response).status, status);
}
async function fixture(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await platformFixture(t);
  const db = f.app.db;
  const channelId = f.channel,
    installationId = randomUUID();
  const pcInfo = {
    id: installationId,
    name: "书房电脑",
    kind: "desktop",
    platform: "win32",
  };
  const memberId = randomUUID(),
    outsiderId = randomUUID();
  const addUser = (id, name) =>
    db
      .prepare("INSERT INTO users VALUES (?,?,?,?,?)")
      .run(id, name, "fixture", "member", new Date().toISOString());
  addUser(memberId, "访客");
  addUser(outsiderId, "同事");
  const add = (id, c = channelId) =>
    db.prepare("INSERT INTO channel_members VALUES(?,?)").run(c, id);
  add(memberId);
  const extra = (kind = "group") => {
    const id = randomUUID();
    db.prepare("INSERT INTO channels VALUES(?,?,?,?)").run(
      id,
      "会话",
      kind,
      new Date().toISOString(),
    );
    add(f.user.id, id);
    add(memberId, id);
    return id;
  };
  function client(userId = f.user.id) {
    const cookie = randomUUID();
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      createHash("sha256").update(cookie).digest("hex"),
      userId,
      Date.now() + 172800000,
    );
    return (path, body) =>
      f.owner(path, "POST", body, undefined, {
        Cookie: "tb_session=" + cookie,
      });
  }
  const viewer =
    (call) =>
    (action, b = {}) =>
      call("/desk-view/" + action, b);
  const host =
    (call) =>
    (action, b = {}) =>
      call("/computer/desk-view/" + action, b);
  const pcCall = client();
  const pc = host(pcCall),
    ownerCall = client(),
    phone = viewer(ownerCall);
  const guestCall = client(memberId),
    guest = viewer(guestCall);
  const stranger = viewer(client(outsiderId));
  const ownerTarget = { channelId, installationId };
  const poll = () => pc("poll", { installationId });
  const register = async () => {
    await ok(pcCall("/client-devices", pcInfo));
    assert.deepEqual(await ok(poll()), { pending: false });
  };
  const invite = (minutes = 10, data = {}) =>
    phone("invite", { ...ownerTarget, memberId, minutes, ...data });
  const connect = () => phone("connect", ownerTarget);
  const grant = async () => {
    const { id: grantId, code } = await ok(invite(1));
    const { viewer } = await ok(guest("redeem", { channelId, code }));
    const { host } = await ok(poll());
    return { viewer, host, grantId };
  };
  const advance = (ms) => t.mock.timers.setTime(Date.now() + ms);
  return {
    f,
    db,
    installationId,
    channelId,
    memberId,
    outsiderId,
    add,
    extra,
    client,
    viewer,
    host,
    pcInfo,
    pcCall,
    ownerCall,
    guestCall,
    pc,
    phone,
    guest,
    stranger,
    ownerTarget,
    register,
    poll,
    invite,
    connect,
    grant,
    advance,
  };
}

test("desk access binds the registered desktop login and skips agent, workspace and pairing requirements", async (t) => {
  const {
    f,
    ownerTarget,
    pcInfo,
    pcCall,
    pc,
    phone,
    guest,
    stranger,
    ownerCall,
    channelId,
    installationId,
    memberId,
    extra,
    poll,
    connect,
    viewer,
    host,
    client,
  } = await fixture(t);
  const options = () => ok(phone("options", { channelId }));
  await denied(f.client()("/desk-view/options", "POST", { channelId }), 401);
  await denied(stranger("options", { channelId }), 403);
  await denied(poll(), 403);
  await denied(connect(), 409);
  await ok(pcCall("/client-devices", pcInfo));
  assert.deepEqual(await options(), {
    group: true,
    members: [{ id: memberId, name: "访客" }],
    computers: [{ installationId, name: pcInfo.name, online: false }],
    grants: [],
    received: [],
  });
  await denied(connect(), 409);
  await denied(host(ownerCall)("poll", { installationId }), 403);
  assert.deepEqual(await ok(poll()), { pending: false });
  assert.equal((await options()).computers[0].online, true);
  assert.deepEqual((await ok(guest("options", { channelId }))).computers, []);
  await denied(guest("connect", ownerTarget), 409);
  await denied(viewer(pcCall)("connect", ownerTarget), 403);
  const dm = extra("direct");
  const dmOptions = await ok(phone("options", { channelId: dm }));
  assert.equal(dmOptions.group, false);
  assert.deepEqual(dmOptions.members, []);
  const {
    viewer: id,
    remainingMs,
    canTap,
  } = await ok(phone("connect", { installationId, channelId: dm }));
  assert.equal(remainingMs, 172800000);
  assert.equal(canTap, true);
  await denied(connect(), 409);
  const frame = () => phone("frame", { viewer: id });
  const first = await ok(frame());
  assert.equal(first.seq, 0);
  assert.equal(first.image, "");
  assert.equal(first.tapReady, false);
  await denied(phone("tap", { viewer: id, seq: 0, x: 0.5, y: 0.5 }), 409);
  const claimed = await ok(poll());
  assert.equal(claimed.guest, false);
  assert.equal(claimed.allowTap, true);
  assert.equal(claimed.viewerName, f.user.name);
  assert.equal(claimed.pending, true);
  assert.deepEqual(await ok(poll()), { pending: false });
  await denied(host(ownerCall)("publish", { host: claimed.host, image }), 410);
  await denied(viewer(client())("frame", { viewer: id }), 410);
  await denied(guest("frame", { viewer: id }), 410);
  await ok(pc("publish", { host: claimed.host, allowTap: false }));
  await ok(
    pc("publish", {
      host: claimed.host,
      allowTap: true,
      image,
      tapReady: true,
    }),
  );
  const readOnly = await ok(frame());
  assert.equal(readOnly.image, image);
  assert.equal(readOnly.canTap, false);
  await denied(phone("tap", { viewer: id, seq: 1, x: 0.5, y: 0.5 }), 403);
  await ok(phone("stop", { viewer: id }));
  await denied(pc("publish", { host: claimed.host }), 410);
  await denied(frame(), 410);
  const pending = await ok(connect());
  await ok(phone("stop", { viewer: pending.viewer }));
  assert.deepEqual(await ok(poll()), { pending: false });
});

test("sharing is scoped to one group, one human and one redeeming session with explicit host stop", async (t) => {
  const {
    phone,
    guest,
    stranger,
    viewer,
    client,
    memberId,
    outsiderId,
    channelId,
    installationId,
    add,
    extra,
    connect,
    register,
    poll,
    pc,
    invite,
    f,
  } = await fixture(t);
  const second = extra(),
    dm = extra("direct");
  await register();
  for (const minutes of [0, 1.1, 1441, "12", null])
    await denied(invite(minutes), 400);
  for (const target of [f.user.id, "agent-codex", outsiderId])
    await denied(invite(1, { memberId: target }), 403);
  await denied(invite(1, { channelId: dm }), 403);
  add(outsiderId);
  const { id: grantId, code, expires, remainingMs } = await ok(invite(1440));
  assert.match(code, /^\d{4}$/);
  assert.equal(remainingMs, 86400000);
  assert.equal(expires, Date.now() + remainingMs);
  const reconnect = { channelId, grantId };
  const options = (user) => ok(user("options", { channelId }));
  assert.deepEqual((await options(phone)).grants, [
    {
      id: grantId,
      memberId,
      installationId,
      expires,
      remainingMs,
      active: false,
    },
  ]);
  assert.deepEqual((await options(guest)).received, []);
  await denied(guest("connect", reconnect), 403);
  await denied(guest("redeem", { channelId: second, code }), 403);
  await denied(stranger("redeem", { channelId, code }), 403);
  await denied(guest("redeem", { channelId, code: Number(code) }), 403);
  const self = await ok(connect());
  await denied(guest("redeem", { channelId, code }), 409);
  await ok(phone("stop", { viewer: self.viewer }));
  const a = await ok(guest("redeem", { channelId, code }));
  assert.equal(a.remainingMs, remainingMs);
  assert.equal(a.canTap, true);
  assert.equal((await options(phone)).grants[0].active, true);
  assert.deepEqual((await options(guest)).received, [
    { id: grantId, remainingMs, name: "书房电脑" },
  ]);
  const otherSession = viewer(client(memberId));
  assert.deepEqual((await options(otherSession)).received, []);
  await denied(guest("redeem", { channelId, code }), 403);
  await denied(guest("revoke", reconnect), 403);
  await denied(phone("revoke", { channelId: second, grantId }), 403);
  await denied(connect(), 409);
  const claimed = await ok(poll());
  assert.equal(claimed.guest, true);
  assert.equal(claimed.viewerName, "访客");
  await ok(pc("publish", { host: claimed.host, image, tapReady: true }));
  await denied(phone("frame", { viewer: a.viewer }), 410);
  await denied(otherSession("frame", { viewer: a.viewer }), 410);
  await ok(guest("stop", { viewer: a.viewer }));
  await denied(otherSession("connect", reconnect), 403);
  await denied(guest("connect", { ...reconnect, channelId: second }), 403);
  await denied(guest("connect", { ...reconnect, installationId }), 403);
  const b = await ok(guest("connect", reconnect));
  assert.notEqual(a.viewer, b.viewer);
  assert.equal((await ok(guest("frame", { viewer: b.viewer }))).image, "");
  const { host } = await ok(poll());
  await denied(pc("stop", { host: claimed.host }), 410);
  await ok(pc("stop", { host }));
  await denied(guest("frame", { viewer: b.viewer }), 410);
  await denied(guest("connect", reconnect), 403);
  assert.deepEqual((await options(phone)).grants, []);
  assert.deepEqual((await options(guest)).received, []);
});

test("same-named PCs have isolated claims, viewer frames and one-time tap permits", async (t) => {
  const {
    register,
    grant,
    channelId,
    phone,
    guest,
    pc,
    pcInfo,
    host,
    client,
    poll,
    advance,
  } = await fixture(t);
  await register();
  const otherId = randomUUID(),
    otherCall = client(),
    otherPC = host(otherCall);
  await ok(otherCall("/client-devices", { ...pcInfo, id: otherId }));
  const otherPoll = () => otherPC("poll", { installationId: otherId });
  await ok(otherPoll());
  const { computers } = await ok(phone("options", { channelId }));
  assert.equal(computers.length, 2);
  assert.notEqual(computers[0].name, computers[1].name);
  const sharing = await grant();
  const self = await ok(
    phone("connect", { channelId, installationId: otherId }),
  );
  assert.deepEqual(await ok(poll()), { pending: false });
  const claims = await Promise.all([ok(otherPoll()), ok(otherPoll())]);
  assert.equal(claims.filter((c) => c.pending).length, 1);
  const own = claims.find((c) => c.pending);
  assert.equal(own.guest, false);
  await denied(pc("publish", { host: own.host, image }), 410);
  await denied(otherPC("publish", { host: sharing.host, image }), 410);
  await ok(pc("publish", { host: sharing.host, image, tapReady: true }));
  assert.equal((await ok(phone("frame", { viewer: self.viewer }))).image, "");
  const { seq } = await ok(guest("frame", { viewer: sharing.viewer }));
  await ok(guest("tap", { viewer: sharing.viewer, seq, x: 0.2, y: 0.7 }));
  const { tap } = await ok(pc("publish", { host: sharing.host }));
  const { ticket } = tap;
  await denied(otherPC("permit", { host: own.host, ticket }), 409);
  assert.equal(
    (await ok(pc("permit", { host: sharing.host, ticket }))).ok,
    true,
  );
  await denied(pc("permit", { host: sharing.host, ticket }), 409);
  await ok(
    pc("publish", {
      host: sharing.host,
      ticket,
      tapSeq: seq,
      tapResult: "done",
    }),
  );
  assert.equal(
    (await ok(guest("frame", { viewer: sharing.viewer }))).tapResult,
    "done",
  );
  advance(5000);
  await ok(phone("frame", { viewer: self.viewer }));
  advance(5001);
  await denied(guest("frame", { viewer: sharing.viewer }), 410);
  await ok(poll());
  await ok(guest("connect", { channelId, grantId: sharing.grantId }));
  assert.equal((await ok(poll())).guest, true);
  await ok(otherPC("publish", { host: own.host, image }));
  await ok(phone("frame", { viewer: self.viewer }));
});

test("desk access revocation invalidates unconfirmed tap tickets and all endpoints immediately", async (t) => {
  const { register, grant, phone, guest, pc, channelId } = await fixture(t);
  await register();
  const { grantId, viewer, host } = await grant();
  await ok(pc("publish", { host, image, tapReady: true }));
  const { seq, tapReady } = await ok(guest("frame", { viewer }));
  assert.equal(tapReady, true);
  await ok(guest("tap", { viewer, seq, x: 0.5, y: 0.5 }));
  const { tap } = await ok(pc("publish", { host }));
  assert.equal(tap.seq, seq);
  await ok(phone("revoke", { channelId, grantId }));
  await denied(pc("permit", { host, ticket: tap.ticket }), 410);
  await denied(pc("publish", { host, image }), 410);
  await denied(guest("frame", { viewer }), 410);
  await denied(guest("connect", { channelId, grantId }), 403);
});

test("invitations resist guessing across logins and cannot be revived after five wrong codes", async (t) => {
  const {
    register,
    invite,
    guest,
    phone,
    viewer,
    client,
    memberId,
    channelId,
    poll,
    advance,
  } = await fixture(t);
  await register();
  const { code } = await ok(invite());
  const wrong = code === "0000" ? "0001" : "0000";
  for (let i = 0; i < 5; i++)
    await denied(guest("redeem", { channelId, code: wrong }), 403);
  const other = viewer(client(memberId));
  await denied(other("redeem", { channelId, code }), 429);
  assert.deepEqual((await ok(phone("options", { channelId }))).grants, []);
  for (let i = 0; i < 6; i++) {
    advance(10000);
    await ok(poll());
  }
  await denied(guest("redeem", { channelId, code }), 403);
});

test("handshake timeout, offline gap and grant deadlines fail closed with server time", async (t) => {
  const {
    register,
    invite,
    grant,
    phone,
    guest,
    connect,
    pc,
    poll,
    channelId,
    advance,
  } = await fixture(t);
  await register();
  const self = await ok(connect());
  const { host } = await ok(poll());
  advance(9000);
  await ok(pc("publish", { host }));
  await ok(phone("frame", { viewer: self.viewer }));
  advance(6000);
  await denied(pc("publish", { host, image }), 410);
  await denied(phone("frame", { viewer: self.viewer }), 410);
  const pending = await ok(invite());
  advance(15000);
  assert.deepEqual(await ok(poll()), { pending: false });
  await denied(guest("redeem", { channelId, code: pending.code }), 403);
  const live = await grant();
  for (let i = 0; i < 6; i++) {
    await ok(pc("publish", { host: live.host, image }));
    await ok(guest("frame", { viewer: live.viewer }));
    advance(10000);
  }
  await denied(guest("frame", { viewer: live.viewer }), 410);
  await denied(pc("publish", { host: live.host, image }), 410);
  await denied(guest("connect", { channelId, grantId: live.grantId }), 403);
});

for (const end of [
  "membership",
  "dissolve",
  "rebind",
  "account switch",
  "device revoked",
  "pc logout",
  "viewer logout",
  "issuer logout",
]) {
  test("desk access ends immediately on " + end, async (t) => {
    const {
      register,
      grant,
      phone,
      pc,
      guest,
      client,
      pcInfo,
      pcCall,
      guestCall,
      ownerCall,
      channelId,
      memberId,
      db,
      f,
      add,
    } = await fixture(t);
    await register();
    const { viewer, host, grantId } = await grant();
    await ok(pc("publish", { host, image, tapReady: true }));
    if (end === "membership") {
      await ok(
        f.owner("/channels/" + channelId + "/members", "POST", {
          remove: [memberId],
          add: [],
        }),
      );
      add(memberId);
    } else if (end === "dissolve") {
      db.prepare(
        "UPDATE channel_settings SET dissolved=1 WHERE channel_id=?",
      ).run(channelId);
    } else if (end === "rebind") {
      await ok(client()("/client-devices", pcInfo));
    } else if (end === "account switch") {
      await ok(guestCall("/client-devices", pcInfo));
      await ok(
        guestCall("/computer/desk-view/poll", { installationId: pcInfo.id }),
      );
    } else if (end === "device revoked") {
      const deviceId =
        "desktop-" +
        createHash("sha256")
          .update(f.user.id + ":" + pcInfo.id)
          .digest("hex")
          .slice(0, 40);
      db.prepare(
        "INSERT INTO devices(id,user_id,name,platform,release,token_hash,last_seen,capabilities) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        deviceId,
        f.user.id,
        pcInfo.name,
        pcInfo.platform,
        "fixture",
        randomUUID(),
        Date.now(),
        "{}",
      );
      await ok(f.owner("/devices/" + deviceId, "DELETE"));
    } else {
      const session =
        end === "pc logout"
          ? pcCall
          : end === "viewer logout"
            ? guestCall
            : ownerCall;
      await ok(session("/logout", {}));
    }
    await denied(
      guest("frame", { viewer }),
      end === "viewer logout" ? 401 : 410,
    );
    await denied(
      pc("publish", { host, image }),
      end === "pc logout" ? 401 : 410,
    );
    await denied(
      guest("connect", { channelId, grantId }),
      end === "viewer logout" ? 401 : 403,
    );
    if (!["issuer logout", "dissolve"].includes(end))
      assert.deepEqual((await ok(phone("options", { channelId }))).grants, []);
  });
}

test("Only a same-account viewer may send one text value on a fresh opted-in frame",async t=>{
  const f=await fixture(t); await f.register();
  const {viewer}=await ok(f.connect()),{host}=await ok(f.poll());
  const publish=()=>ok(f.pc("publish",{host,image,tapReady:true,textInput:true}));
  const frame=()=>ok(f.phone("frame",{viewer}));
  const send=text=>f.phone("tap",{viewer,seq:1,x:.4,y:.5,text});
  await publish();assert.equal((await frame()).textInput,true);
  for (const bad of [false,null,0,"","  ","a\nb","a\u202eb","x".repeat(161)]) await denied(send(bad),400);
  const text="仅一次 test";
  await ok(send(text));await denied(send(text),409);
  const {tap}=await publish();assert.equal(tap.text,text);
  assert.equal((await publish()).tap,undefined);
  assert.equal(JSON.stringify(await frame()).includes(text),false);
  await ok(f.phone("stop",{viewer}));
  await denied(f.pc("permit",{host,ticket:tap.ticket}),410);
});
test("A group permission or old computer cannot enable text by adding a request field",async t=>{
  const f=await fixture(t); await f.register();
  for(const guest of [false,true]){
    const {host,viewer}=guest?await f.grant():{...await ok(f.connect()),...await ok(f.poll())};
    const call=guest?f.guest:f.phone;
    await ok(f.pc("publish",{host,image,tapReady:true,textInput:guest}));
    assert.equal((await ok(call("frame",{viewer}))).textInput,undefined);
    await denied(call("tap",{viewer,seq:1,x:.5,y:.5,text:"test"}),403);
    await ok(call("stop",{viewer}));
  }
});

test("Direct owner gestures are bounded, consumed once and cannot be upgraded by guests or older hosts",async t=>{
  const f=await fixture(t); await f.register();
  const {viewer}=await ok(f.connect()),{host}=await ok(f.poll());
  const frame=()=>ok(f.phone("frame",{viewer}));
  const pub=()=>ok(f.pc("publish",{host,image,tapReady:true,ownerPointer:true}));
  const send=(seq,pointer,extra={})=>f.phone("tap",{viewer,seq,x:.4,y:.5,pointer,...extra});
  await pub(); const start=await frame();assert.equal(start.ownerPointer,true);
  for(const payload of [{kind:"drag",x:1,y:.3},{kind:"drag",x:.4,y:.5},{kind:"down"},{kind:"move",extra:true},
    {kind:"wheel",steps:0},{kind:"wheel",steps:-7},{kind:"wheel",steps:1.5},[],null,{kind:"key"}])
    await denied(send(start.seq,payload),400);
  await denied(send(start.seq,{kind:"move"},{text:"x"}),400);
  for(const pointer of [{kind:"move"},{kind:"click"},{kind:"drag",x:.7,y:.6},{kind:"wheel",steps:-3}]){
    const shown=await frame();await ok(send(shown.seq,pointer));
    await denied(send(shown.seq,pointer),409);
    const {tap}=await pub();assert.deepEqual(tap.pointer,pointer);
    assert.ok((await ok(f.pc("permit",{host,ticket:tap.ticket}))).ok);
    await denied(f.pc("permit",{host,ticket:tap.ticket}),409);
    await ok(f.pc("publish",{host,tapSeq:tap.seq,tapResult:"done",ticket:tap.ticket}));
    await pub();
  }
  await ok(f.phone("stop",{viewer}));
  for(const guest of [true,false]){
    const s=guest?await f.grant():{...await ok(f.connect()),...await ok(f.poll())};
    const request=guest?f.guest:f.phone;
    await ok(f.pc("publish",{host:s.host,image,tapReady:true,ownerPointer:guest}));
    const data=await ok(request("frame",{viewer:s.viewer}));
    assert.equal(data.ownerPointer,undefined);
    await denied(request("tap",{viewer:s.viewer,seq:data.seq,x:.4,y:.5,pointer:{kind:"click"}}),403);
    await ok(request("stop",{viewer:s.viewer}));
  }
});

test("Direct desktop transport reuses pixels, protects keyboard focus and supports right and double clicks",async t=>{
  const f=await fixture(t); await f.register();
  const {viewer}=await ok(f.connect()),{host}=await ok(f.poll());
  const pub=b=>ok(f.pc('publish',{host,tapReady:true,...b}));
  const read=b=>ok(f.phone('frame',{viewer,...b}));
  assert.ok((await pub({image,textInput:true,ownerPointer:true,directTouch:true})).directTouch);
  const a=await read({});assert.equal(a.image,image);assert.equal(a.imageSeq,1);
  for(let n=1;n<9;n++)await pub({repeat:n});
  const b=await read({imageSeq:1});assert.equal(b.image,"");assert.equal(b.seq,9);
  assert.equal((await read({imageSeq:2})).image,image);
  await denied(f.pc('publish',{host,repeat:7}),409);
  const send=(seq,body)=>f.phone('tap',{viewer,seq,x:.4,y:.5,...body});
  await denied(send(a.seq,{text:"x",focusSeq:a.seq}),400);
  let seq=a.seq;
  for(const kind of ['click','focused','right','double']){
    if(kind==='focused'){
      await denied(send(seq,{text:"x",focusSeq:a.seq,x:.5}),400);
      await ok(send(seq,{text:"x",focusSeq:a.seq}));
    }else await ok(send(seq,{pointer:{kind}}));
    const {tap}=await pub({image});assert.equal(tap.seq,seq);
    if(kind==='focused')assert.equal(tap.focused,true);
    else assert.equal(tap.pointer.kind,kind);
    await ok(f.pc('permit',{host,ticket:tap.ticket}));
    await pub({ticket:tap.ticket,tapSeq:seq,tapResult:'done',editable:true});
    await pub({image});const reply=await read({});
    assert.equal(!!reply.editable,kind==='click');seq=reply.seq;
  }
});

test("Preview cannot send input, full screen edits only an acknowledged field, and leaving invalidates a queued gesture",async t=>{
  const f=await fixture(t); await f.register();
  const {viewer,preview}=await ok(f.phone('connect',{...f.ownerTarget,preview:true}));assert.ok(preview);
  const {host}=await ok(f.poll());
  const pub=x=>ok(f.pc('publish',{host,tapReady:true,...x}));
  const read=(stage,control)=>ok(f.phone('frame',{viewer,stage,control}));
  const send=(seq,b)=>f.phone('tap',{viewer,seq,x:.4,y:.5,...b});
  const click={pointer:{kind:'click'}};
  await pub({image,textInput:true,ownerPointer:true,directTouch:true,liveEdit:true});
  assert.equal((await read(0,false)).tapReady,false);
  await denied(send(1,click),403);await read(1,true);await pub({image});
  let shown=await read(1,true);assert.ok(shown.tapReady&&shown.liveEdit);
  await denied(send(shown.seq,{text:'arbitrary'}),403);
  let focusSeq;
  for(const value of [undefined,"你","你好","你","你\n好","","abc"]){
    await ok(send(shown.seq,value===undefined?click:{text:value,focusSeq}));
    const {tap}=await pub({});assert.equal(tap.text,value);
    assert.ok((await ok(f.pc('permit',{host,ticket:tap.ticket}))).ok);
    await pub({ticket:tap.ticket,tapSeq:tap.seq,tapResult:'done',editable:true,image});
    focusSeq=tap.seq;shown=await read(1,true);assert.ok(shown.editable);
  }
  await ok(send(shown.seq,click));const {tap}=await pub({});
  assert.equal((await read(2,false)).tapReady,false);
  assert.equal((await ok(f.pc('permit',{host,ticket:tap.ticket}))).ok,false);
  await pub({ticket:tap.ticket,tapSeq:tap.seq,tapResult:'blocked',image});
  await denied(send(shown.seq,click),403);
  await denied(f.phone('frame',{viewer,stage:1,control:true}),409);
});

test("Adaptive transport does not grant input to an administrator session",async t=>{
  const f=await fixture(t); await f.register();
  const {viewer}=await ok(f.phone('connect',{...f.ownerTarget,preview:true}));
  const {host}=await ok(f.poll());
  const state=await ok(f.pc('publish',{host,allowTap:false,viewReason:"session",adaptive:true,image}));
  assert.equal(state.adaptive,true);assert.equal(state.expanded,false);
  const read=()=>ok(f.phone('frame',{viewer,stage:1,control:true,imageSeq:1}));
  assert.equal((await read()).viewReason,"session");
  assert.equal((await ok(f.pc('publish',{host,repeat:1,tapReady:true}))).expanded,true);
  const next=await read();
  assert.equal(next.image,"");assert.equal(next.imageSeq,1);assert.equal(next.seq,2);
  assert.equal(next.tapReady,false);assert.equal(next.canTap,false);
  await denied(f.phone('tap',{viewer,seq:2,x:.4,y:.5,pointer:{kind:"click"}}),403);
});
test("A protected foreground is distinct from a busy frame and recovers on a fresh frame",async t=>{
  const f=await fixture(t); await f.register();
  const {viewer}=await ok(f.phone('connect',{...f.ownerTarget,preview:true}));
  const {host}=await ok(f.poll());
  const pub=x=>ok(f.pc('publish',{host,...x}));
  const read=()=>ok(f.phone('frame',{viewer,stage:1,control:true}));
  await pub({adaptive:true,image,ownerPointer:true,directTouch:true,tapReady:true});
  assert.equal((await read()).viewReason,'waiting');
  await pub({repeat:1,tapReady:false});
  assert.equal((await read()).viewReason,'window');
  await pub({repeat:2,tapReady:true});
  const ready=await read();assert.equal(ready.viewReason,undefined);assert.equal(ready.tapReady,true);
});
