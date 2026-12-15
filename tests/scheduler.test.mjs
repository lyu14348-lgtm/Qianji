import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
import { verifyWorkspaceIsolation, chooseModel } from "../server/scheduler.mjs";

test("two Runner processes on one device cannot claim or start the same assigned run", async (t) => {
  const f = await platformFixture(t),
    node = await f.node();
  await f.task();
  const first = randomUUID(),
    second = randomUUID();
  const claims = await Promise.all([node.claim(first), node.claim(second)]);
  assert.ok(claims.every((result) => result.status === 200));
  assert.equal(claims.filter((result) => result.data.run).length, 1);
  const run = claims.find((result) => result.data.run).data.run;
  const other = run.claimId === first ? second : first;
  const request = {
    epoch: 1,
    fence: run.fence,
    eventId: randomUUID(),
    claimId: other,
  };
  assert.equal(
    (
      await node.call(
        `/runner/runs/${run.id}/start`,
        "POST",
        request,
        node.device.token,
      )
    ).status,
    409,
  );
  assert.equal((await node.claim(other)).data.run, null);
  assert.equal((await node.claim(run.claimId)).data.run.id, run.id);
  assert.equal((await node.event(run, "start")).status, 200);
  assert.equal((await node.event(run, "start")).status, 409);
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM run_claims WHERE run_id=?")
      .get(run.id).n,
    1,
  );
});

