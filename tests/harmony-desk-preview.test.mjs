import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript-ast";
import vm from "node:vm";
import { createDeskView } from "../server/desk-view.mjs";

const root = "harmony/entry/src/main/";
const source = await readFile(root + "ets/components/DeskPreview.ets", "utf8");
const logic = source.slice(0, source.indexOf("  @Builder"))
  .replace("@Component", "").replace("export struct", "export class")
  .replaceAll("@State ", "") + "}";
const compiled = ts.transpileModule(logic, {
  fileName: "DeskPreview.ts",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const jpeg = Buffer.from([255, 216, 255, 217]).toString("base64");
const frame = { image: jpeg, seq: 1 };
const plain = (v) => JSON.parse(JSON.stringify(v));

async function preview({origin='https://example.test', group=false, computers=[{installationId:'pc',name:'Work',online:true}],members=[]}={}) {
  const timers = new Map(), calls = [], released = [], frames = [];
  let id = 0, pixels = 0;
  const f = {
    timers, calls, released, frames,
    info: { width: 1100, height: 800 }, active: true,
    options: { group, computers, members, grants: [], received: [] },
    connect: () => ({ viewer: "temporary-ticket", remainingMs: group ? 60000 : 7200000 }),
    invite: (body) => {
      const remainingMs=body.minutes*60000,expires=Date.now()+remainingMs;
      f.options.grants=[{...body,id:"grant",remainingMs,expires,active:false}];
      return {id:"grant",code:"0012",remainingMs,expires};
    },
    tap: () => ({ ok: true }),
    frame: () => frames.shift() || { image: "", seq: 0 },
    decode: async () => {
      const pix = { id: ++pixels, async release() { released.push(this.id); } };
      return pix;
    },
    async fire(ms) {
      const task = [...timers].find(([, t]) => t.ms === ms);
      assert.ok(task, "No timer for " + ms);
      timers.delete(task[0]);
      task[1].fn();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
  const exports = {};
  const deps = {
    "@kit.ArkUI": {window:{Orientation:{UNSPECIFIED:0}}},
    "@kit.ArkTS": { util: { Base64Helper: class {
      async decode(v) { return Uint8Array.from(Buffer.from(v, "base64")); }
    } } },
    "@kit.ImageKit": { image: { createImageSource() {
      return { async getImageInfo() { return { size: f.info }; },
        async createPixelMap() { return f.decode(); }, async release() {} };
    } } },
  };
  vm.runInNewContext(compiled.outputText, {
    exports, Error, Uint8Array, ArrayBuffer,
    SourceType: { TouchScreen: "screen" },
    TouchType: { Down: "down", Up: "up", Move: "move", Cancel: "cancel" },
    setTimeout(fn, ms) { timers.set(++id, { fn, ms }); return id; },
    clearTimeout(key) { timers.delete(key); },
    require(key) { assert.ok(Object.hasOwn(deps, key), key); return deps[key]; },
  }, { filename: "DeskPreview.ets", timeout: 1000 });
  const ui = f.ui = new exports.NativeDeskPreview();
  f.deskPoint = exports.deskPoint;
  ui.getUIContext = () => ({ showAlertDialog(c) { f.dialog = c; } });
  ui.api = {
    origin, userId: "owner",
    async json(path, method, body) {
      calls.push({ path, method, body: plain(body) });
      if (path === "/desk-view/options") return plain(f.options);
      if (path === "/desk-view/connect" || path === "/desk-view/redeem") return f.connect();
      if (path === "/desk-view/invite") return f.invite(body);
      if (path === "/desk-view/revoke") { f.options.grants=[];return {ok:true}; }
      if (path === "/desk-view/frame") return f.frame();
      if (path === "/desk-view/tap") return f.tap();
      if (path === "/desk-view/stop") return { ok: true };
      throw new Error("Unexpected request");
    },
  };
  ui.channelId = "chat";
  ui.group=group;
  ui.current = () => f.active;
  ui.aboutToAppear();
  await settle();
  return f;
}

test("Harmony lists computers without requiring a project and connects only an online one on the same HTTPS account", async () => {
  for (const update of [
    (ui) => { ui.options.computers[0].online = false; },
    (ui) => { ui.options.computers[0].installationId = "other"; },
    (ui) => { ui.api.origin = "http://192.168.1.5"; },
    (ui) => { ui.api.userId = "guest"; },
    (ui) => { ui.current = () => false; },
  ]) {
    const { ui, calls } = await preview();
    update(ui); await ui.connect("pc");
    assert.deepEqual(calls.map(r => r.path), ["/desk-view/options"]);
  }
  const insecure = await preview({ origin: "http://example.test" });
  assert.equal(insecure.calls.length, 0);
  const f = await preview();
  await f.ui.connect("pc");
  assert.equal(f.ui.code, "");
  assert.equal(f.ui.state, "waiting");
  assert.deepEqual(f.calls, [
    { path: "/desk-view/options", method: "POST", body: {channelId:"chat"} },
    { path: "/desk-view/connect", method: "POST", body: {channelId:"chat",installationId:"pc"} },
    { path: "/desk-view/frame", method: "POST", body: { viewer: "temporary-ticket" } },
  ]);
  assert.equal(f.ui.pixels, undefined);
  assert.equal(f.ui.tapping, false);
  await f.fire(1000);
  assert.equal(f.ui.state, "waiting");
  await f.fire(16000);
  assert.equal(f.ui.state, "entry");
  assert.equal(f.ui.pixels, undefined);
  assert.equal(f.ui.viewer, "");
  assert.equal(f.timers.size, 0);
});

test("Harmony group member uses a four-digit code without any device and reconnects only to listed grants", async () => {
  const grant = {id:"received",name:"Shared computer",remainingMs:45000};
  const f = await preview({group:true,computers:[]});
  for (const code of ["1","123","12345","＋123","abcd","0000 "]) {
    f.ui.code = code;
    await f.ui.redeem();
  }
  await f.ui.resume("bad");
  assert.equal(f.calls.length, 1);
  f.ui.code = "0007";
  f.frames.push(writable);
  await f.ui.redeem();
  assert.equal(f.ui.code, "");
  assert.equal(f.ui.tapping, true);
  assert.deepEqual(f.calls[1], {path:"/desk-view/redeem",method:"POST",body:{channelId:"chat",code:"0007"}});
  f.options.received = [grant];
  f.ui.disconnect();
  await settle();
  assert.equal(f.ui.pixels, undefined);
  assert.equal(f.ui.viewer, "");
  await f.ui.resume("received");
  assert.deepEqual(f.calls.at(-2), {path:"/desk-view/connect",method:"POST",body:{channelId:"chat",grantId:"received"}});
  f.ui.control.stop();
  assert.equal(f.timers.size,0);

  const dm = await preview();
  dm.ui.code = "0007";
  await dm.ui.redeem();
  await dm.ui.invite();
  await dm.ui.resume("received");
  assert.equal(dm.calls.length, 1);
});

test("Harmony group owner chooses an online computer, a person and 1–1440 minutes; grants can be revoked", async () => {
  const members=[{id:"owner",name:"Owner"},{id:"friend",name:"Member"}];
  const computers=[{installationId:"pc",name:"Work",online:true},{installationId:"home",name:"Home",online:true}];
  for (const minutes of ["1","73","1440"]) {
    const f=await preview({group:true,members,computers});
    assert.equal(f.ui.installationId,"");
    f.ui.installationId="home";
    for (const id of ["owner","unknown",""]) {
      f.ui.memberId=id;
      await f.ui.invite();
    }
    f.ui.memberId="friend";
    for(const invalid of ["","0","-2","1.5","1441","1e3"," 5"]) {
      f.ui.minutes=invalid;
      await f.ui.invite();
    }
    assert.equal(f.calls.length,1);
    f.ui.minutes=minutes;
    await f.ui.invite();
    assert.deepEqual(f.calls[1],{path:"/desk-view/invite",method:"POST",body:{channelId:"chat",installationId:"home",memberId:"friend",minutes:Number(minutes)}});
    assert.equal(f.ui.invitation.code,"0012");
    assert.equal(f.ui.options.grants[0].active,false);
    await f.ui.revoke("unknown");
    assert.equal(f.calls.length,3);
    await f.ui.revoke("grant");
    assert.deepEqual(f.calls[3],{path:"/desk-view/revoke",method:"POST",body:{channelId:"chat",grantId:"grant"}});
    assert.equal(f.ui.invitation,undefined);
    assert.equal(f.ui.options.grants.length,0);
    assert.equal(f.timers.size,0);
  }
});

test("Harmony clears one-time codes on redemption, expiry, background and stale responses", async () => {
  for(const action of ["redeemed","expired","background","late"]){
    const f=await preview({group:true,members:[{id:"friend",name:"Member"}]});
    let finish;
    f.ui.memberId="friend";
    if(action==="late"){
      f.invite=()=>new Promise(resolve=>{finish=resolve;});
      const pending=f.ui.invite();
      f.ui.control.stop();
      finish({id:"grant",code:"0012",remainingMs:60000});
      await pending;
    }else{
      await f.ui.invite();
      assert.equal(f.ui.invitation.code,"0012");
      if(action==="redeemed"){
        f.options.grants[0].active=true;
        await f.fire(5000);
      }else if(action==="expired")await f.fire(f.timers.get(f.ui.codeTimer).ms);
      else f.ui.control.stop();
    }
    assert.equal(f.ui.invitation,undefined);
    f.ui.aboutToDisappear();
    assert.equal(f.timers.size,0);
  }
});

test("Harmony entry points are independent of project permissions, and old pairing instructions are gone", async ()=>{
  const index = await readFile(root+"ets/pages/Index.ets","utf8");
  const sessions = await readFile(root+"ets/components/WorkSessions.ets","utf8");
  const access = index.slice(index.indexOf("  private hasDeskEntry"),index.indexOf("  private tapParticipant"));
  assert.match(access,/chat\.kind==='group'\|\|/);
  assert.match(access,/this\.desk===this\.channelId/);
  assert.doesNotMatch(access,/workspaceId|targetReady|executionTargets|canPreviewDesk|reloadTargets/);
  assert.ok((index.match(/this\.previewDesk\(\)/g)||[]).length>=3);
  assert.match(sessions,/this\.onPreview\(\)/);
  assert.doesNotMatch(source+sessions,/配对码|配对手机|每次需电脑配对|\/desk-view\/join|8-digit|最长 5 分钟/);
  assert.match(source,/4 位授权码/);
  assert.match(source,/授权码不会发到群里/);
  assert.match(source,/1–1440/);
});

test("Harmony preview drops duplicate frames and releases images on background, expiry, timeout or explicit stop", async () => {
  for (const action of ["background", "expired", "timeout", "exit", "limit"]) {
    const f = await preview();
    f.frames.push(frame, frame, { ...frame, seq: 2 });
    await f.ui.connect("pc");
    assert.equal(f.ui.pixels.id, 1);
    await f.fire(1000); assert.equal(f.ui.pixels.id, 1);
    await f.fire(1000); assert.equal(f.ui.pixels.id, 2);
    assert.deepEqual(f.released, [1]);
    if (action === "expired") {
      f.frame = () => { throw Object.assign(new Error("expired"), { status: 410 }); };
      await f.fire(1000);
    } else if (action === "timeout") await f.fire(10000);
    else if (action === "limit") await f.fire(f.timers.get(f.ui.expiration).ms);
    else if (action === "background") { f.active = false; f.ui.control.stop(); }
    else f.ui.aboutToDisappear();
    f.ui.aboutToDisappear();
    assert.deepEqual(f.released, [1, 2]);
    assert.equal(f.ui.pixels, undefined);
    assert.equal(f.ui.viewer, "");
    assert.equal(f.timers.size, 0);
    assert.equal(f.calls.filter((row) => row.path === "/desk-view/stop").length, 1);
    assert.equal(f.calls.every((row) => row.method === "POST"), true);
  }
});

test("Harmony preview rejects late joins and pixels when the user leaves or changes accounts", async () => {
  let finish;
  const f = await preview();
  f.connect = () => new Promise((resolve) => { finish = resolve; });
  const joining = f.ui.connect("pc");
  f.ui.control.stop(); finish({ viewer: "late" }); await joining;
  assert.deepEqual(f.calls.map((row) => row.path), ["/desk-view/options", "/desk-view/connect", "/desk-view/stop"]);
  assert.equal(f.ui.viewer, "");
  for (const changeAccount of [true, false]) {
    const g = await preview();
    g.frames.push(frame);
    g.decode = () => new Promise((resolve) => { finish = resolve; });
    const loading = g.ui.connect("pc");
    await new Promise((resolve) => setImmediate(resolve));
    if (changeAccount) g.ui.api.userId = "someone-else";
    else g.ui.aboutToDisappear();
    finish({ async release() { g.released.push("late"); } });
    await loading;
    assert.deepEqual(g.released, ["late"]);
    assert.equal(g.ui.pixels, undefined);
    assert.equal(g.timers.size, 0);
    assert.equal(g.calls.some((row) => row.path === "/desk-view/stop"), !changeAccount);
  }
});

test("Harmony preview validates JPEG format and dimensions without disk, chat, upload or clipboard access", async () => {
  for (const bad of ["format", "size", "sequence"]) {
    const f = await preview();
    f.frames.push({ image: bad === "format" ? "YWFhYQ==" : jpeg, seq: bad === "sequence" ? -1 : 1 });
    if (bad === "size") f.info.width = 20000;
    await f.ui.connect("pc");
    assert.equal(f.ui.state, "entry");
    assert.equal(f.ui.pixels, undefined);
    assert.equal(f.timers.size, 0);
  }
  const manifest = JSON.parse(await readFile(root + "module.json5", "utf8"));
  assert.ok(manifest.module.requestPermissions.some((item) => item.name === "ohos.permission.INTERNET"));
  const index = await readFile(root + "ets/pages/Index.ets", "utf8");
  assert.match(index, /onPageHide\(\)[^\n]+this\.closeDesk\(\)/);
  assert.match(index, /resetNotifications\(\): void \{\s*this\.closeDesk\(\)/);
  assert.match(source, /ImageFit\.Contain/);
  assert.match(source, /enableAutoFill\(false\)/);
  assert.doesNotMatch(source, /console\.|hilog\.|chatImage|clipboard|CoreFileKit|saveAttachment|store\.|LocalStore|\/messages|\/files/i);
});

const writable = { ...frame, canTap: true, tapReady: true };
const settle = () => new Promise((resolve) => setImmediate(resolve));
const sentTaps = (f) => f.calls.filter((req) => req.path === "/desk-view/tap");
function touch(f, type, x = 200, y = 300, contacts = 1, id = 7, source = "screen") {
  const primary = { x, y, id };
  f.ui.touch({
    source, type, touches: contacts > 1 ? [primary, { x: 125, y: 180, id: 9 }] :
      contacts ? [primary] : [],
    changedTouches: [primary],
  });
}
function tap(f, x = 200, y = 300) {
  touch(f, "down", x, y);
  touch(f, "up", x, y, 0);
}
async function paired(write = true) {
  const f = await preview();
  f.frames.push(write ? writable : frame);
  await f.ui.connect("pc");
  f.ui.layout(400, 600);
  if (write) await f.fire(90);
  return f;
}
test("Harmony single taps map the fitted image in both orientations and exclude the letterbox and outer edges", async () => {
  const { deskPoint } = await preview();
  assert.deepEqual(plain(deskPoint(200, 300, 400, 600, 1000, 500)), { x: 0.5, y: 0.5 });
  assert.deepEqual(plain(deskPoint(100, 350, 400, 600, 1000, 500)), { x: 0.25, y: 0.75 });
  assert.deepEqual(plain(deskPoint(350, 100, 800, 400, 500, 1000)), { x: 0.25, y: 0.25 });
  for (const args of [
    [0, 250, 400, 600], [200, 190, 400, 600], [170, 201, 400, 600],
    [200, 450, 400, 600], [220, 150, 0, 400], [NaN, 220, 400, 600], [Infinity, 25, 400, 600],
  ]) assert.equal(deskPoint(...args, 1000, 500), undefined);
});
test("Harmony starts with taps enabled only on a fresh supported frame, with an optional pause and no dialog", async () => {
  const read = await paired(false);
  read.ui.toggleTap();
  tap(read);
  assert.equal(read.dialog, undefined);
  assert.equal(sentTaps(read).length, 0);
  const f = await preview();
  f.frames.push(writable);
  await f.ui.connect("pc");
  f.ui.layout(400, 600);
  await f.fire(90);
  assert.equal(f.ui.tapping,true);
  f.ui.toggleTap();
  tap(f);
  assert.equal(sentTaps(f).length, 0);
  f.ui.toggleTap();
  assert.equal(f.dialog,undefined);
  tap(f);
  tap(f);
  await settle();
  assert.equal(f.ui.pendingTap, 1);
  assert.deepEqual(sentTaps(f), [{ path: "/desk-view/tap", method: "POST",
    body: { viewer: "temporary-ticket", seq: 1, x: 0.5, y: 0.5 } }]);
  f.frames.push({ ...writable, seq: 2, tapSeq: 12, tapResult: "done" },
    { ...writable, seq: 3, tapSeq: 1, tapResult: "done" });
  await f.fire(1000);
  await f.fire(90);
  tap(f);
  assert.equal(sentTaps(f).length, 1);
  await f.fire(1000);
  await f.fire(90);
  assert.equal(f.ui.pendingTap, 0);
  tap(f);
  assert.equal(sentTaps(f)[1].body.seq, 3);
  f.ui.toggleTap();
  assert.equal(f.ui.viewer, "");
  assert.equal(f.ui.tapping, false);
  assert.equal(f.timers.size, 0);
});
test("Harmony never translates drag, multi-touch, keyboard, resize, long press or a stale gesture to a click", async () => {
  const f = await paired();
  tap(f, 200, 3);
  touch(f, "down"); touch(f, "move", 210); touch(f, "up");
  touch(f, "down"); touch(f, "up", 203, 300, 0);
  touch(f, "down"); touch(f, "move", 200, 300, 2); touch(f, "up");
  touch(f, "down"); touch(f, "up", 200, 300, 1, 77);
  touch(f, "down", 200, 300, 1, 7, "key"); touch(f, "up");
  touch(f, "down"); f.ui.layout(401, 600); touch(f, "up");
  touch(f, "down"); f.ui.finger.started -= 1000; touch(f, "up");
  touch(f, "down"); touch(f, "cancel"); touch(f, "up");
  touch(f, "down"); f.frames.push({ ...writable, seq: 2 });
  await f.fire(1000); await f.fire(90); touch(f, "up");
  await f.fire(3000);
  tap(f);
  assert.equal(sentTaps(f).length, 0);
});
test("Harmony blocks a background or elevated foreground even if the session allows taps", async () => {
  const f=await paired();
  f.frames.push({...writable,seq:2,tapReady:false},{...frame,seq:3,canTap:true},{...writable,seq:4});
  for(let i=0;i<2;i++){
    await f.fire(1000);await f.fire(90);
    tap(f);
    assert.equal(sentTaps(f).length,0);
  }
  await f.fire(1000);await f.fire(90);
  tap(f);
  assert.equal(sentTaps(f).length,1);
  f.frame=()=>{throw Object.assign(new Error("stopped"),{status:410});};
  await f.fire(1000);
  assert.match(f.ui.issue,/结果未确认/);
});
test("Harmony uses remaining server time, rejects delayed frames and explains skipped taps",async()=>{
  const f=await preview();
  f.connect=()=>({viewer:"short",remainingMs:55000});
  f.frames.push({...writable,frameAgeMs:3010},{...writable,seq:2,frameAgeMs:500});
  await f.ui.connect("pc");
  assert.match(f.ui.remaining,/^0:5[45]$/);
  assert.equal(f.ui.frameLate,true);
  f.ui.layout(400,600);
  tap(f);
  assert.equal(sentTaps(f).length,0);
  assert.equal(f.dialog,undefined);
  await f.fire(1000);await f.fire(90);
  f.ui.layout(400,600);
  tap(f);await settle();
  assert.equal(sentTaps(f).length,1);
  for (const [key,reason] of [["busy",/正在执行其他操作/],["delayed",/过期/],["changed",/变化/],["target",/前台窗口/]]) {
    f.ui.pendingTap=2;
    f.ui.feedback({...writable,seq:3,tapSeq:2,tapResult:"blocked",tapReason:key});
    assert.match(f.ui.tapHint,reason);
  }
  f.ui.expiresAt=Date.now()-1;
  tap(f);
  assert.equal(sentTaps(f).length,1);
  await f.fire(1000);
  assert.equal(f.ui.viewer,"");
  assert.equal(f.ui.remaining,"");
  assert.match(f.ui.issue,/已到期/);
});
test("Harmony sends no taps in the background, after revocation or after changing accounts", async () => {
  for (const action of ["hidden", "revoked", "exit", "account", "off"]) {
    const f = await paired();
    touch(f, "down");
    if (action === "hidden") f.active = false;
    else if (action === "exit") f.ui.aboutToDisappear();
    else if (action === "account") f.ui.api.userId = "visitor";
    else if (action === "off") f.ui.toggleTap();
    else { f.frames.push({ ...frame, seq: 2 }); await f.fire(1000); }
    touch(f, "up"); tap(f);
    assert.equal(sentTaps(f).length, 0);
  }
});
test("Harmony reports host decisions and never resubmits an uncertain or blocked tap", async () => {
  for (const outcome of [409, 410, 403, 500, "blocked", "timeout"]) {
    const f = await paired();
    if (typeof outcome === "number") f.tap = () => { throw Object.assign(new Error("unavailable"), { status: outcome }); };
    tap(f);
    await settle();
    if (outcome === "timeout") await f.fire(8000);
    if (outcome === "blocked") {
      f.frames.push({ ...writable, tapSeq: 1, tapResult: "blocked" });
      await f.fire(1000);
      assert.match(f.ui.tapHint, /未执行/);
    }
    tap(f);
    assert.equal(sentTaps(f).length, 1);
    if ([410, 500, "timeout"].includes(outcome)) {
      assert.equal(f.ui.pixels, undefined);
      assert.equal(f.timers.size, 0);
    }
    if (outcome === 403) assert.equal(f.ui.canTap, false);
  }
});

test("Harmony direct tap travels through the server with one exact-frame permit and stops on phone exit", async (t) => {
  const f = await preview();
  const computer = "pc";
  let now = 500;
  const desk = createDeskView({
    clock: () => now,
    sessionHash: (req) => req.session,
    db: { prepare: () => ({ get: () => ({ version:1,kind:"direct",name:"Owner",expires:now+600000 }),
      all: () => [{id:computer,name:"Office"}] }) },
    computerAccess: { select: () => ({ owner_id: "owner", installation_id: computer, version: 1 }) },
    need(check, message, status) {
      if (!check) throw Object.assign(new Error(message), { status });
    },
  });
  t.after(() => desk.close());
  const call = async (session, path, body) => {
    let result;
    const match = await desk.handle({
      path: "/api" + path, method: "POST", req: { session }, user: { id: "owner" },
      res: { setHeader() {} }, readJson: async () => body,
      json(res, value) { result = value; },
    });
    assert.equal(match, true);
    return result;
  };
  const pc = (action, body) => call("pc", "/computer/desk-view/" + action, body);
  desk.register({session:"pc"},"owner",computer,"desktop");
  await pc("poll",{installationId:computer});
  f.ui.api.json = (path, method, body) => call("mobile", path, body);
  await f.ui.loadOptions();
  await f.ui.connect("pc");
  assert.equal(f.ui.state, "waiting");
  const {host}=await pc("poll",{installationId:computer});
  await pc("publish", { host, image: jpeg, tapReady:true });
  await f.fire(1000); await f.fire(90);
  f.ui.layout(400, 600);
  tap(f);
  await settle();
  const { tap: requested } = await pc("publish", { host });
  assert.equal(requested.seq, 1);
  assert.equal(requested.x, 0.5);
  assert.equal(requested.y, 0.5);
  assert.equal((await pc("permit", { host, ticket: requested.ticket })).ok, true);
  await assert.rejects(pc("permit", { host, ticket: requested.ticket }));
  await pc("publish", { host, ticket: requested.ticket, tapResult: "done", tapSeq: requested.seq, image: jpeg, tapReady:true });
  await f.fire(1000); await f.fire(90);
  assert.match(f.ui.tapHint, /已点按/);
  assert.equal(f.ui.pendingTap, 0);
  now += 4500;
  tap(f);
  await settle();
  assert.match(f.ui.tapHint, /未执行/);
  assert.equal((await pc("publish", { host })).tap, undefined);
  f.ui.control.stop();
  await settle();
  await assert.rejects(pc("publish", { host }), (err) => err.status === 410);
});

test("Harmony group invitation goes through the desk service, reconnects on the same login and clears a revoked screen", async t => {
  const owner=await preview({group:true}), guest=await preview({group:true,computers:[]});
  const now=1000, installationId="office";
  const service=createDeskView({
    clock:()=>now,sessionHash:req=>req.session,
    db:{prepare:query=>({
      get:()=>({kind:"group",name:"Guest",expires:now+3600000,version:1}),
      all:uid=>query.includes("client_devices")?
        uid==="owner"?[{id:installationId,name:"Office"}]:[]:
        [{id:"guest",name:"Guest"}],
    })},
    need(condition,message,status){if(!condition)throw Object.assign(new Error(message),{status});},
  });
  t.after(()=>service.close());
  async function send(session,userId,path,body){
    let result;
    assert.equal(await service.handle({
      path:"/api"+path,method:"POST",req:{session},user:{id:userId},
      res:{setHeader(){}},readJson:async()=>body,json(_res,data){result=data;},
    }),true);
    return result;
  }
  service.register({session:"desktop"},"owner",installationId,"desktop");
  const pc=(action,body)=>send("desktop","owner","/computer/desk-view/"+action,body);
  await pc("poll",{installationId});
  for (const [client,id] of [[owner,"owner"],[guest,"guest"]]){
    client.ui.api.userId=id;
    client.ui.api.json=(path,method,body)=>send("phone-"+id,id,path,body);
    client.ui.aboutToAppear();await settle();
  }
  assert.equal(guest.ui.options.computers.length,0);
  owner.ui.installationId=installationId;owner.ui.memberId="guest";owner.ui.minutes="17";
  await owner.ui.invite();
  const {code,id}=owner.ui.invitation;
  guest.ui.code=code;
  await guest.ui.redeem();
  assert.equal(guest.ui.state,"waiting");
  const host=await pc("poll",{installationId});
  assert.equal(host.guest,true);
  await pc("publish",{host:host.host,image:jpeg,tapReady:true});
  await guest.fire(1000);await guest.fire(90);
  assert.equal(guest.ui.available(),true);
  guest.ui.disconnect();await settle();
  assert.equal(guest.ui.pixels,undefined);
  assert.equal(guest.ui.options.received[0].id,id);
  await owner.ui.loadOptions();
  assert.equal(owner.ui.invitation,undefined);
  assert.equal(owner.ui.options.grants[0].active,true);
  guest.ui.code=code;
  await guest.ui.redeem();
  assert.equal(guest.ui.viewer,"");
  await settle();
  await guest.ui.resume(id);
  const resumed=await pc("poll",{installationId});
  await pc("publish",{host:resumed.host,image:jpeg,tapReady:true});
  await guest.fire(1000);await guest.fire(90);
  assert.equal(guest.ui.available(),true);
  await owner.ui.revoke(id);
  await guest.fire(1000);
  assert.equal(guest.ui.viewer,"");
  assert.equal(guest.ui.pixels,undefined);
  assert.equal(guest.ui.options.received.length,0);
  assert.equal(guest.ui.available(),false);
  assert.equal(owner.ui.options.grants.length,0);
  assert.equal(guest.timers.size,0);
});

test("Harmony keeps tap pause across a temporary host downgrade and never silently switches a selected computer",async()=>{
  const f=await paired();
  f.ui.toggleTap();
  f.frames.push({...frame,seq:2,canTap:false},{...writable,seq:3});
  await f.fire(1000);await f.fire(1000);await f.fire(90);
  assert.equal(f.ui.tapping,false);
  tap(f);
  assert.equal(sentTaps(f).length,0);
  const g=await preview({group:true,members:[{id:"friend",name:"Guest"}]});
  g.ui.memberId="friend";
  assert.equal(g.ui.canInvite(),true);
  g.options.computers=[{installationId:"other",name:"Other",online:true}];
  await g.ui.loadOptions(true);
  assert.equal(g.ui.installationId,"");
  assert.equal(g.ui.canInvite(),false);
});

test("Harmony keeps revocation available if refreshing after an invitation fails",async()=>{
  const f=await preview({group:true,members:[{id:"friend",name:"Guest"}]});
  f.ui.memberId="friend";
  const api=f.ui.api.json;
  f.ui.api.json=async(path,...args)=>{
    if(path==="/desk-view/options")throw new Error("offline");
    return api(path,...args);
  };
  await f.ui.invite();
  assert.equal(f.ui.options.grants[0].id,"grant");
  await f.ui.revoke("grant");
  assert.equal(f.ui.options.grants.length,0);
  assert.equal(f.ui.invitation,undefined);
});

test("A busy host does not consume an invite or report that the code is invalid",async()=>{
  const f=await preview({group:true,computers:[]});
  f.ui.code="0007";
  f.connect=()=>{throw Object.assign(new Error("busy"),{status:409});};
  await f.ui.redeem();
  assert.match(f.ui.issue,/正在共享/);
  assert.equal(f.ui.code,"");
  assert.equal(f.ui.viewer,"");
  assert.equal(f.ui.pixels,undefined);
});

const readyOwner = {...writable,stage:1,control:true,liveEdit:true,directTouch:true,ownerPointer:true,imageSeq:1,textInput:true};
async function livePhone(){
  const f=await paired();f.ui.stage=1;f.ui.staged=true;f.ui.feedback(readyOwner);f.ui.imageSeq=1;return f;
}
test("Direct touch maps single, double, hold, move and drag without mode buttons",async()=>{
  assert.doesNotMatch(source,/modeButton|pointerMode/);
  for(const kind of ["click","move","drag","double","right"]){
    const f=await livePhone();
    if(kind==="double")tap(f);
    touch(f,"down");
    if(kind==="drag"||kind==="right")f.ui.finger.started-=500;
    if(kind==="move"||kind==="drag"){
      touch(f,"move",230,244);touch(f,"up",230,244,0);
    }else touch(f,"up",200,300,0);
    if(kind==="click"){assert.equal(sentTaps(f).length,0);await f.fire(200);}
    await settle();const actions=sentTaps(f);assert.equal(actions.length,1,kind);
    const b=actions[0].body;assert.equal(b.pointer.kind,kind);
    if(kind==="move")assert.ok(b.x>.5&&b.y<.5);
    if(kind==="drag")assert.ok(b.x===.5&&b.y===.5&&b.pointer.x>.5&&b.pointer.y<.5);
  }
  const guest=await paired();tap(guest);
  assert.equal(sentTaps(guest)[0].body.pointer,undefined);
  const stale=await livePhone();
  touch(stale,"down");stale.ui.feedback({...readyOwner,tapReady:false});
  touch(stale,"up",260,285,0);assert.equal(sentTaps(stale).length,0);
  const paused=await livePhone();tap(paused);paused.ui.toggleTap();tap(paused);
  assert.equal(sentTaps(paused).length,0);
});
function pair(f,type,x,y){
  const a={x:200-x,y,id:7},b={x:200+x,y,id:9};
  f.ui.touch({type,source:'screen',changedTouches:[b],touches:type==='up'?[a]:[a,b]});
}
test("A two finger scroll sends a bounded wheel action. Pinching only zooms locally",async()=>{
  for(const zoom of [true,false]){
    const f=await livePhone();touch(f,"down",160,300);
    pair(f,'down',40,300);pair(f,'move',zoom?80:40,244);pair(f,'up',zoom?80:40,244);
    touch(f,'up',160,244,0);
    if(zoom){
      assert.equal(f.ui.zoom,2);assert.equal(sentTaps(f).length,0);
      assert.equal(f.ui.locate(300,300).x,.625);
    }else assert.deepEqual(sentTaps(f)[0].body.pointer,{kind:"wheel",steps:-2});
  }
});
test("A focused, accepted click opens input, binds text to that field and reuses an unchanged frame",async()=>{
  const f=await livePhone();tap(f);await f.fire(200);
  const pixels=f.ui.pixels;
  const ack={...readyOwner,image:"",seq:2,tapSeq:1,tapResult:"done",editable:true};
  await f.ui.receive(f.ui.revision,ack,Date.now());
  assert.equal(f.ui.pixels,pixels);assert.equal(f.ui.seq,2);
  assert.ok(f.ui.composing);f.ui.editChanged("输入");await f.fire(36);
  assert.equal(sentTaps(f)[1].body.focusSeq,1);
  assert.equal(sentTaps(f)[1].body.text,"输入");
  assert.equal(f.ui.draft,"输入");assert.ok(f.ui.field);
  const denied=await livePhone();tap(denied);await denied.fire(200);
  await denied.ui.receive(denied.ui.revision,{...ack,tapResult:'blocked'},Date.now());
  assert.equal(denied.ui.composing,false);
});

test("Zoomed view pans in all directions with one finger without triggering a PC action, including while view-only",async()=>{
  for(const enabled of [true,false]){
    const f=await livePhone();
    if(!enabled)f.ui.feedback({...readyOwner,tapReady:false});
    pair(f,'down',40,300);pair(f,'move',80,300);pair(f,'up',80,300);
    for(const dir of [1,-1]){
      touch(f,'down');touch(f,'move',200+dir*80,300+dir*36);
      f.ui.feedback({...readyOwner,tapReady:enabled});
      touch(f,'up',200+dir*80,300+dir*36,0);
      assert.equal(f.ui.shiftX,dir===1?80:0);assert.equal(f.ui.shiftY,dir===1?36:0);
    }
    assert.equal(sentTaps(f).length,0);
    if(enabled){
      touch(f,'down');f.ui.finger.started-=500;f.ui.pan.started-=500;
      touch(f,'move',220,320);touch(f,'up',220,320,0);
      assert.equal(sentTaps(f)[0].body.pointer.kind,'drag');
    }
  }
});

test("Keyboard focuses after mount, retries a missing node and cancels focus on disconnect",async()=>{
  for(const stop of [false,true]){
    const f=await livePhone();let attempts=0;
    f.ui.getUIContext=()=>({getFocusController:()=>({requestFocus(id){
      assert.equal(id,'deskInput');if(++attempts===1)throw Error('not attached');
      f.ui.inputFocused=true;
    }})});
    f.ui.composing=true;f.ui.requestInputFocus();assert.equal(attempts,0);
    await f.fire(32);assert.equal(attempts,1);
    if(stop){ f.ui.stop();assert.equal(f.timers.size,0); }
    else{await f.fire(80);assert.equal(attempts,2);assert.ok(f.ui.inputFocused);}
    assert.equal(sentTaps(f).length,0);
  }
});
test("A blocked window cannot start editing, arm input or submit drafts",async()=>{
  const f=await livePhone();
  f.ui.feedback({...readyOwner,tapReady:false});
  tap(f);assert.match(f.ui.tapHint,/受保护/);
  f.ui.editChanged("test");assert.equal(f.ui.draft,"");
  assert.equal(f.ui.composing,false);assert.equal(sentTaps(f).length,0);
  assert.doesNotMatch(source,/选位置|Choose field|桌面菜单|收起键盘|切换普通窗口/);
});
test("Confirmed field requests focus only for a matching click with an editable receipt",async()=>{
  const f=await livePhone();tap(f);await f.fire(200);
  const done={...readyOwner,image:'',seq:2,tapSeq:1,tapResult:'done',editable:true};
  await f.ui.receive(f.ui.revision,{...done,tapSeq:8},Date.now());
  assert.equal(f.ui.composing,false);
  await f.ui.receive(f.ui.revision,{...done,seq:3},Date.now());
  assert.ok(f.ui.composing);assert.equal(f.ui.focusSeq,1);
  f.ui.requestInputFocus();f.ui.clearText();
  assert.ok(![...f.timers.values()].some(t=>t.ms===32));
  f.ui.feedback({...done,seq:4});assert.equal(f.ui.composing,false);
});

test("A single online PC opens as preview, full screen takes control only on a fresh frame, back releases it",async()=>{
  const f=await preview();
  f.ui.autoEntry=true;f.ui.firstList=true;f.ui.options=undefined;
  f.connect=()=>({viewer:"live",remainingMs:60000,preview:true});
  f.frames.push({...readyOwner,stage:0,control:false,tapReady:false});
  await f.ui.loadOptions();
  assert.equal(f.ui.viewer,"live");assert.equal(f.ui.expanded,false);assert.equal(f.ui.available(),false);
  assert.equal(f.calls.at(-1).body.control,false);f.ui.layout(400,600);tap(f);
  assert.equal(sentTaps(f).length,0);
  f.ui.setFull(true);assert.equal(f.ui.available(),false);
  await f.ui.receive(f.ui.revision,{...readyOwner,image:"",seq:2},Date.now());
  assert.equal(f.ui.available(),true);tap(f);
  let exits=0;f.ui.onExit=()=>{exits++;};
  assert.ok(f.ui.control.back());assert.equal(f.ui.expanded,false);assert.equal(f.ui.viewer,"");
  assert.equal(exits,1);assert.equal(f.ui.pixels,undefined);
  assert.equal(f.ui.available(),false);assert.equal(sentTaps(f).length,0);
  assert.equal(f.calls.at(-1).path,"/desk-view/stop");
  assert.equal(f.calls.at(-1).body.viewer,"live");
  assert.equal(f.timers.size,0);
  f.ui.aboutToDisappear();assert.equal(f.ui.control.back(),false);
  assert.equal(f.calls.filter(c=>c.path==="/desk-view/stop").length,1);
});
test("A single back from the profile preview releases the viewer without entering control",async()=>{
  const f=await preview();
  f.ui.autoEntry=true;f.ui.firstList=true;f.ui.options=undefined;
  f.connect=()=>({viewer:"profile",remainingMs:60000,preview:true});
  f.frames.push({...readyOwner,stage:0,control:false,tapReady:false});
  await f.ui.loadOptions();
  assert.equal(f.ui.expanded,false);assert.ok(f.ui.pixels);
  assert.ok(f.ui.control.back());
  assert.equal(f.ui.viewer,"");assert.equal(f.timers.size,0);
  assert.equal(f.calls.at(-1).path,"/desk-view/stop");
  assert.doesNotMatch(source,/Button\(this\.text\('断开'/);
  assert.match(source,/id\('desktop-preview'\)/);
});
test("Live IME changes coalesce while awaiting the matching revision, handle delete and clear on loss of focus",async()=>{
  const f=await livePhone();tap(f);await f.fire(200);
  const ack=(seq,extra={})=>f.ui.receive(f.ui.revision,{...readyOwner,image:"",seq,tapSeq:seq-1,tapResult:"done",editable:true,...extra},Date.now());
  await ack(2);
  f.ui.editChanged("你");await f.fire(36);
  f.ui.editChanged("你好");f.ui.editChanged("你好啊");await f.fire(36);
  assert.equal(sentTaps(f).length,2);
  await ack(3);assert.equal(sentTaps(f)[2].body.text,"你好啊");
  assert.equal(sentTaps(f)[2].body.focusSeq,2);
  await ack(4);f.ui.editChanged("");await f.fire(36);
  assert.equal(sentTaps(f)[3].body.text,"");
  await ack(5,{tapResult:"blocked",editable:false});
  assert.equal(f.ui.composing,false);assert.equal(f.ui.draft,"");
  f.ui.editChanged("never");assert.equal(sentTaps(f).length,4);
});

test("Adaptive preview reuses pixels without arming input and explains a desktop restriction",async()=>{
  const f=await livePhone();const before=f.ui.pixels;
  await f.ui.receive(f.ui.revision,{...readyOwner,image:"",seq:2,canTap:false,tapReady:false,adaptive:true,viewReason:"session"},Date.now());
  assert.equal(f.ui.pixels,before);assert.equal(f.ui.seq,2);assert.equal(f.ui.tapping,false);
  assert.match(f.ui.viewOnlyLabel(),/注销/);
});
test("A settled edit lets the next click pass but a pending edit never follows a new target",async()=>{
  for(const settled of [true,false]){
    const f=await livePhone();tap(f);await f.fire(200);
    await f.ui.receive(f.ui.revision,{...readyOwner,image:"",seq:2,tapSeq:1,tapResult:"done",editable:true},Date.now());
    if(!settled)f.ui.editChanged("修改");
    tap(f);
    if(settled)await f.fire(200);
    const second=sentTaps(f)[1].body;
    if(settled)assert.equal(second.pointer.kind,"click");
    else {assert.equal(second.text,"修改");assert.equal(second.focusSeq,1);}
  }
});
