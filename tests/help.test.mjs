import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
const A = "agent-codex",
  B = "agent-antigravity",
  C = "agent-qoder";
async function fixture(t, options = {}, handoffReady = false) {
  const f = await platformFixture(t);
  f.app.db
    .prepare("UPDATE agents SET provider='codex' WHERE id IN (?,?)")
    .run(B, C);
  const nodes = {
    a: await f.node(),
    b: await f.node({ agentId: B }),
    c: await f.node({ agentId: C }),
  };
  if (handoffReady)
    assert.equal(
      (
        await f.owner(`/workspaces/${nodes.a.workspaceId}/grant`, "PUT", {
          enabled: true,
          allowedAgents: [A, B],
          preferredModels: [],
          allowExtraCost: false,
          version: 1,
        })
      ).status,
      200,
    );
  const policy = {
    goal: "Build the requested artifact with public collaboration",
    constraints: "No extra cost",
    acceptance: "Reviewable evidence",
    coordinatorId: A,
    allowedAgents: [A, B, C],
    modelOrder: { [A]: ["balanced-fixture", "powerful-fixture"] },
    autoApplyPlans: true,
    reactive: true,
    maxTasks: 30,
    maxTurns: 30,
    maxRounds: 3,
    maxMinutes: 60,
    allowModelEscalation: true,
    autoHandoff: false,
    handoffAgents: [],
    helpTimeoutMinutes: 10,
    ...options,
  };
  const activated = await f.owner(`/channels/${f.channel}/automation`, "PUT", {
    version: 0,
    enabled: true,
    value: policy,
  });
  assert.equal(activated.status, 200);
  const source = await f.owner(`/channels/${f.channel}/messages`, "POST", {
    body: "Please start this project",
    mentions: [],
    attachments: [],
    requestId: randomUUID(),
  });
  const run = (await nodes.a.claim()).data.run;
  assert.ok(run);
  assert.equal((await nodes.a.event(run, "start")).status, 200);
  return { ...f, ...nodes, source: source.data, run };
}
const input = (f) => ({
  question: "How can the rendering issue be solved?",
  checkpoint:
    "Artifact draft exists in the authorized workspace. No deployment was attempted.",
  acceptance: "Explain a verifiable approach",
  sourceSeqs: [f.source.seq],
  targets: [B],
});
const helpCall = (n, r, args, eventId = randomUUID()) =>
  n.event(r, "tools", { tool: "request_help", args, eventId });
async function stop(n, r) {
  const response = await n.event(r, "finish", {
    outcome: "stopped",
    stopVerified: true,
    summary: "Checkpoint published before yielding",
  });
  assert.equal(response.status, 200);
  return response.data;
}
async function reply(
  f,
  node = f.b,
  text = "Try the public rendering fix and check the artifact",
) {
  let r = (await node.claim()).data.run;
  if (!r)
    for (const candidate of [f.a, f.b, f.c]) {
      if (candidate === node) continue;
      const next = (await candidate.claim()).data.run;
      if (next) {
        node = candidate;
        r = next;
        break;
      }
    }
  assert.ok(r);
  assert.equal((await node.event(r, "start")).status, 200);
  assert.equal(
    (await node.event(r, "finish", { outcome: "completed", summary: text }))
      .status,
    200,
  );
  return f.app.db
    .prepare("SELECT * FROM messages WHERE body=? ORDER BY seq DESC LIMIT 1")
    .get(text);
}
async function resume(f) {
  const r = (await f.a.claim()).data.run;
  assert.ok(r);
  assert.equal((await f.a.event(r, "start")).status, 200);
  return r;
}
const report = (f, r, h, reply, outcome = "unresolved") =>
  f.a.event(r, "tools", {
    tool: "report_help_result",
    args: {
      helpId: h.id,
      outcome,
      attempt:
        "Tried the suggested change against the artifact; the issue " +
        (outcome === "resolved" ? "is resolved" : "still occurs"),
      sourceSeqs: [reply.seq],
    },
  });

