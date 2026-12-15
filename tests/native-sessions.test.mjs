import { test } from "node:test";
import { handoffFixture } from "./fixtures/handoff.mjs";
import { createDesktopComputer } from "../desktop/computer.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createNativeSessions } from "../desktop/native-sessions.mjs";
import { createDesktopChat } from "../desktop/chat.mjs";
import { computerLoop } from "../runner/computer-loop.mjs";
import { accessReply } from "../runner/access-status.mjs";
import { requireSettledTurn } from "../runner/providers/codex-chat.mjs";
import {
  chatContextFits,
  discussionContext,
} from "../runner/providers/chat-context.mjs";

for (const provider of ["codex", "antigravity", "qoder"])
  for (const group of [false, true])
    test(
      "real coordinator + desktop lease recheck and native continuity, " +
        provider +
        " " +
        (group ? "group" : "DM"),
      async (t) => {
        const { call, channel, agent, workspace, installationId, f, issue } =
          await handoffFixture(t, { group, provider });
        const snapshot = {
          provider,
          status:
            provider === "codex" ? "authenticated_subscription" : "connected",
          models: [{ id: "fixture", name: "Fixture", isDefault: true }],
          quota: [{ id: "gemini-fixture", primary: { remainingPercent: 80 } }],
          capturedAt: new Date().toISOString(),
          allowExtraCost: false,
        };
        await call("/agent-profiles/desktop-sync", "POST", {
          installationId,
          chatProtocol: 1,
          computerProtocol: 1,
          mcpProtocol: 1,
          chatProviders: [provider],
          snapshots: [snapshot],
        });
        const dataDir = join(f.dir, "desktop");
        const origin = "http://127.0.0.1:" + f.app.server.address().port;
        const computer = createDesktopComputer({
          dataDir,
          installationId,
          origin,
          request: call,
        });
        t.after(() => computer.stop());
        const options = {
          dataDir,
          installationId,
          origin,
          request: call,
          computer,
          find: async () => resolve("tests/fixtures/session-provider.mjs"),
          discover: async () => snapshot,
        };
        const scope = {
          channelId: channel,
          agentId: agent,
          workspaceId: workspace.id,
        };
        const read = () => call("/work-sessions?" + new URLSearchParams(scope));
        const initial = await read();
        await call("/work-sessions", "POST", {
          ...scope,
          id: initial.currentId,
          action: "save",
          notes: "memory-reference",
          revision: initial.revision,
        });
        const execute = async () => {
          const job = await issue("Continue this task");
          assert.equal(job.session.canResume, true);
          const chat = createDesktopChat(options);
          const reply = await chat(job);
          assert.equal(reply.ok, true, reply.reason);
          assert.equal(reply.sessionStatus.native, true);
          await call("/discussions/" + job.id + "/complete", "POST", {
            installationId,
            leaseId: job.leaseId,
            ...reply,
          });
          return reply.body;
        };
        const a = await execute();
        assert.match(a, /^started:/);
        const next = await read();
        assert.equal(next.sessions[0].native, true);
        assert.equal(await execute(), a.replace("started", "resumed"));
        {
          const session = next.sessions[0];
          const input = {
            ...scope,
            provider: next.provider,
            group,
            id: session.id,
            nativeKey: session.nativeKey,
          };
          const native = createNativeSessions({
            ...options,
            confirm: async ({ group: warning, detail }) => {
              if (warning) assert.match(detail, /群内所有人/);
              return true;
            },
          });
          await assert.rejects(native.list({ ...input, group: !group }));
          const rows = await native.list(input);
          assert.equal(rows.length, 1);
          const [row] = rows;
          assert.deepEqual(Object.keys(row).sort(), [
            "id",
            "title",
            "updatedAt",
          ]);
          const binding = await native.bind({
            ...input,
            threadId: row.id,
          });
          assert.notEqual(binding.nativeThread, row.id);
          if (group) {
            const bad = await f.owner("/work-sessions", "POST", {
              ...input,
              action: "bind",
              revision: next.revision,
              ...binding,
            });
            assert.equal(bad.status, 403);
          }
          const linked = await call("/work-sessions", "POST", {
            ...scope,
            confirmGroup: group,
            id: session.id,
            nativeKey: session.nativeKey,
            action: "bind",
            revision: next.revision,
            ...binding,
          });
          assert.equal(linked.sessions[0].stale, false);
          assert.equal(linked.sessions[0].native, false);
          assert.ok(!JSON.stringify(linked).includes(row.id));
          assert.ok(!JSON.stringify(linked).includes(row.title));
          await assert.rejects(native.unlink(input));
          if (provider === "antigravity") {
            const job = await issue("Confirm account before resuming");
            const declined = await createDesktopChat(options)(job);
            assert.equal(declined.reason, "session_unavailable");
            await call("/discussions/" + job.id + "/complete", "POST", {
              installationId,
              leaseId: job.leaseId,
              ...declined,
            });
            options.confirm = async ({ title, group: warning }) => {
              assert.match(title, /核对 .* 登录账号/);
              assert.equal(warning, group);
              return true;
            };
          }
          assert.equal(await execute(), "resumed:" + row.id);
          assert.equal((await read()).sessions[0].native, true);
          let current = linked;
          if (group) {
            const job = await issue("group roster changes while running");
            const other = provider === "codex" ? "agent-qoder" : "agent-codex";
            const edit = "/channels/" + channel + "/members";
            await call(edit, "POST", { remove: [other], add: [] });
            await call(edit, "POST", { remove: [], add: [other] });
            await call("/discussions/" + job.id + "/complete", "POST", {
              installationId,
              leaseId: job.leaseId,
              read: true,
              ok: true,
              body: "blocked-new-audience",
            });
            assert.equal(
              f.app.db
                .prepare("SELECT state FROM discussion_jobs WHERE id=?")
                .get(job.id).state,
              "session_unavailable",
            );
            assert.equal(
              f.app.db
                .prepare(
                  "SELECT 1 FROM messages WHERE body='blocked-new-audience'",
                )
                .get(),
              undefined,
            );
            current = await read();
            assert.equal(current.sessions[0].stale, true);
            assert.notEqual(current.sessions[0].nativeKey, session.nativeKey);
          } else {
            const other = { ...scope, channelId: f.channel };
            const groupView = await call(
              "/work-sessions?" + new URLSearchParams(other),
            );
            const groupInput = {
              ...other,
              provider,
              group: true,
              id: groupView.currentId,
              nativeKey: groupView.sessions[0].nativeKey,
            };
            assert.deepEqual(await native.list(groupInput), []);
            await assert.rejects(
              native.bind({ ...groupInput, threadId: row.id }),
            );
          }
          const detached = await call("/work-sessions", "POST", {
            ...scope,
            id: session.id,
            nativeKey: current.sessions[0].nativeKey,
            action: "unlink",
            revision: current.revision,
          });
          assert.equal(detached.sessions[0].native, false);
          assert.notEqual(detached.sessions[0].nativeKey, session.nativeKey);
          await native.unlink(input);
          assert.match(await execute(), /^started:/);
        }
      },
    );
