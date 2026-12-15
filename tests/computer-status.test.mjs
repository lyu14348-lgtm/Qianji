import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessQuestion, accessReply } from "../runner/access-status.mjs";
import { computerLoop } from "../runner/computer-loop.mjs";
import {
  computerFailure,
  createDesktopComputer,
} from "../desktop/computer.mjs";

const row = (seq, body, extra = {}) => ({
  id: "msg" + seq,
  seq,
  senderKind: "human",
  sender_id: "me",
  channel_id: "project",
  body,
  created: new Date(seq * 1000).toISOString(),
  ...extra,
});
const turn = (context, source = context.at(-1)) => ({
  id: "job",
  leaseId: "lease",
  sourceMessageId: source.id,
  channelId: "project",
  agentId: "codex",
  requesterId: "me",
  context,
});
test("access follow-ups stay within the human, agent, time window and topic", () => {
  const q = row(1, "你们可以操作我的电脑吗？"),
    follow = row(3, "可以了吗？");
  assert.ok(accessQuestion(turn([q, follow])));
  assert.ok(accessQuestion(turn([row(2, "what permissions do you have?")])).en);
  for (const other of [
    { sender_id: "other" },
    { channel_id: "other" },
    { senderKind: "agent" },
    { attachments: [{}] },
    { mentions: [{ kind: "member", memberId: "other", start: 0, end: 1 }] },
    { created: new Date(-1000000).toISOString() },
  ])
    assert.equal(accessQuestion(turn([{ ...q, ...other }, follow])), null);
  for (const msg of [
    "打开浏览器访问 example.org",
    "查看权限，然后修改文件",
    "不要申请权限",
    "可以了吗？",
    "给文档加权限说明",
    "能读文件吗？读取 a.txt",
  ])
    assert.equal(accessQuestion(turn([row(1, msg)])), null);
  assert.equal(accessQuestion(turn([q, row(2, "设计稿"), follow])), null);
  const denied = accessReply(
    { en: false, request: true },
    { rights: { read: true } },
  );
  assert.match(denied.body, /未开启：编辑文件、运行命令、操作浏览器/);
  assert.match(denied.body, /没有发起审批/);
  assert.match(accessReply({ en: false }, null).body, /没有关联/);
});
test("all 16 grant combinations match the schema and do not switch the source request", async () => {
  const names = {
    read: ["list_files", "read_file"],
    write: ["write_file"],
    execute: ["run_command"],
    mcp: ["mcp_list_tools", "mcp_call_tool"],
  };
  for (let mask = 0; mask < 16; mask++) {
    const rights = Object.fromEntries(
      Object.keys(names).map((k, i) => [k, !!(mask & (1 << i))]),
    );
    const src = row(1, "current"),
      later = row(2, "later", { fingerprint: "do_not_send" });
    const expected = [
      "reply",
      "send_private_message",
      ...Object.keys(names)
        .filter((k) => rights[k])
        .flatMap((k) => names[k]),
    ];
    await computerLoop({
      job: {
        ...turn([src, later], src),
        computerAccess: { rights, name: "folder", localId: "private_id" },
        mcpServers: [{ name: "fixture" }],
      },
      authorize: async () => {},
      communicate: async () => assert.fail(),
      operate: async () => assert.fail(),
      complete: async ({ context, outputSchema }) => {
        const input = JSON.parse(context[0].body);
        assert.deepEqual(input.computerAccess.rights, rights);
        assert.deepEqual(input.capabilities, expected);
        assert.deepEqual(outputSchema.properties.action.enum, expected);
        assert.equal(input.sourceMessage.body, "current");
        assert.equal(input.mcpServers.length, Number(rights.mcp));
        assert.doesNotMatch(context[0].body, /do_not_send|private_id/);
        return { ok: true, read: true, body: '{"action":"reply","body":"OK"}' };
      },
    });
  }
});
test("large tool result trims only old conversation and does not repeat operations", async () => {
  let calls = 0,
    ops = 0;
  const result = await computerLoop({
    job: {
      ...turn([row(1, "x".repeat(14700)), row(2, "read")]),
      computerAccess: { rights: { read: true } },
    },
    authorize: async () => {},
    operate: async () => {
      ops++;
      return { content: "z".repeat(4000) };
    },
    complete: async ({ context }) => {
      const info = JSON.parse(context[0].body);
      assert.equal(info.sourceMessage.body, "read");
      if (++calls === 1)
        return {
          ok: true,
          read: true,
          body: '{"action":"read_file","path":"a.txt"}',
        };
      assert.ok(context.at(-1).body.includes("z".repeat(4000)));
      return { ok: true, read: true, body: '{"action":"reply","body":"done"}' };
    },
  });
  assert.equal(result.body, "done");
  assert.equal(ops, 1);
});
test("authorization, folder, software and receipt failures never disclose raw exceptions", () => {
  for (const [phase, code, reason] of [
    ["access", "AUTHORITY_CHANGED_409", "permission_revoked"],
    ["access", "AUTHORITY_CHANGED_403", "service_rejected"],
    ["planning", "OPERATION_NOT_GRANTED", "tool_not_granted"],
    ["planning", "SENSITIVE_INPUT_BLOCKED", "sensitive_input_blocked"],
    ["preparation", "PATH_OUTSIDE_WORKSPACE", "workspace_boundary"],
    ["preparation", "LINK_FORBIDDEN", "workspace_boundary"],
    ["preparation", "PATH_FORBIDDEN", "workspace_boundary"],
    ["access", "LOGIN_REQUIRED", "login_required"],
    ["access", "timeout", "access_check_failed"],
    ["workspace", "WORKSPACE_CHANGED", "workspace_unavailable"],
    ["preparation", "EXECUTABLE_NOT_FOUND", "program_unavailable"],
    ["receipt", "AUTHORITY_CHANGED_409", "operation_uncertain"],
    ["approval", "APPROVAL_EXPIRED", "approval_expired"],
    ["operation", "FILE_CHANGED", "file_unavailable"],
    ["operation", "MCP_TOOL_FAILED", "software_failed"],
    ["operation", "do not return this", "execution_failed"],
  ])
    assert.equal(computerFailure(Error(code), phase), reason);
});
test("after approval, both foreground and background validation stop before dispatch and keep the rejection category", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dataDir = await mkdtemp(join(tmpdir(), "tb-recheck-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const root = join(dataDir, "work"),
    program = join(dataDir, "fixture.exe");
  await mkdir(root);
  await writeFile(program, "non-executable test fixture");
  const access = {
    localId: "",
    ownerId: "me",
    channelId: "project",
    grantId: "g",
    version: 1,
    rights: { execute: true },
  };
  let granted = false,
    background = false,
    failure = "",
    attempts = 0,
    consumed = 0,
    launches = 0;
  const computer = createDesktopComputer({
    dataDir,
    installationId: "device",
    origin: "https://fixture.invalid",
    chooseDirectory: async () => root,
    confirmDirectory: async () => true,
    commandRunner: async () => {
      launches++;
      throw Error("unexpected launch");
    },
    request: async (path) => {
      if (path === "/state")
        return { me: { id: "me" }, channels: [{ id: "project" }] };
      if (path === "/computer/runs/job") {
        if (granted) {
          attempts++;
          throw Error(failure);
        }
        return access;
      }
      if (path === "/computer/runs/job/operations")
        return { id: "operation", state: "pending" };
      if (path === "/computer/operations/operation") {
        granted = true;
        if (background) {
          t.mock.timers.tick(2500);
          await new Promise((resolve) => setImmediate(resolve));
        }
        return { state: "approved" };
      }
      if (path.endsWith("/consume")) consumed++;
      throw Error("unexpected endpoint");
    },
  });
  access.localId = (await computer.pick("project")).localId;
  const job = { ...turn([row(1, "测试")]), computerAccess: access };
  for (const poll of [true, false]) {
    background = poll;
    for (const [code, expected] of [
      ["AUTHORITY_CHANGED_401", "login_required"],
      ["AUTHORITY_CHANGED_409", "permission_revoked"],
      ["fetch failed", "access_check_failed"],
      ["AUTHORITY_CHANGED_403", "service_rejected"],
    ]) {
      granted = false;
      failure = code;
      attempts = 0;
      const result = await computer.execute(job, async () => ({
        ok: true,
        read: true,
        body: JSON.stringify({
          action: "run_command",
          program,
          args: [],
          cwd: ".",
        }),
      }));
      assert.equal(attempts, 1);
      assert.equal(consumed, 0);
      assert.equal(launches, 0);
      assert.equal(
        result.reason,
        expected,
        code + (poll ? " poll" : " foreground"),
      );
    }
  }
});
if (process.platform === "win32")
  test("MCP alias only resolves locally; denial prevents launch", async (t) => {
    const dataDir = await mkdtemp(join(tmpdir(), "tb-approvals-")),
      root = join(dataDir, "work");
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    await mkdir(root);
    let localId,
      requestBody,
      launches = 0;
    const access = () => ({
      localId,
      ownerId: "me",
      channelId: "project",
      grantId: "g",
      version: 1,
      rights: { mcp: true },
    });
    const computer = createDesktopComputer({
      dataDir,
      installationId: "device",
      origin: "https://fixture.invalid",
      chooseDirectory: async () => root,
      confirmDirectory: async () => true,
      commandRunner: async () => {
        launches++;
        throw Error("unexpected");
      },
      request: async (path, _method, b) => {
        if (path === "/state")
          return { me: { id: "me" }, channels: [{ id: "project" }] };
        if (path === "/computer/runs/job") return access();
        if (path === "/computer/runs/job/operations") {
          requestBody = b;
          return { id: "example", state: "pending" };
        }
        if (path === "/computer/operations/example") return { state: "denied" };
        throw Error("unexpected endpoint");
      },
    });
    localId = (await computer.pick("project")).localId;
    const job = { ...turn([row(1, "打开指定网址")]), computerAccess: access() };
    const answer = await computer.execute(job, async ({ context }) => {
      const input = JSON.parse(context[0].body),
        server = input.mcpServers[0];
      assert.equal(server.program, "three-body:windows");
      assert.ok(server.tools.includes("open_url"));
      assert.doesNotMatch(context[0].body, /powershell|\.ps1/i);
      return {
        ok: true,
        read: true,
        body: JSON.stringify({
          action: "mcp_call_tool",
          program: server.program,
          args: server.args,
          cwd: ".",
          tool: "open_url",
          input: JSON.stringify({ url: "https://example.org/" }),
        }),
      };
    });
    assert.equal(answer.reason, "approval_denied");
    assert.equal(requestBody.kind, "mcp");
    assert.match(requestBody.summary.program, /powershell\.exe$/i);
    assert.match(requestBody.summary.args.at(-1), /windows-mcp\.ps1/);
    assert.equal(
      requestBody.summary.mcp.params.arguments.url,
      "https://example.org/",
    );
    assert.equal(launches, 0);
  });
