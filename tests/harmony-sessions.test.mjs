import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript-ast";
import vm from "node:vm";
import { platformFixture } from "./fixtures/platform.mjs";

const base = "harmony/entry/src/main/ets/";
const source = await readFile(base + "lib/SessionPolicy.ets", "utf8");
const compiled = ts.transpileModule(source, {
  fileName: "SessionPolicy.ts",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const policy = {};
vm.runInNewContext(compiled.outputText, { exports: policy }, { timeout: 1000 });
const plain = (v) => JSON.parse(JSON.stringify(v));
const scope = { channelId: "group", agentId: "codex", workspaceId: "work" };
const state = {
  currentId: "s1", revision: 48591, group: true, canEditShared: true, canEditPersonal: false,
  sessions: [{ id: "s1", title: "三体", notes: "A", summary: "prior turns" }, { id: "s2" }],
  sharedNotes: "agreed", personalNotes: "private",
};
test("Harmony and desktop use identical provider logos and prefer the user's portrait", async () => {
  for (const provider of ["codex", "antigravity", "qoder"]) {
    const phone = await readFile("harmony/entry/src/main/resources/base/media/" + provider + ".png");
    const pc = await readFile("public/assets/" + provider + ".png");
    assert.deepEqual(phone, pc);
  }
  const avatar = await readFile(base + "components/AgentAvatar.ets", "utf8");
  assert.match(avatar, /if\(this\.portrait[\s\S]*else if\(this\.provider/);
  for (const file of ["pages/Index", "components/WorkSessions", "components/ChatApprovals", "components/ComputerAccess"]) {
    assert.match(await readFile(base + file + ".ets", "utf8"), /AgentAvatar\(\{[\s\S]*?portrait:this\.avatars/);
  }
});

test("Harmony approval controls use the live chat mode, never a folder default or another member's settings", async () => {
  const source = (await readFile(base + "components/ChatApprovals.ets", "utf8")).split("@Component")[0];
  const body = ts.transpileModule(source, {
    fileName: "ChatApprovals.ts",
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const ui = {};
  vm.runInNewContext(body.outputText, { exports: ui }, { timeout: 1000 });
  const owner = { ...scope, rights: { mcp: true, autoApprove: false }, isOwner: true, grantVersion: 2, approvalVersion: 1, autoApprove: true };
  const peer = { ...owner, isOwner: false };
  const manual = { ...owner, rights: { execute: true, autoApprove: true }, autoApprove: false };
  assert.equal(ui.chatApprovalLabel([owner], "zh-CN"), "本人任务自动审批");
  assert.equal(ui.chatApprovalLabel([manual], "zh-CN"), "每次询问");
  assert.equal(ui.chatApprovalLabel([owner, manual, peer], "zh-CN"), "本人任务自动审批 1/3");
  assert.equal(ui.chatApprovalLabel([{ ...manual, autoApprove: undefined }], "zh-CN"), "待核对");
  const active = (row, fresh=true, chatOnly=false) =>
    ui.activeApprovalLabel(row && { online:true, ...row }, fresh, chatOnly, "zh-CN");
  assert.equal(active(owner), "本人任务自动审批");
  assert.equal(active(owner, false), "待核对");
  assert.equal(active(owner, true, true), "审批设置");
  assert.equal(active({ ...owner, online:false }), "电脑离线");
  assert.equal(active(undefined), "查看审批");
  assert.equal(active(peer), "电脑主人确认");
  assert.equal(active(manual), "每次询问");
  assert.equal(active({ ...manual, autoApprove: undefined }), "待核对");
  assert.equal(active({ ...owner, rights:{read:true} }), "审批设置");
  assert.ok(!ui.canSetChatApproval(peer));
  const update = { ...scope, grantVersion: 2, approvalVersion: 1, enabled: true, confirmAutoApprove: true };
  assert.ok(ui.matchesChatApproval(manual, update));
  for (const invalid of [{ approvalVersion: 2 }, { agentId: "other" }, { workspaceId: "other" }, { confirmAutoApprove: false }])
    assert.ok(!ui.matchesChatApproval(manual, { ...update, ...invalid }));
});

test("Harmony pending links identify the originating task and exact private reminder, never another sender or agent", () => {
  const links = [
    { key: "operation:1", sourceMessageId: "job1", agentId: "A", reminderId: "dm1" },
    { key: "operation:2", sourceMessageId: "job2", agentId: "B", reminderId: "dm2" },
    { key: "access:3", agentId: "A", reminderId: "dm3" },
  ];
  const review = (id, sender) => plain(policy.messageApprovals(links, id, sender));
  assert.deepEqual(review("dm3", "A"), [links[2]]);
  assert.deepEqual(review("job1", "owner"), [links[0]]);
  assert.deepEqual(review("dm2", "B"), [links[1]]);
  assert.deepEqual(review("dm1", "B"), []);
  assert.deepEqual(review("dm2", "A"), []);
  assert.deepEqual(review("old", "A"), []);
  assert.deepEqual(review("", "A"), []);
});

test("Harmony private form rules accept leading zeroes and match the server limits before submission", () => {
  const valid = policy.validPrivateInput;
  for (const value of ["+123456", " 1234567890123456 "]) assert.ok(valid("phone", value));
  for (const value of ["12345", "+1-2345678", "1 234567", "12345678901234567", "+"]) assert.ok(!valid("phone", value));
  for (const value of ["0000", "0000123456"]) assert.ok(valid("code", value));
  for (const value of ["", "000", "00001234567", "12-345", "+0012", "abc123"]) assert.ok(!valid("code", value));
  assert.ok(valid("qr", ""));
  assert.ok(!valid("question", "\n "));
});

test("Harmony explains CLI limitations in each provider and warns about shared group history", () => {
  for (const [provider, name] of [["codex", "Codex"], ["qoder", "Qoder"], ["antigravity", "反重力"]]) {
    const dm = policy.nativeSessionHint(provider, false, false, "zh-CN");
    assert.ok(dm.includes(name));
    assert.equal(dm.includes("文件夹"), provider !== "codex");
    assert.equal(dm.includes("无法接入"), provider === "antigravity");
    assert.ok(!dm.includes("群专用"));
    assert.match(policy.nativeSessionHint(provider, true, false, "zh-CN"), /群专用对话/);
    assert.match(policy.nativeSessionHint(provider, true, true, "en"), /Resumed.*dedicated group/);
    assert.match(policy.nativeSessionHint(provider, true, true, "zh-CN", false), /已关联，发消息后继续.*群专用/);
    assert.match(policy.nativeSessionHint(provider, false, true, "zh-CN", true), /已接上电脑对话.*避免两端同时发送/);
    assert.doesNotMatch(dm, /CLI|命令行|原生会话/);
    assert.doesNotMatch(policy.nativeSessionHint(provider, false, true, "en", false), /link an idle CLI/);
  }
  assert.equal(policy.nativeSessionHint("unknown", true, false, "zh-CN"), "");
});

test("Harmony hides stale or unavailable subscription and quota data", () => {
  for (const status of ["connected", "authenticated_subscription", "authenticated_other"]) {
    const current = { status, plan:"fixture", quota:[{}] };
    assert.ok(policy.hasCurrentUsage(current, true));
    assert.ok(!policy.hasCurrentUsage(current, false));
    assert.ok(!policy.hasCurrentUsage({ ...current, stale:true }, true));
  }
  for (const status of ["login_required", "configuration_required", "not_installed", "connection_failed", "timeout", "unknown"]) {
    assert.ok(!policy.hasCurrentUsage({ status, plan:"fixture", quota:[{}] }, true));
  }
});

test("Harmony previews approval for a unique agent and folder only, without repinning a group target", () => {
  const first = { ...scope, grantVersion: 2 };
  const other = { ...first, agentId: "qoder", workspaceId: "b" };
  const secondFolder = { ...first, workspaceId: "c" };
  const select = (mentions=[], selected, rows=[first, other], agents=["codex", "qoder"]) =>
    policy.groupPreviewTarget(rows, agents, mentions.map(memberId => ({
      kind: memberId==="all" ? "all" : "member", memberId,
    })), selected);
  assert.equal(select(), undefined);
  assert.equal(select(["all"]), undefined);
  assert.equal(select(["codex"]), first);
  assert.equal(select(["codex","qoder"]), undefined);
  assert.equal(select(["qoder"], first), undefined);
  assert.equal(select(["codex"], undefined, [first, secondFolder]), undefined);
  assert.equal(select([], first), first);
  assert.equal(select([], first, [secondFolder]), undefined);
  assert.equal(select([], first, [{...first,grantVersion:3}]), undefined);
  assert.equal(select([], undefined, [first], ["codex"]), first);
  assert.equal(select([], undefined, [first]), undefined);
});

test("Harmony routes account help, chat prompts and review shortcuts to their own screens",async()=>{
  const index=await readFile(base+"pages/Index.ets","utf8");
  const login=index.slice(index.indexOf("@Builder private loginForm"),index.indexOf("private listMuted"));
  assert.doesNotMatch(login,/服务器设置|Server settings/);
  assert.match(login,/goDetail\('connection-help'\)/);
  assert.match(index,/private connectionHelp\(\)[\s\S]*goDetail\('connection'\)/);
  assert.match(index,/placeholder:this\.channel\(\)\?\.kind==='direct'\?this\.label\('发送私信/);
  assert.match(index,/this\.channelId\+'\|'\+member\.id[\s\S]*member\.provider/);
  const methods=index.slice(index.indexOf("private showPendingApprovals("),index.indexOf("@Builder private content()"));
  const {outputText}=ts.transpileModule("export class View{"+methods+"}", {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  });
  const exports={};
  vm.runInNewContext(outputText,{exports},{timeout:1000});
  const header=(extra)=>Object.assign(new exports.View(),{
    page:"messages",data:{me:{computerPending:1}},targetMenu:false,detail:"",
  },extra).showPendingApprovals();
  assert.equal(header({}),true);
  assert.equal(header({page:"notifications"}),false);
  assert.equal(header({targetMenu:true}),false);
  assert.equal(header({detail:"computer-approvals"}),false);
  assert.equal(header({detail:"chat-approvals"}),true);
  assert.equal(header({data:{me:{computerPending:0}}}),false);
  const work=await readFile(base+"components/WorkSessions.ets","utf8");
  assert.doesNotMatch(work,/已压缩|轮对话|命令行/);
  assert.match(work,/if\(this\.showVaultHelp\)/);
  assert.match(work,/密码只在电脑上填写。请勿发到聊天或写入记忆/);
});

test("Harmony work-session scope follows the selected project and isolates chat only and unrelated agents", () => {
  const targets = [scope, { ...scope, agentId: "qoder", workspaceId: "qa" }];
  assert.equal(policy.initialWorkspace(targets, "codex", "", false), "work");
  assert.equal(policy.initialWorkspace(targets, "codex", "work", true), "");
  assert.equal(policy.initialWorkspace(targets, "codex", "qa", false), "");
  assert.equal(policy.initialWorkspace(targets, "qoder", "work", false), "");
  assert.equal(policy.initialWorkspace([...targets, { ...scope, workspaceId: "two" }], "codex", "", false), "");
  assert.equal(policy.workPath(scope), "/work-sessions?channelId=group&agentId=codex&workspaceId=work");
  assert.match(policy.workPath({ ...scope, agentId: "x&y" }), /agentId=x%26y&/);
  assert.equal(policy.validWorkState(state, false), false);
  assert.equal(policy.validWorkState({ ...state, currentId: "other" }, true), false);
});

test("Harmony session edits only post the selected field and current revision, with disjoint personal and shared scopes", () => {
  const save = (field, value, page = state) => policy.workUpdate(scope, page, "save", "s1", field, value);
  const baseBody = { ...scope, revision: state.revision, action: "save", id: "s1" };
  assert.deepEqual(plain(save("notes", " Next step ")), { ...baseBody, notes: "Next step" });
  assert.deepEqual(plain(save("sharedNotes", "")), { ...baseBody, sharedNotes: "" });
  assert.equal(save("notes", "A"), undefined);
  assert.equal(save("sharedNotes", "x", { ...state, canEditShared: false }), undefined);
  assert.equal(save("personalNotes", "x", { ...state, canEditPersonal: true }), undefined);
  const direct = { ...state, group: false, canEditPersonal: true };
  assert.deepEqual(plain(save("personalNotes", "mine", direct)), { ...baseBody, personalNotes: "mine" });
  assert.deepEqual(plain(save("sharedNotes", "project", direct)), { ...baseBody, sharedNotes: "project" });
  assert.equal(policy.workUpdate({ ...scope, workspaceId: "" }, direct, "save", "s1", "sharedNotes", "unbound"), undefined);
  assert.equal(save("title", "  "), undefined);
  assert.equal(save("notes", "a".repeat(1801)), undefined);
  assert.equal(save("summary", "override"), undefined);
  assert.equal(save("nativeThread", "override"), undefined);
});

test("Harmony user can create, resume, compact and delete an inactive work session only", () => {
  const change = (action, id, title = "") => policy.workUpdate(scope, state, action, id, "create", title);
  assert.deepEqual(plain(change("create", "", "Project")), { ...scope, revision: state.revision, action: "create", title: "Project" });
  assert.equal(change("create", "", "a".repeat(51)), undefined);
  assert.equal(change("delete", "s1"), undefined);
  assert.equal(change("delete", "s2").id, "s2");
  assert.equal(policy.workUpdate(scope, { ...state, sessions: [state.sessions[0], { id: "s2", linked: true }] }, "delete", "s2"), undefined);
  assert.equal(change("select", "s2").id, "s2");
  assert.equal(change("compact", "s1").id, "s1");
  assert.equal(change("compact", "s2"), undefined);
  assert.equal(change("bind", "s1"), undefined);
  assert.equal(change("select", "other"), undefined);
});

test("Harmony session payloads round-trip with a temporary server, preserving group notes across agents and rejecting stale edits", async (t) => {
  const f = await platformFixture(t);
  const group = { channelId: f.channel, workspaceId: "", agentId: "agent-codex" };
  const call = async (route, body) => {
    const res = await f.owner(route, body ? "POST" : "GET", body);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data;
  };
  const first = await call(policy.workPath(group));
  assert.ok(policy.validWorkState(first, true));
  const newSession = policy.workUpdate(group, first, "create", "", "", "Development");
  const page = await call("/work-sessions", newSession);
  assert.notEqual(page.currentId, first.currentId);
  assert.equal((await f.owner("/work-sessions", "POST", newSession)).status, 409);
  const notes = policy.workUpdate(group, page, "save", page.currentId, "sharedNotes", "Build beta");
  const saved = await call("/work-sessions", notes);
  assert.equal(saved.sharedNotes, "Build beta");
  const teammate = await call(policy.workPath({ ...group, agentId: "agent-antigravity" }));
  assert.equal(teammate.sharedNotes, "Build beta");
  assert.notEqual(teammate.currentId, saved.currentId);
  const previous = await call("/work-sessions", policy.workUpdate(group, saved, "select", first.currentId));
  assert.equal(previous.currentId, first.currentId);
  const restored = await call("/work-sessions", policy.workUpdate(group, previous, "delete", saved.currentId));
  assert.equal(restored.sessions.length, 1);
});

test("Harmony group handoffs bind both grants and the rule revision, require independent confirmations and reject stale decisions", () => {
  const edge = { fromAgentId: "qoder", fromGrantVersion: 9, enabled: false, version: 0, autoApprove: false, canAutoApprove: false };
  const target = { ...scope, isOwner: true, grantVersion: 3, handoffs: [edge], autoApprove: true };
  const body = policy.handoffChange("group", target, edge, true, false);
  assert.ok(policy.matchHandoff(target, body));
  assert.equal(body.confirmHandoff, true);
  assert.equal(body.confirmAutoApprove, false);
  assert.equal(policy.handoffChange("group", target, edge, true, true), undefined);
  assert.equal(policy.handoffChange("dm", target, edge, true, false), undefined);
  assert.equal(policy.matchHandoff({ ...target, isOwner: false }, body), false);
  for (const field of ["grantVersion", "fromGrantVersion", "version"]) {
    assert.equal(policy.matchHandoff(target, { ...body, [field]: 48 }), false);
  }
  const allowed = { ...edge, canAutoApprove: true, enabled: true, version: 1 };
  const updated = { ...target, handoffs: [allowed] };
  const auto = policy.handoffChange("group", updated, allowed, true, true);
  assert.ok(policy.matchHandoff(updated, auto));
  assert.equal(policy.matchHandoff(updated, { ...auto, confirmAutoApprove: false }), false);
  assert.equal(policy.handoffChange("group", updated, allowed, false, true), undefined);
  assert.equal(policy.handoffChange("group", updated, allowed, false, false).enabled, false);
  for (const reason of ["manual", "earlier_task", "handoff", "other_member"]) {
    assert.ok(policy.approvalExplanation(reason, "en"));
    assert.match(policy.approvalExplanation(reason, "zh-CN"), /[\u3400-\u9fff]/);
  }
  assert.equal(policy.approvalExplanation("unknown", "en"), "");
});