async function fixture(t, provider = "codex") {
  const dir = await mkdtemp(join(tmpdir(), "tb-session-test-"));
  t.after(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 125 }),
  );
  const source = {
    id: "source",
    seq: 5,
    channel_id: "chat",
    sender_id: "owner",
    senderKind: "human",
    body: "请继续处理上次未完成的事项",
    mentions: [],
    attachments: [],
  };
  const session = {
    id: "session",
    title: "Fixture",
    nativeKey: "a".repeat(64),
    canResume: true,
    group: false,
    memory: "memory-reference",
    compactCount: 0,
  };
  const access = {
    ownerId: "owner",
    workspaceId: "workspace",
    localId: "folder",
    grantId: "grant",
    version: 1,
    rights: { read: true },
  };
  const job = {
    id: "job",
    leaseId: "lease",
    name: "Demo",
    provider,
    model: "demo",
    sourceMessageId: "source",
    requesterId: "owner",
    channelId: "chat",
    agentId: "agent",
    discussionDepth: 0,
    context: [source],
    computerAccess: access,
    session,
  };
  const config = {
    dataDir: dir,
    origin: "https://example.invalid",
    installationId: "pc",
    confirm: async () => true,
    request: async (path, method, b) => {
      if (path === "/computer/work-session") {
        assert.deepEqual(b, {
          id: session.id,
          channelId: job.channelId,
          workspaceId: access.workspaceId,
          agentId: job.agentId,
          installationId: "pc",
        });
        return {
          provider,
          group: session.group,
          ownerId: access.ownerId,
          localId: access.localId,
          nativeKey: session.nativeKey,
        };
      }
      assert.equal(path, "/computer/runs/job/session");
      assert.equal(method, "POST");
      assert.deepEqual(b, { leaseId: "lease", installationId: "pc" });
      return {
        provider,
        channelId: "chat",
        agentId: "agent",
        requesterId: "owner",
        session,
        sourceMessageId: "source",
        sourceBody: source.body,
      };
    },
    find: async () => resolve("tests/fixtures/session-provider.mjs"),
    discover: async () => ({
      status: provider === "codex" ? "authenticated_subscription" : "connected",
      models: ["demo", "foreign", "busy", "missing"].map((id) => ({
        id,
        name: id,
      })),
      quota: [{ id: "gemini-fixture", primary: { remainingPercent: 95 } }],
    }),
    computer: {
      execute: async (job, complete, communicate, { nativeTools }) =>
        computerLoop({
          job,
          complete,
          nativeTools,
          authorize: async () => {},
          operate: () => assert.fail("unexpected effect"),
        }),
    },
  };
  return {
    chat: (j = job) => createDesktopChat(config)(j),
    job,
    session,
    config,
    access,
  };
}

