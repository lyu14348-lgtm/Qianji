import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { computerLoop } from "../runner/computer-loop.mjs";
import { codexChat } from "../runner/providers/codex-chat.mjs";
import { createDesktopComputer } from "../desktop/computer.mjs";
import { createDesktopChat } from "../desktop/chat.mjs";
import { toolObservation } from "../runner/computer-tools.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const command = resolve("tests/fixtures/computer-tool-provider.mjs");
test("print providers keep the latest observation and all action receipts over several large turns", async () => {
  let count = 0;
  const answer = await computerLoop({
    job: { ...project, provider: "qoder" },
    authorize: async () => {},
    operate: async () => ({
      ok: true,
      result: { detail: "x".repeat(5000), marker: ++count },
    }),
    complete: async ({ context }) => {
      if (count === 5) {
        assert.equal(context.filter((m) => m.role === "tool").length, 5);
        assert.match(context[2].body, /earlierDetailsOmitted/);
        assert.equal(JSON.parse(context.at(-1).body).result.marker, 5);
      }
      return {
        ok: true,
        read: true,
        body: JSON.stringify(
          count < 5
            ? { action: "mcp_call_tool", tool: "inspect_window" }
            : { action: "reply", body: "done" },
        ),
      };
    },
  });
  assert.equal(answer.body, "done");
  assert.equal(count, 5);
});
const project = {
  id: "job",
  agentId: "agent",
  requesterId: "person",
  name: "Codex",
  provider: "codex",
  context: [{ id: "source", body: "fixture request" }],
  sourceMessageId: "source",
  computerAccess: { ownerId: "person", rights: { read: true, mcp: true } },
  mcpServers: [
    { program: "three-body:windows", tools: ["open_url", "list_windows"] },
  ],
};
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), "tb-native-tool-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function run(t, model, options, timeoutMs = 5000) {
  const cwd = await temporary(t);
  return computerLoop({
    nativeTools: true,
    job: project,
    complete: (opts) => codexChat({ command, cwd, model, timeoutMs, ...opts }),
    authorize: async () => {},
    operate: async () => assert.fail("unexpected operation"),
    handoff: async () => assert.fail("unexpected handoff"),
    ...options,
  });
}

test("one invalid argument can be corrected before dispatch, but two errors stop without effects", async (t) => {
  const paths = [];
  const options = {
    handoff: async (action) => {
      paths.push(action.path);
      return { ok: true };
    },
  };
  const result = await run(t, "repair", options);
  assert.equal(result.body, "sent");
  await assert.rejects(run(t, "malformed", options), /ACTION_INVALID/);
  assert.deepEqual(paths, ["result.pdf"]);
});
test("large Windows receipts keep visible login targets and command exits without overflowing print mode", () => {
  const elements = Array.from({ length: 200 }, (_, i) => ({
    name: "nested".repeat(20),
    type: "ControlType.Pane",
    id: "1." + i,
    offscreen: true,
  }));
  elements.push({ name: "Phone number", type: "ControlType.Edit", id: "7.89" });
  const receipt = toolObservation(
    { action: "mcp_call_tool", program: "three-body:windows" },
    {
      ok: true,
      result: {
        content: [
          { type: "text", text: JSON.stringify({ handle: "2", elements }) },
        ],
      },
    },
    false,
  );
  assert.equal(receipt.result.handle, "2");
  assert.ok(receipt.result.omitted > 0);
  assert.ok(
    receipt.result.elements.some(
      (e) => e.id === "7.89" && e.name === "Phone number",
    ),
  );
  assert.ok(JSON.stringify(receipt).length < 6400);
  const commandResult = toolObservation(
    { action: "run_command" },
    { ok: true, result: { stdout: "x".repeat(50000), exitCode: 17 } },
    false,
  );
  assert.equal(commandResult.result.exitCode, 17);
  assert.equal(commandResult.result.truncated, true);
});
if (process.platform === "win32")
  test("Windows UI labels preserve purpose without exposing a phone number or verification code", async () => {
    const script = `$src=[IO.File]::ReadAllText((Resolve-Path desktop/windows-mcp.ps1))
  . ([ScriptBlock]::Create($src.Substring($src.IndexOf('function Get-InputPurpose'),$src.IndexOf('function Inspect')-$src.IndexOf('function Get-InputPurpose'))))
  Get-MaskedLabel '验证码 246893' $true
  Get-MaskedLabel 'Phone +1 555 123 0000' $true
  Get-MaskedLabel 'Confirm'
  Get-MaskedLabel 'SMS 246893'
  Get-MaskedLabel 'https://example.org/?token=sensitive'`;
    const { stdout } = await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { windowsHide: true },
    );
    assert.match(stdout, /Verification code/);
    assert.match(stdout, /Phone number/);
    assert.match(stdout, /Confirm/);
    assert.doesNotMatch(stdout, /246893|555|sensitive/);
  });
