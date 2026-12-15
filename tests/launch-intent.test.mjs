import test from "node:test";
import assert from "node:assert/strict";
import { computerLoop } from "../runner/computer-loop.mjs";
import { launchIntent } from "../runner/launch-intent.mjs";
function request(body) {
  return {
    agentId: "codex",
    sourceMessageId: "task",
    context: [{ body: "read a file" }, { id: "task", body }],
    computerAccess: {
      rights: { mcp: true, read: true, execute: true, write: true },
    },
    mcpServers: [
      {
        program: "three-body:windows",
        tools: ["open_url", "launch_app", "list_windows"],
      },
    ],
  };
}
const url = "https://example.org/one";
const invoke = { tool: "three_body_open_url", args: { url } };
const authorize = async () => {};
const accepted = (verified) => ({
  ok: true,
  result: {
    content: [
      { type: "text", text: JSON.stringify({ requested: true, verified }) },
    ],
  },
});
test("standalone launches narrow existing grants only, never questions or compound tasks", () => {
  const job = request("");
  for (const text of [
    "请打开浏览器访问 " + url,
    "打开浏览器搜索百度",
    "打开浏览器搜索上海天气",
    "打开百度",
    "open " + url,
  ])
    assert.equal(launchIntent({ body: text }, job)?.kind, "browser", text);
  for (const text of [
    "你能打开浏览器吗？",
    "不要打开记事本",
    "打开浏览器搜索百度然后截图",
    "打开计算器并计算5+5",
    "打开浏览器访问 " + url + " 再点击登录",
    "他说打开百度",
    "打开百度？",
  ])
    assert.equal(launchIntent({ body: text }, job), undefined, text);
  assert.equal(launchIntent({ body: "打开计算器" }, {}), undefined);
  assert.equal(
    launchIntent({ body: "打开计算器", attachments: [{}] }, job),
    undefined,
  );
  assert.equal(
    launchIntent({ body: "打开计算器" }, { ...job, discussionDepth: 1 }),
    undefined,
  );
});
test("group mention exposes one tool and two callbacks cannot launch twice or read windows", async () => {
  const job = request("@Codex 打开浏览器搜索百度");
  job.context[1].mentions = [
    { start: 0, end: 6, memberId: "codex", kind: "member" },
  ];
  let called = 0;
  const answer = await computerLoop({
    job,
    nativeTools: true,
    authorize,
    operate: async (a) => {
      called++;
      assert.equal(a.tool, "open_url");
      return accepted(false);
    },
    complete: async ({ context, dynamicTools, onToolCall }) => {
      assert.deepEqual(
        dynamicTools.map((x) => x.name),
        [invoke.tool],
      );
      assert.deepEqual(context[0].conversation, []);
      await onToolCall({
        tool: invoke.tool,
        args: { url: "https://www.baidu.com/s?wd=百度" },
      });
      assert.equal((await onToolCall(invoke)).ok, false);
      return { ok: true, body: "页面已加载完毕" };
    },
  });
  assert.equal(called, 1);
  assert.match(answer.body, /尚未确认/);
});
test("missing software grant, no request and incomplete receipts never become success", async () => {
  const job = request("帮我在电脑上打开计算器。");
  let turns = 0;
  const args = {
    job,
    authorize,
    nativeTools: true,
    operate: async () => assert.fail(),
    complete: async () => {
      turns++;
      return { ok: true, body: "已打开" };
    },
  };
  job.computerAccess.rights.mcp = false;
  assert.equal((await computerLoop(args)).reason, "software_access_missing");
  assert.equal(turns, 0);
  job.computerAccess.rights.mcp = true;
  assert.equal((await computerLoop(args)).reason, "software_not_requested");
  assert.equal(turns, 2);
  const r = await computerLoop({
    ...args,
    operate: async () => ({ ok: true }),
    complete: async ({ onToolCall }) => {
      await onToolCall({
        tool: "three_body_launch_app",
        args: { app: "calculator" },
      });
      return { ok: true, body: "ok" };
    },
  });
  assert.equal(r.reason, "operation_uncertain");
});
test("explicit target cannot be substituted and refused actions are final", async () => {
  const job = request("打开浏览器访问 " + url);
  let count = 0;
  const args = {
    job,
    authorize,
    nativeTools: true,
    operate: async () => {
      count++;
      throw Error("APPROVAL_DENIED");
    },
  };
  const run = (call) =>
    computerLoop({
      ...args,
      complete: async ({ onToolCall }) => {
        await onToolCall(call);
        return { ok: true, body: "ok" };
      },
    });
  await assert.rejects(
    run({ ...invoke, args: { url: "https://example.org/another" } }),
    /ACTION_INVALID/,
  );
  await assert.rejects(
    run({ tool: "three_body_read_file", args: { path: "data" } }),
    /OPERATION_NOT_GRANTED/,
  );
  assert.equal(count, 0);
  await assert.rejects(run(invoke), /APPROVAL_DENIED/);
  assert.equal(count, 1);
});
test("structured CLI is held to the same Windows app, tool, and receipt rules", async () => {
  const job = request("打开记事本");
  const action = {
    action: "mcp_call_tool",
    program: "three-body:windows",
    tool: "launch_app",
    input: '{"app":"notepad"}',
  };
  const run = (extra) =>
    computerLoop({
      job,
      authorize,
      operate: async (a) => {
        assert.equal(a.cwd, ".");
        return accepted(true);
      },
      complete: async () => ({
        ok: true,
        body: JSON.stringify({ ...action, ...extra }),
      }),
    });
  await assert.rejects(run({ program: "unrelated" }), /OPERATION_NOT_GRANTED/);
  await assert.rejects(
    run({ input: '{"app":"calculator"}' }),
    /ACTION_INVALID/,
  );
  assert.match((await run({})).body, /记事本.*可见/);
});