for (const provider of ["codex", "antigravity", "qoder"]) {
  test(
    provider +
      " resumes its own thread across desktop restarts and isolates new groups",
    async (t) => {
      const { chat, session } = await fixture(t, provider);
      const a = await chat();
      assert.equal(a.ok, true, a.reason);
      assert.equal(a.sessionStatus.native, true);
      assert.match(a.body, /^started:/);
      const b = await chat();
      assert.equal(b.body, a.body.replace("started", "resumed"), b.reason);
      if (provider === "codex") {
        session.compactCount = 1;
        const compact = await chat();
        assert.equal(compact.body, b.body + ":compressed");
        assert.equal(compact.sessionStatus.compacted, true);
        assert.equal((await chat()).body, b.body);
      }
      session.group = true;
      session.nativeKey = "b".repeat(64);
      const c = await chat();
      assert.match(c.body, /^started:/);
      assert.notEqual(c.body, a.body);
    },
  );
}
test("Codex blocks an in-flight turn in a second process and a changed last turn without loading items", async () => {
  const latest = {
    id: "last",
    status: "interrupted",
    completedAt: null,
    itemsView: "notLoaded",
    items: [],
  };
  const rpc = {
    request: async (method, params) => {
      assert.equal(method, "thread/turns/list");
      assert.deepEqual(params, {
        threadId: "target",
        limit: 1,
        sortDirection: "desc",
        itemsView: "notLoaded",
      });
      return { data: [latest] };
    },
  };
  await assert.rejects(requireSettledTurn(rpc, "target"), /SESSION_BUSY/);
  latest.status = "completed";
  latest.completedAt = 30;
  assert.equal(await requireSettledTurn(rpc, "target"), "last");
  await assert.rejects(
    requireSettledTurn(rpc, "target", "different"),
    /SESSION_BUSY/,
  );
  latest.itemsView = "full";
  await assert.rejects(
    requireSettledTurn(rpc, "target"),
    /SESSION_UNAVAILABLE/,
  );
});

test("managed Qoder channels pin the validated account, without listing unrelated conversations", async (t) => {
  const { job, config, chat } = await fixture(t, "qoder");
  const reply = await chat();
  assert.equal(reply.ok, true, reply.reason);
  const held = await createNativeSessions(config).open(job);
  try {
    assert.throws(
      () => held.checkAccount("different-account"),
      /SESSION_UNAVAILABLE/,
    );
  } finally {
    held.close();
  }
});

test("Antigravity must reject a foreign nested conversation id before consuming or saving the result", async (t) => {
  const { job, chat } = await fixture(t, "antigravity");
  const first = await chat();
  assert.equal(first.ok, true, first.reason);
  const rejected = await chat({ ...job, model: "foreign" });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.read, false);
  assert.equal(rejected.body, "");
  assert.equal((await chat()).body, first.body.replace("started:", "resumed:"));
});

test("long discussion and print prompts retain the source and complete memory without slicing JSON", async (t) => {
  const { job } = await fixture(t, "qoder");
  const source = job.context[0];
  job.session.memory = "MEMORY_END".padStart(9100, "文");
  job.context = [
    { id: "old", body: "x".repeat(14000) },
    source,
    { id: "late", body: "y".repeat(4000) },
  ];
  const bounded = discussionContext(job, source);
  assert.ok(chatContextFits(bounded, job.provider));
  assert.ok(bounded.includes(source));
  assert.ok(bounded[0].body.endsWith("MEMORY_END"));
  assert.ok(!bounded.some((m) => m.id === "old"));
  let captured;
  const response = await computerLoop({
    job,
    authorize: async () => {},
    operate: () => assert.fail("unexpected action"),
    complete: async ({ context }) => {
      assert.ok(chatContextFits(context, job.provider));
      captured = JSON.parse(context[0].body);
      return {
        ok: true,
        read: true,
        body: JSON.stringify({ action: "reply", body: "ok" }),
      };
    },
  });
  assert.equal(response.ok, true);
  assert.equal(captured.sourceMessage.body, source.body);
  assert.equal(captured.sessionMemory, job.session.memory);
  assert.ok(!captured.conversation.some((m) => m.id === "old"));
});

