import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import ts from "typescript-ast";

const root = "harmony/entry/src/main/";
const source = await readFile(root + "ets/lib/PhoneNotifications.ets", "utf8");
const compiled = ts.transpileModule(source, {
  fileName: "PhoneNotifications.ts",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const plain = (value) => JSON.parse(JSON.stringify(value));

function state(unread = 0, created = "one", author = "other") {
  return {
    me: { id: "member", activityUnread: 0, computerPending: 0 },
    channels: [{ id: "inbox", unread, last: {
      created, sender_id: author, body: "private-body-must-never-appear",
    }}],
    interactions: [],
  };
}

function fixture() {
  const f = {
    token: "placeholder-push-token", calls: [], published: [], canceled: [],
    enabled: false, grant: true, prompts: 0, reads: 0, configured: true,
    current: state(), now: 1_000_000, fail: false, sdk: 18,
  };
  const exports = {};
  const stateStore = new Map();
  const kit = {
    SlotType: { SOCIAL_COMMUNICATION: 1 },
    ContentType: { NOTIFICATION_CONTENT_BASIC_TEXT: 0 },
    isNotificationEnabled: async () => f.enabled,
    requestEnableNotification: async () => { f.prompts++; f.enabled = f.grant; },
    publish: async (request) => { f.published.push(plain(request)); },
    cancel: async (id) => { f.canceled.push(id); },
    openNotificationSettings: async () => { f.opened = true; },
  };
  const deps = {
    "@kit.ArkTS": { util: { generateRandomUUID: () => randomUUID() } },
    "@kit.NotificationKit": { notificationManager: kit },
    "@kit.AbilityKit": { wantAgent: {
      OperationType: { START_ABILITY: 1 }, WantAgentFlags: { UPDATE_PRESENT_FLAG: 2 },
      getWantAgent: async (value) => {
        if (f.pendingAction) {
          f.preparingNotice = true;
          await f.pendingAction;
        }
        return plain(value);
      },
    }},
    "@kit.BasicServicesKit": { deviceInfo: { get sdkApiVersion() { return f.sdk; } } },
    "@kit.PushKit": { pushService: { async getToken() {
      f.reads++;
      if (f.tokenError) throw new Error("unavailable");
      return f.token;
    }}},
  };
  vm.runInNewContext(compiled, {
    exports, Date: { now: () => f.now },
    require(name) {
      assert.ok(name in deps, "unexpected native dependency");
      return deps[name];
    },
  }, { timeout: 1000 });
  f.api = {
    origin: "https://service.invalid", userId: "member",
    async json(path, method = "GET", body) {
      f.calls.push(plain({ path, method, body }));
      if (f.fail) throw new Error("fixture offline");
      if (path === "/state") return f.current;
      if (path === "/push/harmony/open") return f.openTarget;
      assert.equal(path, "/push/harmony");
      return { ok: true, configured: f.configured };
    },
  };
  f.store = stateStore;
  f.manager = new exports.PhoneNotifications(f.api, {
    get: async (key, fallback) => stateStore.get(key) ?? fallback,
    put: async (key, value) => { stateStore.set(key, value); },
  }, (status) => { f.status = status; });
  f.settings = exports.openPhoneSettings;
  f.manager.observe(f.current, "installation");
  f.toggle = (enabled) => f.manager.toggle({}, enabled);
  return f;
}

test("Only the UI ability loads EntryAbility; launching without a notification needs no Want", async () => {
  const { module } = JSON.parse(await readFile(root + "module.json5", "utf8"));
  const entry = module.abilities.find(item => item.name === module.mainElement);
  assert.equal(entry.srcEntry, "./ets/entryability/EntryAbility.ets");
  assert.notEqual(module.srcEntry, entry.srcEntry);
  const ability = await readFile(root + "ets/entryability/EntryAbility.ets", "utf8");
  const exports = {};
  const data = new Map();
  const kit = {
    UIAbility: class { context = { config: { colorMode: 0 } }; },
    ConfigurationConstant: { ColorMode: { COLOR_MODE_DARK: 1 } },
    deviceInfo: { sdkApiVersion: 26 },
  };
  vm.runInNewContext(ts.transpileModule(ability, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: () => kit, canIUse: () => false,
    AppStorage: { setOrCreate: (key, value) => data.set(key, value) } });
  const app = new exports.default();
  app.onCreate();
  app.onNewWant({});
  app.onNewWant({parameters: {tbNotice: "invalid"}});
  assert.equal(data.has("notificationClick"), false);
  assert.equal(data.get("systemDark"), false);
  const id = "a".repeat(32);
  app.onNewWant({parameters: {tbNotice: id}});
  assert.equal(data.get("notificationClick"), id);
  app.onCreate({parameters: {tbInbox: "v1"}});
  assert.equal(data.get("notificationClick"), "inbox");
});

test("Harmony notification setup allows a self-hosted client ID and uses the logged-in installation", async () => {
  const manifest = JSON.parse(await readFile(root + "module.json5", "utf8"));
  const ids = (manifest.module.metadata ?? []).filter((v) => v.name === "client_id");
  assert.ok(ids.length <= 1);
  if (ids.length) assert.match(ids[0].value, /^[0-9]+$/);
  const index = await readFile(root + "ets/pages/Index.ets", "utf8");
  const ability = await readFile(root + "ets/entryability/EntryAbility.ets", "utf8");
  const api = await readFile(root + "ets/lib/Api.ets", "utf8");
  assert.match(index, /\/client-devices', 'POST', body[\s\S]*?phoneNotifications\.observe\(state, this\.settings\?\.installationId/);
  assert.match(index, /onPageHide\(\)[^\n]+phoneNotifications\.visibility\(false\)/);
  assert.match(index, /onPageShow\(\)[^\n]+phoneNotifications\.visibility\(true\)/);
  assert.match(ability, /pushService\.on\('tokenUpdate'/);
  assert.match(ability, /pushService\.off\('tokenUpdate'/);
  assert.match(ability, /onNewWant\(want: Want\).*this\.capture\(want\)/);
  assert.match(ability, /onCreate\(want: Want\)[\s\S]*?this\.capture\(want\)/);
  assert.match(index, /this\.data\.approvalLinks\?\.some\(.*item\.key===route\.id/);
  assert.match(index, /this\.data\.interactions\?\.find\(.*item\.id===route\.id/);
  assert.match(index, /@Watch\('refreshNotifications'\)/);
  assert.match(api, /headers\['X-TB-User'\] = this\.userId/);
  assert.match(api, /autoRedirect: false/);
  assert.doesNotMatch(source, /console\.|hilog\.|JSON\.stringify\(token|store\.put\([^)]*token/i);
});

test("local notifications resolve only the right chat, approval or input, once and while opted in", async () => {
  const f=fixture();
  f.configured=false;
  await f.toggle(true);
  f.manager.visibility(false);
  const tap=async()=>{
    f.now+=31000;
    await f.manager.background(false);
    const notice=f.published.at(-1);
    const params=notice.wantAgent.wants[0].parameters;
    assert.match(params.tbNotice,/^local-[a-f0-9]{32}$/);
    assert.doesNotMatch(JSON.stringify(notice), /private-body|operation:101|sensitive-input/);
    return params.tbNotice;
  };
  f.current=state(1);
  const first=await tap();
  assert.deepEqual(plain(await f.manager.resolveNotice(first)),{kind:"message",id:"inbox"});
  assert.equal((await f.manager.resolveNotice(first)).kind,"inbox");
  f.current.approvalLinks=[{key:"operation:101"}];
  assert.deepEqual(plain(await f.manager.resolveNotice(await tap())),{kind:"approval",id:"operation:101"});
  f.current.interactions=[{id:"sensitive-input"}];
  assert.deepEqual(plain(await f.manager.resolveNotice(await tap())),{kind:"request",id:"sensitive-input"});
  f.current=state(2);
  const stale=await tap();
  f.now+=900001;
  assert.equal((await f.manager.resolveNotice(stale)).kind,"inbox");
  f.current=state(3);
  const disabled=await tap();
  await f.toggle(false);
  assert.equal((await f.manager.resolveNotice(disabled)).kind,"inbox");
});

test("native notification opens submit an opaque handle only to the bound HTTPS service",async()=>{
  const f=fixture(), handle="1".repeat(32);
  assert.equal((await f.manager.resolveNotice(handle)).kind,"inbox");
  await f.toggle(true);
  f.openTarget={kind:"request",id:"live"};
  assert.deepEqual(plain(await f.manager.resolveNotice(handle)),f.openTarget);
  assert.deepEqual(f.calls.at(-1),{path:"/push/harmony/open",method:"POST",body:{noticeId:handle,installationId:"installation"}});
  const before=f.calls.length;
  for(const value of ["https://other.invalid","bad",handle+"/command"]){
    assert.equal((await f.manager.resolveNotice(value)).kind,"inbox");
  }
  f.api.userId="changed";
  assert.equal((await f.manager.resolveNotice(handle)).kind,"inbox");
  assert.equal(f.calls.length,before);
});

test("foreground routing follows only the verified destination and keeps drafts on stale, switched or locked views",async()=>{
  const index=await readFile(root+"ets/pages/Index.ets","utf8");
  const methods=index.slice(index.indexOf("private async followNotice("),index.indexOf("private resetNotifications("));
  const code=ts.transpileModule("export class Fixture{"+methods+"}",{
    fileName:"Fixture.ts",compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  });
  const exports={};
  vm.runInNewContext(code.outputText,{exports},{timeout:1000});
  const run=async(kind,id,extra={})=>{
    const view=Object.assign(new exports.Fixture(), {
      notificationClick:"opaque",api:{userId:"user"},active:true,ready:true,attachments:[],detail:"",
      data:{me:{id:"user"},channels:[{id:"dm"}],approvalLinks:[{key:"grant"}],interactions:[{id:"request"}]},
      label:(zh,en)=>en,scope:()=>"current",
      phoneNotifications:{resolveNotice:async()=>({kind,id})},
      openChat:async(chat)=>{view.chat=chat.id;},
      goDetail:(detail)=>{view.detail=detail;},
      showRequest:async(req)=>{view.request=req.id;},
    },extra);
    await view.followNotice();
    return view;
  };
  assert.equal((await run("message","dm")).chat,"dm");
  assert.equal((await run("request","request")).request,"request");
  assert.equal((await run("approval","grant")).reviewKey,"grant");
  assert.equal((await run("request","missing")).page,"notifications");
  assert.equal((await run("message","old")).page,"notifications");
  assert.equal((await run("approval","old")).reviewKey,undefined);
  assert.equal((await run("message","dm",{text:"unfinished"})).chat,undefined);
  assert.equal((await run("message","dm",{active:false})).chat,undefined);
  assert.equal((await run("message","dm",{api:{userId:"other"}})).chat,undefined);
  assert.equal((await run("request","request",{workEditor:"notes"})).request,undefined);
});

test("no implicit permission request, no token before consent; confirmed HTTPS registration and rotation", async () => {
  const f = fixture();
  await f.manager.sync();
  assert.equal(f.status, "off");
  assert.deepEqual([f.reads, f.prompts, f.calls.length], [0, 0, 0]);
  await f.toggle(true);
  assert.equal(f.status, "ready");
  assert.equal(f.prompts, 1);
  assert.deepEqual(f.calls.at(-1), {
    path: "/push/harmony", method: "POST",
    body: { installationId: "installation", enabled: true, token: f.token },
  });
  f.token = "rotated-fixture";
  await f.manager.sync();
  assert.equal(f.calls.at(-1).body.token, f.token);
  assert.deepEqual([...f.store.values()], ["on"]);
  f.manager.visibility(false);
  f.current = state(2);
  await f.manager.background(false);
  assert.equal(f.calls.filter(c => c.path === "/state").length, 0);
  assert.equal(f.published.length, 0);
  await f.toggle(false);
  assert.equal(f.status, "off");
  assert.deepEqual(f.calls.at(-1).body, { installationId: "installation", enabled: false });
  assert.equal(await f.manager.test(true), false);
});

test("denied permission never sends a token; OS settings and a failed unbind recover without re-prompting", async () => {
  const f = fixture();
  f.grant = false;
  await f.toggle(true);
  assert.equal(f.status, "denied");
  assert.equal(f.reads, 0);
  assert.equal(f.calls.length, 0);
  f.sdk = 12;
  assert.equal(await f.settings({}), false);
  f.sdk = 18;
  assert.equal(await f.settings({}), true);
  assert.equal(f.opened, true);
  f.enabled = true;
  await f.manager.sync();
  assert.equal(f.prompts, 1);
  assert.equal(f.status, "ready");
  f.fail = true;
  await f.toggle(false);
  assert.equal(f.status, "removing");
  assert.equal(await f.manager.test(false), false);
  f.fail = false;
  await f.manager.sync();
  assert.equal(f.status, "off");
  assert.deepEqual(f.calls.at(-1).body, { installationId: "installation", enabled: false });
});

test("no remote setup: generic local notification only for new background activity, deduplicated and throttled", async () => {
  const f = fixture();
  f.configured = false;
  await f.toggle(true);
  assert.equal(f.status, "local");
  assert.equal(f.reads, 0);
  assert.equal(await f.manager.test(false), true);
  assert.equal(f.published.length, 1);
  assert.equal(f.published[0].wantAgent.wants[0].abilityName, "EntryAbility");
  f.current = state(1);
  await f.manager.background(false);
  assert.equal(f.published.length, 1);
  f.manager.visibility(false);
  await f.manager.background(false);
  assert.equal(f.published.length, 2);
  f.now += 31000;
  await f.manager.background(false);
  assert.equal(f.published.length, 2);
  f.current = state(2, "two", "member");
  f.now += 31000;
  await f.manager.background(false);
  assert.equal(f.published.length, 2);
  f.current.interactions.push({ id: "task", prompt: "private-approval-content" });
  await f.manager.background(true);
  assert.equal(f.published.length, 2);
  f.now += 31000;
  await f.manager.background(true);
  assert.equal(f.published.length, 3);
  assert.notEqual(f.published[0].id, f.published[1].id);
  assert.doesNotMatch(JSON.stringify(f.published), /private-|member|other|service\.invalid|token/);
  assert.equal(f.calls.filter(c => c.method === "POST").length, 0);
});

test("HTTP self-hosting, failed Push Kit, detached users and other accounts never receive a stale binding", async () => {
  const local = fixture();
  local.api.origin = "http://127.0.0.1:54321";
  local.manager.observe(local.current, "installation");
  await local.toggle(true);
  assert.equal(local.status, "local");
  assert.equal(local.reads, 0);
  assert.equal(local.calls.length, 0);
  const f = fixture();
  f.tokenError = true;
  await f.toggle(true);
  assert.equal(f.status, "service");
  assert.equal(f.calls.filter(c => c.method === "POST").length, 0);
  f.tokenError = false;
  const deferred = Promise.withResolvers();
  f.token = deferred.promise;
  const sync = f.manager.sync();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.reads, 2);
  f.manager.detach();
  f.api.userId = "different";
  deferred.resolve("stale");
  await sync;
  const next = state();
  next.me.id = "different";
  f.manager.observe(next, "installation");
  await f.manager.sync();
  assert.equal(f.status, "off");
  assert.equal(f.calls.filter(c => c.method === "POST").length, 0);
});

test("a foreground refresh completing after hide cannot swallow or replay an unread alert", async () => {
  const f = fixture();
  f.configured = false;
  await f.toggle(true);
  f.manager.visibility(false);
  f.current = state(1, "arrived-after-hide");
  f.manager.observe(f.current, "installation");
  await f.manager.background(false);
  assert.equal(f.published.length, 1);
  f.manager.observe(state(), "installation");
  f.now += 31000;
  await f.manager.background(false);
  assert.equal(f.published.length, 1);
  assert.equal(f.reads, 0);
});

test("a poll from an earlier background period cannot alert after a quick reopen and hide", async () => {
  const f = fixture();
  f.configured = false;
  await f.toggle(true);
  f.manager.visibility(false);
  const deferred = Promise.withResolvers();
  f.current = deferred.promise;
  const poll = f.manager.background(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.at(-1).path, "/state");
  f.manager.visibility(true);
  f.manager.observe(state(), "installation");
  f.manager.visibility(false);
  deferred.resolve(state(1, "already-read"));
  await poll;
  assert.deepEqual(f.published, []);
  f.current = state(1, "new");
  f.now += 31000;
  await f.manager.background(false);
  assert.equal(f.published.length, 1);
});

test("a background response arriving after the app becomes visible does not produce an extra alert", async () => {
  const f = fixture();
  f.configured = false;
  await f.toggle(true);
  f.manager.visibility(false);
  const deferred = Promise.withResolvers();
  f.current = deferred.promise;
  const poll = f.manager.background(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.at(-1).path, "/state");
  f.manager.visibility(true);
  deferred.resolve(state(1));
  await poll;
  assert.deepEqual(f.published, []);
});

test("an alert waiting for its system action is discarded on reopen, sign-out or opt-out", async () => {
  for (const action of ["foreground", "detach", "disable"]) {
    const f = fixture();
    f.configured = false;
    await f.toggle(true);
    f.manager.visibility(false);
    const deferred = Promise.withResolvers();
    f.pendingAction = deferred.promise;
    f.current = state(1);
    const poll = f.manager.background(false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.preparingNotice, true);
    if (action === "foreground") f.manager.visibility(true);
    if (action === "detach") f.manager.detach();
    if (action === "disable") await f.toggle(false);
    deferred.resolve();
    await poll;
    assert.deepEqual(f.published, [], action);
  }
});

test("permission removed outside the app unregisters the installation without another system prompt", async () => {
  const f = fixture();
  await f.toggle(true);
  f.enabled = false;
  await f.manager.sync();
  assert.equal(f.status, "denied");
  assert.deepEqual(f.calls.at(-1).body, { installationId: "installation", enabled: false });
  assert.equal(f.prompts, 1);
  assert.equal(f.reads, 1);
  assert.equal(await f.manager.test(false), false);
});

test("notification history and account preferences both expose the system notification settings", async () => {
  const index = await readFile(root + "ets/pages/Index.ets", "utf8");
  const history = await readFile(root + "ets/components/NotificationHistory.ets", "utf8");
  assert.match(index, /'系统通知','System notifications',\(\)=>\{this\.openNotificationSettings\(\)/);
  assert.match(index, /onPhoneSettings:\(\)=>\{this\.openNotificationSettings\(\)/);
  assert.match(history, /开启系统通知/);
  assert.match(index, /发送本机测试通知/);
  assert.match(index, /此测试不验证远程推送/);
});
