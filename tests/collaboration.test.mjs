import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
const agentIds = ["agent-codex", "agent-antigravity", "agent-qoder"];
const config = (value = {}) => ({
  version: 0,
  enabled: true,
  value: {
    goal: "Create a reviewed design and working delivery within the authorized project",
    constraints: "No paid services or new resources",
    acceptance: "Evidence and human final acceptance",
    coordinatorId: agentIds[0],
    allowedAgents: agentIds,
    modelOrder: {},
    autoApplyPlans: true,
    reactive: true,
    maxTasks: 30,
    maxTurns: 20,
    maxRounds: 3,
    maxMinutes: 60,
    ...value,
  },
});
const activate = (f, value = {}) =>
  f.owner(`/channels/${f.channel}/automation`, "PUT", config(value));
const message = (f, body, mentions = [], requestId = randomUUID()) =>
  f.owner(`/channels/${f.channel}/messages`, "POST", {
    body,
    mentions,
    attachments: [],
    requestId,
  });
const mention = (id, name, start = 0) => ({
  kind: "member",
  memberId: id,
  start,
  end: start + name.length + 1,
});
const jobs = (f) =>
  f.app.db
    .prepare(
      "SELECT t.*,j.purpose,j.round,j.source_message_id FROM tasks t JOIN collaboration_jobs j ON j.task_id=t.id ORDER BY t.created,t.id",
    )
    .all();
async function started(f, n) {
  const claim = await n.claim();
  assert.equal(claim.status, 200);
  assert.ok(claim.data.run);
  const r = claim.data.run;
  assert.equal((await n.event(r, "start")).status, 200);
  return r;
}
const proposal = (seq, agentId = agentIds[0]) => ({
  policyVersion: 1,
  summary: "Public design and verification plan",
  sourceSeqs: [seq],
  nodes: [
    {
      key: "design",
      title: "Design the artifact",
      goal: "Create the requested design",
      acceptance: "Reviewable design exists",
      agentId,
      dependsOn: [],
    },
    {
      key: "verify",
      title: "Verify the artifact",
      goal: "Check the design against the goal",
      acceptance: "Evidence is attached",
      agentId,
      dependsOn: ["design"],
    },
  ],
});

