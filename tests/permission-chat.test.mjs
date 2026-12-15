import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { platformFixture } from "./fixtures/platform.mjs";
import { createDesktopComputer } from "../desktop/computer.mjs";
import { createDesktopChat } from "../desktop/chat.mjs";

const modelReply = "这是普通讨论的模拟回答。";

async function permissionChat(t) {
  const f = await platformFixture(t);
  async function call(path, method, body) {
    const { status, data } = await f.owner(path, method, body);
    assert.ok(
      status >= 200 && status < 300,
      path + ": " + status + " " + (data.error || ""),
    );
    return data;
  }
  const codex = (await call("/state")).members.find(
    (m) => m.kind === "agent" && m.provider === "codex",
  );
  const { id: channel } = await call("/channels", "POST", {
    name: "权限问答测试群",
    kind: "group",
    members: [codex.id],
  });
  const installationId = randomUUID();
  const snapshot = {
    provider: "codex",
    status: "authenticated_subscription",
    plan: "fixture",
    models: [{ id: "fixture", name: "Fixture", isDefault: true }],
    quota: [{ id: "fixture", primary: { remainingPercent: 80 } }],
    capturedAt: new Date().toISOString(),
    allowExtraCost: false,
  };
  await call("/client-devices", "POST", {
    id: installationId,
    name: "Fixture PC",
    kind: "desktop",
    platform: "Windows",
  });
  await call("/agent-profiles/desktop-sync", "POST", {
    installationId,
    chatProtocol: 1,
    computerProtocol: 1,
    mcpProtocol: 1,
    chatProviders: ["codex"],
    snapshots: [snapshot],
  });
  const root = join(f.dir, "isolated-folder");
  const dataDir = join(f.dir, "desktop");
  await mkdir(root);
  const unexpected = [];
  const reject = (action) => {
    unexpected.push(action);
    assert.fail("No desktop effects expected: " + action);
  };
  const computer = createDesktopComputer({
    installationId,
    dataDir,
    origin: "http://127.0.0.1:" + f.app.server.address().port,
    chooseDirectory: async () => root,
    confirmDirectory: async () => true,
    request: (path, method, body) =>
      path === "/state" || /^\/computer\/runs\/[a-f0-9-]+$/.test(path)
        ? call(path, method, body)
        : reject(path),
    commandRunner: () => reject("command"),
  });
  t.after(() => computer.stop());
  const picked = await computer.pick(channel);
  // Only the coordinator's display path is Windows-specific on non-Windows CI.
  const workspace = await call(
    "/computer/workspaces",
    "POST",
    process.platform === "win32"
      ? picked
      : { ...picked, path: "D:\\isolated-folder" },
  );
  const rights = { read: true, write: true, execute: true, mcp: true };
  const grant = await call(
    "/computer/workspaces/" + workspace.id + "/grants/" + codex.id,
    "PUT",
    { version: 0, rights },
  );
  const pending = (await call("/computer/pending")).grants.find(
    (g) => g.id === grant.id,
  );
  assert.deepEqual(pending.rights, rights);
  // The fixture owner establishes an initial grant, never an operation approval.
  await call("/computer/grants/" + pending.id + "/decision", "POST", {
    version: pending.version,
    decision: "approve",
  });
  const calls = [];
  const chat = createDesktopChat({
    dataDir,
    computer,
    find: async () => "fixture-only",
    discover: async () => snapshot,
    communicate: () => reject("private message"),
    transport: async ({ sourceMessageId }) => {
      calls.push(sourceMessageId);
      return {
        ok: true,
        read: true,
        body: JSON.stringify({ action: "reply", body: modelReply }),
      };
    },
  });
  const messages = "/channels/" + channel + "/messages";
  async function ask(body) {
    const mentions = body.startsWith("@Codex ")
      ? [{ kind: "member", memberId: codex.id, start: 0, end: "@Codex".length }]
      : [];
    const sent = await call(messages, "POST", {
      requestId: randomUUID(),
      body,
      mentions,
      attachments: [],
    });
    const { job } = await call("/discussions/claim", "POST", {
      installationId,
    });
    assert.equal(job.agentId, codex.id);
    assert.equal(job.sourceMessageId, sent.id);
    assert.equal(job.computerAccess.localId, picked.localId);
    assert.deepEqual(job.computerAccess.rights, rights);
    const source = job.context.find((m) => m.id === sent.id);
    assert.equal(source.sender_id, f.user.id);
    assert.deepEqual(source.mentions, mentions);
    const answer = await chat(job);
    assert.equal(answer.ok, true, answer.reason);
    assert.deepEqual(unexpected, []);
    await call("/discussions/" + job.id + "/complete", "POST", {
      installationId,
      leaseId: job.leaseId,
      ...answer,
    });
    const reply = (await call(messages)).at(-1);
    assert.equal(reply.sender_id, codex.id);
    assert.equal(reply.body, answer.body);
    assert.deepEqual((await call("/computer/pending")).operations, []);
    assert.deepEqual(await readdir(root), []);
    return { id: sent.id, body: reply.body };
  }
  return { ask, calls };
}

test("a Codex permission request and follow-up use the approved group grant without model calls or desktop operations", async (t) => {
  const { ask, calls } = await permissionChat(t);
  const request = await ask("@Codex 请求一下权限我给你开启");
  const reply = await ask("@Codex 可以了吗？");
  assert.deepEqual(calls, []);
  assert.match(request.body, /浏览器/);
  assert.match(request.body, /审批/);
  assert.match(reply.body, /浏览器/);
  assert.match(reply.body, /审批/);
});

test("可以了吗？ without permission context remains a normal model turn even in an authorized project", async (t) => {
  const { ask, calls } = await permissionChat(t);
  const reply = await ask("可以了吗？");
  assert.deepEqual(calls, [reply.id]);
  assert.equal(reply.body, modelReply);
});