test("help publishes once, waits for original stop, then resumes baseline before a permitted model escalation", async (t) => {
  const f = await fixture(t),
    eventId = randomUUID();
  const asked = await helpCall(f.a, f.run, input(f), eventId);
  assert.equal(asked.status, 200);
  assert.equal(asked.data.yieldRequired, true);
  const h = asked.data.help;
  assert.equal(
    (await helpCall(f.a, f.run, input(f), eventId)).data.help.id,
    h.id,
  );
  assert.equal((await f.b.claim()).data.run, null);
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM help_jobs").get().n, 0);
  await stop(f.a, f.run);
  const advice = await reply(f);
  const baseline = await resume(f);
  assert.equal(baseline.model, "balanced-fixture");
  assert.equal(baseline.workspaceId, f.run.workspaceId);
  assert.match(baseline.goal, /Artifact draft exists/);
  assert.match(baseline.goal, /report_help_result/);
  const outcome = await report(f, baseline, h, advice);
  assert.equal(outcome.status, 200);
  assert.equal(outcome.data.yieldRequired, true);
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM task_model_levels").get().n,
    0,
  );
  await stop(f.a, baseline);
  const stronger = await resume(f);
  assert.equal(stronger.model, "powerful-fixture");
  assert.equal(stronger.accountRef, f.run.accountRef);
  assert.equal(stronger.deviceId, f.run.deviceId);
  assert.equal((await report(f, stronger, h, advice, "resolved")).status, 200);
  assert.equal(
    (
      await f.a.event(stronger, "finish", {
        outcome: "completed",
        summary: "Advice tested and normal work continued",
      })
    ).status,
    200,
  );
  const next = await f.owner(`/channels/${f.channel}/messages`, "POST", {
    body: "Discuss a different independent task",
    mentions: [],
    attachments: [],
    requestId: randomUUID(),
  });
  assert.equal(next.status, 201);
  assert.equal((await f.a.claim()).data.run.model, "balanced-fixture");
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM help_requests").get().n,
    1,
  );
});

test("peer help cannot form a wait cycle or change the original member and scope", async (t) => {
  const f = await fixture(t);
  const asked = await helpCall(f.a, f.run, input(f));
  await stop(f.a, f.run);
  const peer = (await f.b.claim()).data.run;
  assert.equal((await f.b.event(peer, "start")).status, 200);
  const cycle = await helpCall(f.b, peer, { ...input(f), targets: [A] });
  assert.equal(cycle.status, 409);
  const self = await helpCall(f.b, peer, { ...input(f), targets: [B] });
  assert.equal(self.status, 400);
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM help_requests").get().n,
    1,
  );
  const forged = await f.b.event(peer, "tools", {
    tool: "report_help_result",
    args: {
      helpId: asked.data.help.id,
      outcome: "resolved",
      attempt: "Forged resolution",
      sourceSeqs: [f.source.seq],
    },
  });
  assert.equal(forged.status, 404);
});

test("unrelated source messages cannot authorize escalation, and a fixed human model is preserved", async (t) => {
  const f = await fixture(t);
  const preference = await f.owner(`/agent-profiles/${A}/selection`, "PUT", {
    mode: "fixed",
    model: "balanced-fixture",
    version: 0,
  });
  assert.equal(preference.status, 200);
  const asked = await helpCall(f.a, f.run, input(f));
  await stop(f.a, f.run);
  const advice = await reply(f);
  const resumed = await resume(f);
  const invalid = await f.a.event(resumed, "tools", {
    tool: "report_help_result",
    args: {
      helpId: asked.data.help.id,
      outcome: "unresolved",
      attempt: "Unrelated citation",
      sourceSeqs: [f.source.seq],
    },
  });
  assert.equal(invalid.status, 400);
  const result = await report(f, resumed, asked.data.help, advice);
  assert.equal(result.data.help.phase, "all");
  assert.equal(result.data.help.next_model, null);
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM task_model_levels").get().n,
    0,
  );
});

test("no verified stop means no helper jobs, no replacement, and an actionable human notice", async (t) => {
  const f = await fixture(t);
  const asked = await helpCall(f.a, f.run, input(f));
  const unknown = await f.a.event(f.run, "finish", {
    outcome: "stopped",
    stopVerified: false,
    summary: "No matching terminal acknowledgement",
  });
  assert.equal(unknown.status, 200);
  assert.equal((await f.b.claim()).data.run, null);
  const h = (await f.owner(`/channels/${f.channel}/help`)).data[0];
  assert.equal(h.state, "human");
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM help_jobs").get().n, 0);
  const state = (await f.owner("/state")).data;
  assert.ok(state.notifications.some((n) => n.body.includes("需要人类决定")));
  assert.equal(
    (
      await f.owner(`/help/${asked.data.help.id}`, "PATCH", {
        version: h.version,
        action: "retry",
        reason: "Try again",
      })
    ).status,
    409,
  );
});