test("automation is opt-in, skips old history, routes exact mentions, and pumps a replay once", async (t) => {
  const f = await platformFixture(t);
  await message(f, "Earlier human discussion");
  assert.equal(jobs(f).length, 0);
  assert.equal((await activate(f)).status, 200);
  assert.equal(jobs(f).length, 0);
  const requestId = randomUUID(),
    first = await message(
      f,
      "@Codex Please discuss",
      [mention(agentIds[0], "Codex")],
      requestId,
    );
  assert.equal(first.status, 201);
  assert.equal(first.data.deliveries[0].status, "queued");
  assert.equal(jobs(f).length, 1);
  assert.equal(jobs(f)[0].agent_id, agentIds[0]);
  assert.equal(
    (
      await message(
        f,
        "@Codex Please discuss",
        [mention(agentIds[0], "Codex")],
        requestId,
      )
    ).status,
    200,
  );
  assert.equal(jobs(f).length, 1);
  await message(f, "@Everyone Offer your view", [
    { kind: "all", start: 0, end: "@Everyone".length },
  ]);
  assert.equal(jobs(f).length, 4);
  assert.deepEqual(
    new Set(
      jobs(f)
        .slice(1)
        .map((j) => j.agent_id),
    ),
    new Set(agentIds),
  );
});
test("coordinator plan publishes once and atomically creates a dependency DAG with generic roles", async (t) => {
  const f = await platformFixture(t),
    n = await f.node();
  await activate(f);
  const source = await message(f, "Let's plan a design project"),
    r = await started(f, n),
    eventId = randomUUID();
  const input = {
    eventId,
    tool: "propose_plan",
    args: proposal(source.data.seq),
  };
  const first = await n.event(r, "tools", input);
  assert.equal(first.status, 200);
  assert.equal(first.data.state, "applied");
  assert.equal(first.data.tasks.length, 2);
  const again = await n.event(r, "tools", input);
  assert.deepEqual(again.data, first.data);
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM project_plans").get().n,
    1,
  );
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM task_dependencies").get().n,
    1,
  );
  const full = await f.owner(`/channels/${f.channel}/plans`);
  assert.equal(
    full.data[0].payload.nodes[0].acceptance,
    "Reviewable design exists",
  );
  const transcript = (await f.owner(`/channels/${f.channel}/messages`)).data;
  assert.equal(
    transcript.filter((m) => m.body.startsWith("计划提议：")).length,
    1,
  );
  assert.equal(
    transcript.find((m) => m.body.startsWith("计划提议：")).sender_id,
    agentIds[0],
  );
  assert.ok(transcript.some((m) => m.body.includes("计划已落地")));
});
test("cycles, nonexistent dependencies, foreign sources and unauthorized assignees leave no partial plan", async (t) => {
  const f = await platformFixture(t),
    n = await f.node();
  await activate(f);
  const source = await message(f, "Discuss a plan"),
    r = await started(f, n),
    base = proposal(source.data.seq);
  for (const mutate of [
    (p) => (p.nodes[0].dependsOn = ["verify"]),
    (p) => (p.nodes[0].dependsOn = ["missing"]),
    (p) => (p.sourceSeqs = [9999999]),
    (p) => (p.nodes[0].agentId = "foreign-agent"),
  ]) {
    const input = structuredClone(base);
    mutate(input);
    const result = await n.event(r, "tools", {
      tool: "propose_plan",
      args: input,
    });
    assert.equal(result.status, 400);
    assert.equal(
      f.app.db.prepare("SELECT COUNT(*) n FROM project_plans").get().n,
      0,
    );
    assert.equal(jobs(f).length, 1);
  }
});
test("a teammate's plan waits for a human even when coordinator auto-apply is enabled", async (t) => {
  const f = await platformFixture(t);
  f.app.db
    .prepare("UPDATE agents SET provider='codex' WHERE id=?")
    .run(agentIds[1]);
  const n = await f.node({ agentId: agentIds[1] });
  await activate(f);
  const source = await message(f, "@Antigravity Please propose", [
      mention(agentIds[1], "Antigravity"),
    ]),
    r = await started(f, n);
  const result = await n.event(r, "tools", {
    tool: "propose_plan",
    args: proposal(source.data.seq, agentIds[1]),
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.state, "proposed");
  assert.equal(result.data.tasks.length, 0);
  const applied = await f.owner(`/plans/${result.data.id}`, "PATCH", {
    version: result.data.version,
    action: "apply",
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.data.tasks.length, 2);
  assert.equal(
    (
      await f.owner(`/plans/${result.data.id}`, "PATCH", {
        version: result.data.version,
        action: "apply",
      })
    ).status,
    409,
  );
});
test("model invocation budget includes the coordinator and never spends a turn to explain exhaustion", async (t) => {
  const f = await platformFixture(t),
    n = await f.node();
  await activate(f, { maxTurns: 1 });
  await message(f, "First discussion");
  const r = await started(f, n);
  assert.equal(
    (
      await n.event(r, "finish", {
        outcome: "completed",
        summary: "A visible public reply",
        stopVerified: false,
      })
    ).data.state,
    "completed",
  );
  const transcript = (await f.owner(`/channels/${f.channel}/messages`)).data;
  assert.ok(
    transcript.some(
      (m) => m.sender_id === agentIds[0] && m.body === "A visible public reply",
    ),
  );
  await message(f, "A follow-up question");
  assert.equal((await n.claim()).data.run, null);
  const blocked = f.app.db
    .prepare(
      "SELECT * FROM task_blockers WHERE code='DISCUSSION_BUDGET_REACHED'",
    )
    .get();
  assert.ok(blocked);
  assert.equal(
    (await f.owner(`/channels/${f.channel}/automation`)).data.usage.turns,
    1,
  );
});
test("mutual agent mentions are public, separately addressed and bounded by the round limit", async (t) => {
  const f = await platformFixture(t);
  f.app.db
    .prepare("UPDATE agents SET provider='codex' WHERE id=?")
    .run(agentIds[1]);
  const n = await f.node();
  await f.owner(`/workspaces/${n.workspaceId}/grant`, "PUT", {
    ...n.grant,
    version: 1,
    allowedAgents: agentIds.slice(0, 2),
  });
  await activate(f, { maxRounds: 2 });
  await message(f, "@Codex Start the discussion", [
    mention(agentIds[0], "Codex"),
  ]);
  const a = await started(f, n);
  const post = await n.event(a, "tools", {
    tool: "post_message",
    args: { body: "Please offer your view", mentions: [agentIds[1]] },
  });
  assert.equal(post.status, 200);
  assert.equal(post.data.message.mentions[0].memberId, agentIds[1]);
  assert.ok(post.data.message.body.startsWith("@Antigravity"));
  await n.event(a, "finish", {
    outcome: "completed",
    summary: "Asked a teammate",
    stopVerified: false,
  });
  const b = await started(f, n);
  assert.equal(b.agentId, agentIds[1]);
  await n.event(b, "tools", {
    tool: "post_message",
    args: { body: "One more question", mentions: [agentIds[0]] },
  });
  await n.event(b, "finish", {
    outcome: "completed",
    summary: "Shared a suggestion",
    stopVerified: false,
  });
  assert.equal(jobs(f).length, 2);
  assert.equal((await n.claim()).data.run, null);
  assert.ok(
    (await f.owner(`/channels/${f.channel}/messages`)).data.some((m) =>
      m.body.includes("停止自动唤醒"),
    ),
  );
});
test("changing an agreement requests an actual stop and old completion cannot revive its tasks", async (t) => {
  const f = await platformFixture(t),
    n = await f.node();
  await activate(f);
  await message(f, "Discuss the request");
  const r = await started(f, n);
  const changed = await f.owner(`/channels/${f.channel}/automation`, "PUT", {
    ...config(),
    version: 1,
    enabled: false,
  });
  assert.equal(changed.status, 200);
  assert.equal(
    f.app.db.prepare("SELECT state FROM task_runs WHERE id=?").get(r.id).state,
    "cancel_requested",
  );
  assert.equal(
    (
      await n.event(r, "tools", {
        tool: "post_message",
        args: { body: "Must not post", mentions: [] },
      })
    ).status,
    409,
  );
  const finish = await n.event(r, "finish", {
    outcome: "completed",
    summary: "Not an accepted completion",
    stopVerified: false,
  });
  assert.equal(finish.status, 200);
  assert.equal(finish.data.state, "blocked");
  assert.ok(
    !(await f.owner(`/channels/${f.channel}/messages`)).data.some(
      (m) => m.body === "Not an accepted completion",
    ),
  );
});
test("group settings require current ownership and display-name mentions keep their stable identity", async (t) => {
  const f = await platformFixture(t),
    invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
      .data,
    peer = f.client();
  await peer("/invites/redeem", "POST", {
    token: invite.token,
    name: "Fixture peer",
    password: "fixture123",
  });
  assert.equal((await peer(`/channels/${f.channel}/automation`)).status, 200);
  assert.equal(
    (await peer(`/channels/${f.channel}/automation`, "PUT", config())).status,
    403,
  );
  const me = (await f.owner("/state")).data.me;
  assert.equal(
    (
      await f.owner("/account/profile", "PUT", {
        name: "Updated owner",
        language: "en",
        version: me.profileVersion,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await message(f, "@Updated owner Check this", [
        mention(me.id, "Updated owner"),
      ])
    ).status,
    201,
  );
});

test("a human-fixed model cannot bypass the agreement or silently select an unlisted alternative", async (t) => {
  const f = await platformFixture(t),
    n = await f.node();
  await activate(f);
  const pref = await f.owner("/agent-profiles/agent-codex/selection", "PUT", {
    mode: "fixed",
    model: "powerful-fixture",
    version: 0,
  });
  assert.equal(pref.status, 200);
  await message(f, "Discuss within this agreement");
  assert.equal((await n.claim()).data.run, null);
  assert.ok(
    f.app.db
      .prepare(
        "SELECT 1 FROM task_blockers WHERE code='MODEL_POLICY_UNAVAILABLE'",
      )
      .get(),
  );
});
test("expiry requests a stop, preserves public history and does not auto-renew the agreement", async (t) => {
  const f = await platformFixture(t),
    n = await f.node();
  await activate(f, { maxMinutes: 1 });
  await message(f, "Discuss this request");
  const r = await started(f, n);
  f.app.db
    .prepare("UPDATE automation_policies SET started=?")
    .run(Date.now() - 120000);
  await message(f, "A message after expiry");
  assert.equal(
    (await f.owner(`/channels/${f.channel}/automation`)).data.enabled,
    false,
  );
  assert.equal(
    f.app.db.prepare("SELECT state FROM task_runs WHERE id=?").get(r.id).state,
    "cancel_requested",
  );
  assert.equal(jobs(f).length, 1);
  assert.ok(
    (await f.owner(`/channels/${f.channel}/messages`)).data.some((m) =>
      m.body.includes("协作约定到期"),
    ),
  );
});
test("turn reservations enforce one shared budget across agents and unstarted cancellation releases a slot", async (t) => {
  const f = await platformFixture(t);
  f.app.db.prepare("UPDATE agents SET provider='codex'").run();
  const nodes = [];
  for (const agentId of agentIds) nodes.push(await f.node({ agentId }));
  await activate(f, { maxTurns: 1 });
  await message(f, "@Everyone Offer your view", [
    { kind: "all", start: 0, end: 9 },
  ]);
  await nodes[0].claim();
  const assigned = f.app.db
    .prepare("SELECT * FROM task_runs WHERE state='assigned'")
    .all();
  assert.equal(assigned.length, 1);
  assert.ok(
    f.app.db
      .prepare(
        "SELECT 1 FROM task_blockers WHERE code='DISCUSSION_BUDGET_REACHED'",
      )
      .get(),
  );
  const current = f.app.db
    .prepare("SELECT * FROM tasks WHERE id=?")
    .get(assigned[0].task_id);
  assert.equal(
    (
      await f.owner(`/tasks/${current.id}`, "PATCH", {
        action: "pause",
        version: current.version,
      })
    ).status,
    200,
  );
  await nodes[0].claim();
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM task_runs WHERE state='assigned'")
      .get().n,
    1,
  );
  assert.equal(
    f.app.db
      .prepare(
        "SELECT COUNT(*) n FROM collaboration_runs WHERE state='consumed'",
      )
      .get().n,
    0,
  );
});

test("a private agent cannot borrow another member's CLI account or computer grant", async (t) => {
  const f = await platformFixture(t),
    peer = f.client(),
    invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
      .data;
  await peer("/invites/redeem", "POST", {
    token: invite.token,
    name: "Peer account fixture",
    password: "fixture123",
  });
  const created = await peer("/agents", "POST", {
    name: "Peer's design agent",
    role: "Design",
    provider: "codex",
    adapter: "codex_appserver",
    commandName: "codex",
  });
  assert.equal(created.status, 201);
  const agentId = created.data.id;
  // Explicit shared membership fixture; account ownership must still constrain execution separately.
  f.app.db
    .prepare("INSERT INTO channel_members VALUES(?,?)")
    .run(f.channel, agentId);
  const n = await f.node({ agentId });
  await f.task("A scoped shared project task", agentId);
  assert.equal((await n.claim()).data.run, null);
  assert.ok(
    f.app.db
      .prepare(
        "SELECT 1 FROM task_blockers WHERE code='PROFILE_OWNER_MISMATCH'",
      )
      .get(),
  );
});