test("dispatch pins an eligible device and model before delivery; starts only once; public tools cannot forge identity or channel", async (t) => {
  const f = await platformFixture(t);
  const node = await f.node({ name: "家庭电脑 fixture" });
  const task = (await f.task()).data;
  assert.equal(task.state, "assigned");
  const run = (await node.claim()).data.run;
  assert.equal(run.deviceId, node.device.deviceId);
  assert.equal(run.model, "balanced-fixture");
  const request = {
    epoch: 1,
    fence: run.fence,
    claimId: run.claimId,
    eventId: randomUUID(),
  };
  assert.equal(
    (
      await node.call(
        `/runner/runs/${run.id}/start`,
        "POST",
        request,
        node.device.token,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await node.call(
        `/runner/runs/${run.id}/start`,
        "POST",
        request,
        node.device.token,
      )
    ).status,
    200,
  );
  const posted = await node.event(run, "tools", {
    tool: "post_message",
    args: {
      body: "接口契约已经公开，等待同伴确认",
      senderId: f.user.id,
      channelId: "forged-channel",
    },
  });
  assert.equal(posted.status, 200);
  assert.equal(posted.data.message.sender_id, "agent-codex");
  assert.equal(posted.data.message.channel_id, f.channel);
  assert.equal(posted.data.message.senderKind, "agent");
  const messages = (await f.owner(`/channels/${f.channel}/messages`)).data;
  assert.ok(
    messages.some(
      (m) => m.senderKind === "system" && m.body.includes("家庭电脑 fixture"),
    ),
  );
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM task_events WHERE kind='run.started'")
      .get().n,
    1,
  );
  const other = await f.node({ agentId: "agent-qoder" });
  assert.equal((await other.event(run, "progress")).status, 404);
});
test("production rejects explicit test isolation evidence; queued jobs retain a visible admission reason", async (t) => {
  const f = await platformFixture(t, { allowFixtureIsolation: false });
  const node = await f.node();
  const task = (await f.task()).data;
  assert.equal(task.state, "queued");
  assert.equal(task.blocker.code, "ISOLATION_UNVERIFIED");
  assert.equal((await node.claim()).data.run, null);
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM task_runs").get().n, 0);
});
test("global concurrency is three across devices", async (t) => {
  const f = await platformFixture(t);
  const nodes = [];
  for (let i = 0; i < 4; i++) {
    const id = "agent-fixture-" + i;
    f.app.db
      .prepare("INSERT INTO agents VALUES(?,?,?,?)")
      .run(id, "Fixture " + i, "codex", "fixture");
    f.app.db
      .prepare("INSERT INTO channel_members VALUES(?,?)")
      .run(f.channel, id);
    nodes.push(await f.node({ agentId: id }));
    await f.task("Task " + i, id);
  }
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM task_runs WHERE state='assigned'")
      .get().n,
    3,
  );
  assert.equal((await nodes[3].claim()).data.run, null);
  const queued = (await f.owner("/tasks?channelId=" + f.channel)).data.filter(
    (t) => t.state === "queued",
  );
  assert.equal(queued.length, 1);
  assert.equal(queued[0].blocker.code, "CONCURRENCY_LIMIT");
});
test("pause waits for actual stop acknowledgement; no old tool calls; repeated finish does not duplicate public events", async (t) => {
  const f = await platformFixture(t);
  const node = await f.node();
  const task = (await f.task()).data;
  const run = (await node.claim()).data.run;
  await node.event(run, "start");
  const current = (await f.owner("/tasks?channelId=" + f.channel)).data[0];
  assert.equal(
    (
      await f.owner("/tasks/" + task.id, "PATCH", {
        action: "pause",
        version: current.version,
      })
    ).data.state,
    "pausing",
  );
  assert.equal(
    (
      await node.event(run, "tools", {
        tool: "post_message",
        args: { body: "must not be sent" },
      })
    ).status,
    409,
  );
  const request = {
    epoch: 1,
    fence: run.fence,
    eventId: randomUUID(),
    outcome: "stopped",
    claimId: run.claimId,
    stopVerified: true,
    summary: "Fixture process stop receipt",
  };
  const finished = await node.call(
    `/runner/runs/${run.id}/finish`,
    "POST",
    request,
    node.device.token,
  );
  assert.equal(finished.data.state, "paused");
  assert.equal(
    (
      await node.call(
        `/runner/runs/${run.id}/finish`,
        "POST",
        request,
        node.device.token,
      )
    ).status,
    200,
  );
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM task_events WHERE kind='run.finished'")
      .get().n,
    1,
  );
  assert.equal((await node.event(run, "progress")).status, 409);
});
test("lost lease remains outcome_unknown and blocks migration until a verified stop is reconciled", async (t) => {
  const f = await platformFixture(t);
  const node = await f.node();
  const task = (await f.task()).data;
  const run = (await node.claim()).data.run;
  await node.event(run, "start");
  f.app.db.prepare("UPDATE task_runs SET lease_until=0 WHERE id=?").run(run.id);
  await node.claim();
  const stored = (await f.owner("/tasks?channelId=" + f.channel)).data[0];
  assert.equal(stored.state, "blocked");
  assert.equal(stored.runs[0].state, "outcome_unknown");
  assert.equal(
    (
      await f.owner("/tasks/" + task.id, "PATCH", {
        action: "resume",
        version: stored.version,
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await node.event(run, "finish", {
        outcome: "completed",
        summary: "late model result",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await node.event(run, "finish", {
        outcome: "stopped",
        stopVerified: false,
        summary: "not confirmed",
      })
    ).data.state,
    "blocked",
  );
});
test("raw completion text is not enough to release dependencies; explicit human acceptance can complete review", async (t) => {
  const f = await platformFixture(t);
  const node = await f.node();
  const first = (await f.task("First")).data;
  const second = (await f.task("Dependent", "agent-codex", [first.id])).data;
  assert.equal(second.blocker.code, "DEPENDENCIES_PENDING");
  const run = (await node.claim()).data.run;
  await node.event(run, "start");
  assert.equal(
    (
      await node.event(run, "finish", {
        outcome: "completed",
        summary: "model says done",
        verification: { passed: "yes" },
      })
    ).data.state,
    "review",
  );
  const current = (await f.owner("/tasks?channelId=" + f.channel)).data.find(
    (t) => t.id === first.id,
  );
  assert.equal(
    (
      await f.owner("/tasks/" + first.id, "PATCH", {
        action: "accept",
        version: current.version,
      })
    ).data.state,
    "completed",
  );
  assert.equal((await node.claim()).data.run.taskId, second.id);
});
test("account drift stops old tool capabilities and preserves run binding", async (t) => {
  const f = await platformFixture(t);
  const node = await f.node();
  const task = (await f.task()).data;
  const run = (await node.claim()).data.run;
  await node.event(run, "start");
  await node.call(
    "/runner/snapshots",
    "POST",
    {
      epoch: 1,
      snapshot: {
        ...node.snapshot,
        accountRef:
          "acct_" +
          createHash("sha256").update("different-account").digest("hex"),
      },
    },
    node.device.token,
  );
  assert.equal(
    (
      await node.event(run, "tools", {
        tool: "post_message",
        args: { body: "forbidden" },
      })
    ).status,
    409,
  );
  const done = await node.event(run, "finish", {
    outcome: "stopped",
    stopVerified: true,
    summary: "Stopped on account drift",
  });
  assert.equal(done.data.state, "blocked");
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM task_runs").get().n, 1);
});
test("members and provider configuration domains cannot overlap even across available computers", async (t) => {
  const f = await platformFixture(t);
  const alias = "agent-alias-fixture";
  f.app.db
    .prepare("INSERT INTO agents VALUES(?,?,?,?)")
    .run(alias, "Codex alias fixture", "codex", "fixture");
  f.app.db
    .prepare("INSERT INTO channel_members VALUES(?,?)")
    .run(f.channel, alias);
  const node = await f.node();
  await f.owner(`/workspaces/${node.workspaceId}/grant`, "PUT", {
    ...node.grant,
    allowedAgents: ["agent-codex", alias],
    version: 1,
  });
  await f.task("First");
  const aliasTask = (await f.task("Alias", alias)).data;
  assert.equal(aliasTask.blocker.code, "PROFILE_BUSY");
  await f.node();
  const duplicate = (await f.task("Same member")).data;
  assert.equal(duplicate.blocker.code, "AGENT_BUSY");
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM task_runs").get().n, 1);
});
test("revoked policy invalidates old starts and verified stopping does not silently migrate the task", async (t) => {
  const f = await platformFixture(t);
  const node = await f.node();
  const task = (await f.task()).data;
  const run = (await node.claim()).data.run;
  const start = {
    epoch: 1,
    fence: run.fence,
    claimId: run.claimId,
    eventId: randomUUID(),
  };
  await node.call(
    `/runner/runs/${run.id}/start`,
    "POST",
    start,
    node.device.token,
  );
  await f.owner(`/workspaces/${node.workspaceId}/grant`, "PUT", {
    ...node.grant,
    enabled: false,
    version: 1,
  });
  assert.equal(
    (
      await node.call(
        `/runner/runs/${run.id}/start`,
        "POST",
        start,
        node.device.token,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await node.event(run, "tools", {
        tool: "post_message",
        args: { body: "must be rejected" },
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await node.event(run, "finish", {
        outcome: "stopped",
        stopVerified: true,
        summary: "Fixture verified stopped",
      })
    ).data.state,
    "blocked",
  );
  const other = await f.node({ name: "办公电脑 fixture" });
  const current = (await f.owner("/tasks?channelId=" + f.channel)).data[0];
  assert.equal(
    (
      await f.owner("/tasks/" + task.id, "PATCH", {
        action: "resume",
        version: current.version,
      })
    ).status,
    200,
  );
  const next = (await other.claim()).data.run;
  assert.equal(next, null);
  assert.equal(
    f.app.db
      .prepare("SELECT code FROM task_blockers WHERE task_id=?")
      .get(task.id).code,
    "LOCATION_PINNED",
  );
  assert.equal((await node.event(run, "progress")).status, 409);
});
test("isolation verification cannot mistake startup-only or fixture reports for a proven workspace boundary", () => {
  assert.equal(
    verifyWorkspaceIsolation(
      { status: "verified", fixtureOnly: true },
      { id: "w", path: "D:\\fixture" },
      { id: "d" },
    ),
    false,
  );
  assert.equal(
    verifyWorkspaceIsolation(
      {
        status: "verified",
        scope: "canary_policy_only_not_yet_bound_to_project",
      },
      { id: "w", path: "D:\\fixture" },
      { id: "d" },
    ),
    false,
  );
  assert.equal(
    chooseModel({
      snapshot: {
        models: [{ id: "strong" }, { id: "balanced", isDefault: true }],
      },
      policy: {},
      preference: { mode: "auto" },
    }).model,
    "balanced",
  );
  assert.equal(
    chooseModel({
      snapshot: { models: [{ id: "balanced", isDefault: true }] },
      policy: {},
      preference: { mode: "fixed", model: "missing" },
    }),
    null,
  );
});