test("timeout cancels pending help jobs, and human decisions are versioned and public", async (t) => {
  const f = await fixture(t);
  const asked = await helpCall(f.a, f.run, input(f));
  await stop(f.a, f.run);
  f.app.db
    .prepare("UPDATE help_requests SET deadline=0 WHERE id=?")
    .run(asked.data.help.id);
  await f.b.claim();
  const h = (await f.owner(`/channels/${f.channel}/help`)).data[0];
  assert.equal(h.state, "human");
  const decision = await f.owner(`/help/${h.id}`, "PATCH", {
    version: h.version,
    action: "pause",
    reason: "Waiting for new artifact evidence",
  });
  assert.equal(decision.status, 200);
  assert.equal(decision.data.state, "paused");
  assert.equal(
    (
      await f.owner(`/help/${h.id}`, "PATCH", {
        version: h.version,
        action: "retry",
        reason: "Stale request",
      })
    ).status,
    409,
  );
  const transcript = (await f.owner(`/channels/${f.channel}/messages`)).data;
  assert.ok(
    transcript.some((m) =>
      m.body.includes("Waiting for new artifact evidence"),
    ),
  );
});

async function allDiscussion(f) {
  const asked = await helpCall(f.a, f.run, input(f));
  assert.equal(asked.status, 200);
  await stop(f.a, f.run);
  const first = await reply(f, f.b, "First public advice");
  const resumed = await resume(f);
  assert.equal(
    (await report(f, resumed, asked.data.help, first)).data.help.phase,
    "all",
  );
  await stop(f.a, resumed);
  const second = await reply(f, f.b, "All-member public advice");
  const last = await resume(f);
  assert.equal(
    (await report(f, last, asked.data.help, second)).data.help.phase,
    "human",
  );
  await stop(f.a, last);
  return (await f.owner(`/channels/${f.channel}/help`)).data[0];
}

test("preauthorized automatic handoff retains the exact workspace, resets the task model and publishes the checkpoint", async (t) => {
  const f = await fixture(
    t,
    {
      allowedAgents: [A, B],
      allowModelEscalation: false,
      autoHandoff: true,
      handoffAgents: [B],
    },
    true,
  );
  const h = await allDiscussion(f);
  assert.equal(h.state, "handed_off");
  const transferred = (await f.a.claim()).data.run;
  assert.ok(transferred);
  assert.equal(transferred.agentId, B);
  assert.equal(transferred.workspaceId, f.run.workspaceId);
  assert.equal(transferred.deviceId, f.run.deviceId);
  assert.equal(transferred.model, "balanced-fixture");
  const transcript = (await f.owner(`/channels/${f.channel}/messages`)).data;
  assert.ok(
    transcript.some(
      (m) =>
        m.body.includes("任务已交接") &&
        m.body.includes("Artifact draft exists"),
    ),
  );
});

test("automatic handoff cannot enlarge a workspace grant and failed candidates leave the original location intact", async (t) => {
  const f = await fixture(t, {
    allowedAgents: [A, B],
    allowModelEscalation: false,
    autoHandoff: true,
    handoffAgents: [B],
  });
  const h = await allDiscussion(f);
  assert.equal(h.state, "human");
  const current = f.app.db
    .prepare("SELECT * FROM tasks WHERE id=?")
    .get(f.run.taskId);
  assert.equal(current.agent_id, A);
  assert.equal(current.state, "blocked");
  const location = f.app.db
    .prepare("SELECT * FROM task_locations WHERE task_id=?")
    .get(f.run.taskId);
  assert.equal(location.agent_id, A);
  assert.equal(location.workspace_id, f.run.workspaceId);
});

test("the shared invocation budget includes help and does not start a helper after it is exhausted", async (t) => {
  const f = await fixture(t, { maxTurns: 1 });
  assert.equal((await helpCall(f.a, f.run, input(f))).status, 200);
  await stop(f.a, f.run);
  const h = (await f.owner(`/channels/${f.channel}/help`)).data[0];
  assert.equal(h.state, "human");
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM help_jobs").get().n, 0);
});

test("an exhausted agent produces a public human notification instead of silently ignoring the new message", async (t) => {
  const f = await fixture(t);
  await f.a.event(f.run, "finish", {
    outcome: "completed",
    summary: "Initial discussion complete",
  });
  const snapshot = {
    ...f.a.snapshot,
    capturedAt: new Date().toISOString(),
    quota: [{ id: "shared", primary: { remainingPercent: 0 } }],
  };
  assert.equal(
    (
      await f.a.call(
        "/runner/snapshots",
        "POST",
        { epoch: 1, snapshot },
        f.a.device.token,
      )
    ).status,
    200,
  );
  await f.owner(`/channels/${f.channel}/messages`, "POST", {
    body: "Please continue with the next question",
    mentions: [],
    attachments: [],
    requestId: randomUUID(),
  });
  assert.equal((await f.a.claim()).data.run, null);
  const state = (await f.owner("/state")).data;
  assert.ok(
    state.notifications.some((notice) => notice.body.includes("会员额度不足")),
  );
  assert.ok(
    state.notifications.some((notice) =>
      notice.body.includes("没有继续消耗模型回合"),
    ),
  );
});