test("existing local Codex thread requires owner confirmation and exact scope, never accepts arbitrary ids", async (t) => {
  const { chat, session, config, job } = await fixture(t);
  const manager = createNativeSessions(config);
  const scope = {
    id: session.id,
    nativeKey: session.nativeKey,
    agentId: job.agentId,
    channelId: job.channelId,
    workspaceId: job.computerAccess.workspaceId,
    provider: job.provider,
    group: false,
  };
  const selected = await manager.list(scope);
  assert.equal(selected.length, 1);
  assert.deepEqual(Object.keys(selected[0]).sort(), [
    "id",
    "title",
    "updatedAt",
  ]);
  const input = {
    ...scope,
    threadId: selected[0].id,
  };
  await assert.rejects(
    createNativeSessions({ ...config, confirm: async () => false }).bind(input),
  );
  await assert.rejects(manager.bind({ ...input, threadId: "unauthorized" }));
  const token = await manager.bind(input);
  assert.notEqual(token.nativeThread, input.threadId);
  Object.assign(session, token);
  assert.equal((await chat()).body, "resumed:" + input.threadId);
  await assert.rejects(manager.bind(input));
  session.group = true;
  assert.equal((await chat()).reason, "session_unavailable");
  session.group = false;
  assert.equal(
    (await chat({ ...job, context: [{ ...job.context[0], body: "forged" }] }))
      .reason,
    "session_unavailable",
  );
  assert.equal(
    (await chat({ ...job, requesterId: "other" })).reason,
    "session_unavailable",
  );
  assert.equal(
    (await chat({ ...job, discussionDepth: 1 })).reason,
    "session_unavailable",
  );
  assert.equal(
    (
      await chat({
        ...job,
        computerAccess: { ...job.computerAccess, version: 2 },
      })
    ).reason,
    "session_unavailable",
  );
  await manager.unlink(input);
  assert.equal((await chat()).reason, "session_unavailable");
});
test("missing, busy and foreign native threads fail closed and cannot silently create replacements", async (t) => {
  const { chat, job, config } = await fixture(t);
  job.session.nativeExpected = true;
  assert.equal((await chat()).reason, "session_unavailable");
  job.session.nativeExpected = false;
  const original = await chat();
  assert.equal(original.ok, true);
  for (const model of ["busy", "foreign", "missing"]) {
    const outcome = await chat({ ...job, model });
    assert.equal(outcome.ok, false);
    assert.equal(
      outcome.reason,
      model === "busy" ? "session_busy" : "session_unavailable",
    );
  }
  const open = await createNativeSessions(config).open(job);
  try {
    assert.equal((await chat()).reason, "session_busy");
    assert.throws(
      () => open.checkAccount("switched-account"),
      /SESSION_UNAVAILABLE/,
    );
  } finally {
    open.close();
  }
  assert.equal(
    (await chat()).body,
    original.body.replace("started", "resumed"),
  );
});
test("effective automatic mode is visible in permission answers and in this turn's group handoff", async (t) => {
  const { job } = await fixture(t);
  job.computerAccess.rights = { mcp: true, autoApprove: true };
  const status = accessReply({ request: true }, job.computerAccess);
  assert.match(status.body, /已开启自动审批/);
  assert.match(status.body, /没有发起审批/);
  assert.doesNotMatch(status.body, /逐次审批/);
  job.computerAccess.handoffTargets = [
    { agentId: "next", agentName: "Next", autoApprove: true },
  ];
  let input;
  await computerLoop({
    job,
    nativeTools: true,
    authorize: async () => {},
    complete: async (o) => {
      input = o.context[0];
      return { body: "OK", ok: true };
    },
  });
  assert.equal(input.computerAccess.autoApprove, true);
  assert.equal(input.handoffTargets[0].agentId, "next");
  assert.equal(input.sessionMemory, "memory-reference");
  job.computerAccess.handoff = { rootMessageId: "not-in-context" };
  assert.equal((await computerLoop({ job })).reason, "session_unavailable");
});