test("Codex calls the approved tools in one native turn, rejects foreign calls and reuses receipts", async (t) => {
  const actions = [];
  let validations = 0;
  const answer = await run(t, "browser", {
    authorize: async () => {
      validations++;
    },
    operate: async (action) => {
      actions.push(action);
      return { ok: true };
    },
    handoff: async (action) => {
      actions.push(action);
      return { ok: true, answer: "must not reach Codex" };
    },
  });
  assert.equal(answer.body, "sent");
  assert.equal(answer.read, true);
  assert.equal(validations, 4);
  assert.deepEqual(actions, [
    {
      action: "mcp_call_tool",
      program: "three-body:windows",
      cwd: ".",
      args: [],
      tool: "open_url",
      input: '{"url":"https://example.org/"}',
    },
    {
      action: "ask_user",
      tool: "code",
      body: "请本人在官方页面验证",
      input: '{"handle":"42","elementId":"1.3"}',
    },
    { action: "send_file", path: "report.pdf", body: "报告" },
  ]);
});

test("denial aborts Codex and cancels even already queued tool calls", async (t) => {
  const actions = [];
  await assert.rejects(
    run(t, "denied", {
      operate: async (action) => {
        actions.push(action.tool);
        throw Error("APPROVAL_DENIED");
      },
    }),
    /APPROVAL_DENIED/,
  );
  assert.deepEqual(actions, ["open_url"]);
});

test("the CLI reply timeout excludes waiting for the person and resumes the original turn", async (t) => {
  const result = await run(
    t,
    "wait",
    {
      handoff: async () => {
        await sleep(1400);
        return { ok: true };
      },
    },
    1200,
  );
  assert.equal(result.body, "resumed");
});

test("installed desktop route selects native Codex, scopes a real file update, and reads it back", async (t) => {
  const dataDir = await temporary(t),
    root = join(dataDir, "workspace");
  await mkdir(root);
  const access = {
    ownerId: "person",
    channelId: "project",
    grantId: "grant",
    version: 1,
    rights: { write: true, read: true },
  };
  const operations = [];
  const computer = createDesktopComputer({
    dataDir,
    installationId: "pc",
    origin: "https://fixture.invalid",
    chooseDirectory: async () => root,
    confirmDirectory: async () => true,
    request: async (path, _method, b) => {
      if (path === "/state")
        return { me: { id: "person" }, channels: [{ id: "project" }] };
      if (path === "/computer/runs/job") return access;
      if (path === "/computer/runs/job/operations") {
        operations.push(b.kind);
        return { id: "op" + operations.length };
      }
      if (/^\/computer\/operations\/op\d+\/(consume|complete)$/.test(path))
        return { ok: true };
      assert.fail("unexpected call: " + path);
    },
  });
  access.localId = (await computer.pick("project")).localId;
  let reads = 0;
  const chat = createDesktopChat({
    dataDir,
    computer,
    find: async () => command,
    discover: async () => ({
      status: "authenticated_subscription",
      models: [{ id: "files" }],
      quota: [{ primary: { remainingPercent: 100 } }],
    }),
    onRead: () => reads++,
  });
  const answer = await chat({
    ...project,
    model: "files",
    channelId: "dm",
    computerAccess: access,
  });
  assert.equal(answer.body, "read after write", answer.reason);
  assert.equal(reads, 1);
  assert.deepEqual(operations, ["write", "read"]);
  assert.equal(await readFile(join(root, "generated.txt"), "utf8"), "result");
});

test("JSON providers retain handoffs, omit sensitive answers and cannot add ungranted actions", async () => {
  const answers = [
    { action: "ask_user", tool: "question", body: "choose a format" },
    {
      action: "ask_user",
      tool: "phone",
      body: "complete verification",
      input: '{"handle":"7","elementId":"1.2"}',
    },
    { action: "send_file", path: "report.pdf" },
    { action: "reply", body: "finished" },
  ];
  const kinds = [];
  const result = await computerLoop({
    job: { ...project, provider: "qoder" },
    authorize: async () => {},
    complete: async ({ context, outputSchema }) => {
      assert.ok(outputSchema.properties.action.enum.includes("ask_user"));
      assert.doesNotMatch(JSON.stringify(context), /sensitive fixture/);
      if (answers.length === 3) assert.match(context.at(-1).body, /PDF/);
      return { ok: true, read: true, body: JSON.stringify(answers.shift()) };
    },
    handoff: async (a) => {
      kinds.push(a.action);
      return a.tool === "question"
        ? { ok: true, answer: "PDF" }
        : a.tool === "phone"
          ? { ok: true, answer: "sensitive fixture" }
          : { ok: true };
    },
  });
  assert.deepEqual(kinds, ["ask_user", "ask_user", "send_file"]);
  assert.equal(result.body, "finished");
  for (const action of [
    { action: "send_file", path: "x" },
    { action: "ask_user", tool: "code", body: "login" },
  ])
    await assert.rejects(
      computerLoop({
        job: {
          ...project,
          provider: "antigravity",
          computerAccess: { rights: {} },
        },
        authorize: async () => {},
        complete: async () => ({
          ok: true,
          read: true,
          body: JSON.stringify(action),
        }),
        handoff: async () => assert.fail("ungranted request"),
      }),
      /OPERATION_NOT_GRANTED/,
    );
});
