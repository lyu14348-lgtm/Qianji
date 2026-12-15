import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
const config = (version) => ({
  version,
  enabled: true,
  value: {
    goal: "Fixture project",
    constraints: "Keep the original workspace; no extra fees",
    acceptance: "Human reviews evidence",
    coordinatorId: "agent-codex",
    allowedAgents: ["agent-codex"],
    modelOrder: { "agent-codex": ["balanced-fixture", "powerful-fixture"] },
    autoApplyPlans: false,
    reactive: false,
    maxTasks: 10,
    maxTurns: 10,
    maxRounds: 2,
    maxMinutes: 60,
  },
});
async function prepared(t, { start = true } = {}) {
  const f = await platformFixture(t);
  assert.equal(
    (await f.owner(`/channels/${f.channel}/automation`, "PUT", config(0)))
      .status,
    200,
  );
  const predecessor = (await f.task("Fixture completed dependency")).data;
  f.app.db
    .prepare("UPDATE tasks SET state='completed' WHERE id=?")
    .run(predecessor.id);
  const task = (
    await f.task("Keep the original work", "agent-codex", [predecessor.id])
  ).data;
  f.app.db
    .prepare(
      "INSERT INTO collaboration_jobs VALUES(?,?,1,'work',0,NULL,NULL,NULL)",
    )
    .run(task.id, f.channel);
  const n = await f.node();
  let r;
  if (start) {
    r = (await n.claim()).data.run;
    assert.ok(r);
    const started = await n.event(r, "start");
    assert.equal(started.status, 200, JSON.stringify(started.data));
  }
  assert.equal(
    (await f.owner(`/channels/${f.channel}/automation`, "PUT", config(1)))
      .status,
    200,
  );
  const read = () => f.owner(`/channels/${f.channel}/task-adoptions`);
  const current = () =>
    f.app.db.prepare("SELECT * FROM tasks WHERE id=?").get(task.id);
  const body = () => ({
    version: current().version,
    policyVersion: 2,
    requestId: randomUUID(),
    goal: "Finish the remaining artifact under the current agreement",
    checkpoint: "Human reviewed fixture progress; no completion proof claimed",
    reason: "Continue the paused work under the reviewed agreement",
    confirm: true,
  });
  return { f, n, r, task, predecessor, read, current, body };
}
test("adoption waits for confirmed stop, preserves location and dependencies, and replays only the same decision", async (t) => {
  const { f, n, r, task, predecessor, read, current, body } = await prepared(t);
  assert.equal((await read()).data.candidates[0].eligible, false);
  assert.equal(
    (await f.owner(`/tasks/${task.id}/adopt`, "POST", body())).status,
    409,
  );
  assert.equal(
    (
      await n.event(r, "finish", {
        outcome: "stopped",
        summary: "Fixture process stopped",
        stopVerified: true,
      })
    ).status,
    200,
  );
  const fixed = f.app.db
    .prepare("SELECT * FROM task_locations WHERE task_id=?")
    .get(task.id);
  f.app.db
    .prepare("INSERT INTO task_model_levels VALUES(?,1,'old_help_escalation')")
    .run(task.id);
  const before = (await read()).data;
  assert.equal(before.candidates[0].eligible, true);
  const decision = body(),
    url = `/tasks/${task.id}/adopt`;
  assert.equal((await f.owner(url, "POST", decision)).status, 200);
  assert.equal(current().state, "queued");
  assert.deepEqual(
    f.app.db
      .prepare("SELECT * FROM task_locations WHERE task_id=?")
      .get(task.id),
    fixed,
  );
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM task_model_levels WHERE task_id=?")
      .get(task.id).n,
    0,
  );
  assert.equal(
    f.app.db
      .prepare(
        "SELECT COUNT(*) n FROM task_dependencies WHERE task_id=? AND depends_on=?",
      )
      .get(task.id, predecessor.id).n,
    1,
  );
  assert.equal((await f.owner(url, "POST", decision)).data.replayed, true);
  assert.equal(
    (await f.owner(url, "POST", { ...decision, goal: "Different work" }))
      .status,
    409,
  );
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM task_adoptions").get().n,
    1,
  );
  assert.equal(
    f.app.db
      .prepare(
        "SELECT COUNT(*) n FROM collaboration_runs WHERE policy_version=1 AND state='consumed'",
      )
      .get().n,
    1,
  );
  const policy = (await f.owner(`/channels/${f.channel}/automation`)).data;
  assert.equal(policy.usage.tasks, 1);
  assert.equal(policy.usage.turns, 0);
  const next = (await n.claim(randomUUID())).data.run;
  assert.equal(next.taskId, task.id);
  assert.ok(next.fence > r.fence);
  assert.equal((await n.event(r,"progress")).status,409);
  assert.equal(next.workspaceId, fixed.workspace_id);
  assert.equal(next.accountRef, fixed.account_ref);
  assert.equal(next.model, "balanced-fixture");
  const publicRows = f.app.db
    .prepare(
      "SELECT body FROM messages WHERE channel_id=? AND body LIKE '%纳入%'",
    )
    .all(f.channel);
  assert.equal(publicRows.length, 1);
  assert.ok(publicRows[0].body.includes(decision.checkpoint));
});
test("adoption rejects stale decisions, changed membership, exhausted budget and missing computer permission", async (t) => {
  const { f, task, body, current } = await prepared(t, { start: false }),
    url = `/tasks/${task.id}/adopt`;
  const original = body();
  assert.equal(
    (await f.owner(url, "POST", { ...original, version: original.version - 1 }))
      .status,
    409,
  );
  assert.equal(
    (await f.owner(url, "POST", { ...original, policyVersion: 1 })).status,
    409,
  );
  assert.equal(
    (await f.owner(url, "POST", { ...original, checkpoint: "" })).status,
    400,
  );
  const row = f.app.db
      .prepare("SELECT value FROM automation_policies WHERE channel_id=?")
      .get(f.channel),
    value = JSON.parse(row.value);
  value.allowedAgents = [];
  f.app.db
    .prepare("UPDATE automation_policies SET value=? WHERE channel_id=?")
    .run(JSON.stringify(value), f.channel);
  assert.equal((await f.owner(url, "POST", original)).status, 409);
  value.allowedAgents = ["agent-codex"];
  value.maxTurns = 0;
  f.app.db
    .prepare("UPDATE automation_policies SET value=? WHERE channel_id=?")
    .run(JSON.stringify(value), f.channel);
  assert.equal((await f.owner(url, "POST", original)).status, 409);
  value.maxTurns = 10;
  f.app.db
    .prepare("UPDATE automation_policies SET value=? WHERE channel_id=?")
    .run(JSON.stringify(value), f.channel);
  const token = (await f.owner("/invites", "POST", { channels: [f.channel] }))
      .data.token,
    guest = f.client();
  assert.equal(
    (
      await guest("/invites/redeem", "POST", {
        token,
        name: "Fixture participant",
        password: "test-only-12",
      })
    ).status,
    201,
  );
  assert.equal((await guest(url, "POST", original)).status, 403);
  const other = (await guest("/state")).data.me;
  f.app.db.prepare("UPDATE devices SET user_id=?").run(other.id);
  assert.equal((await f.owner(url, "POST", original)).status, 409);
  assert.equal(current().state, "paused");
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM task_adoptions").get().n,
    0,
  );
});
test("unknown outcome blocks adoption even when the human acknowledges a checkpoint", async (t) => {
  const { f, n, r, task, body } = await prepared(t);
  assert.equal(
    (
      await n.event(r, "finish", {
        outcome: "stopped",
        summary: "No trusted stop confirmation",
        stopVerified: false,
      })
    ).status,
    200,
  );
  assert.equal(
    (await f.owner(`/tasks/${task.id}/adopt`, "POST", body())).status,
    409,
  );
  assert.equal(
    f.app.db.prepare("SELECT state FROM task_runs WHERE id=?").get(r.id).state,
    "outcome_unknown",
  );
});

test("helpers must also stop; adoption archives their old help without losing its checkpoint", async (t) => {
  const { f, n, r, task, body, read } = await prepared(t);
  assert.equal(
    (
      await n.event(r, "finish", {
        outcome: "stopped",
        summary: "Fixture stopped",
        stopVerified: true,
      })
    ).status,
    200,
  );
  const helper = (await f.task("Fixture old helper")).data,
    helpId = randomUUID(),
    now = Date.now();
  f.app.db
    .prepare(
      "INSERT INTO help_requests(id,channel_id,task_id,source_run_id,requester_id,policy_version,question,checkpoint,acceptance,source_seqs,targets,state,phase,created,updated,deadline) VALUES(?,?,?,?,?,1,'Fixture help','Checkpoint retained','Fixture acceptance','[]','[]','human','peer',?,?,?)",
    )
    .run(
      helpId,
      f.channel,
      task.id,
      r.id,
      "agent-codex",
      now,
      now,
      now + 60000,
    );
  f.app.db
    .prepare("INSERT INTO help_jobs VALUES(?,?,0)")
    .run(helper.id, helpId);
  let overview = (await read()).data;
  assert.equal(overview.candidates[0].eligible, false);
  assert.equal(overview.candidates[0].checkpoint, "Checkpoint retained");
  assert.equal(
    (await f.owner(`/tasks/${task.id}/adopt`, "POST", body())).status,
    409,
  );
  f.app.db
    .prepare("UPDATE task_runs SET state='outcome_unknown' WHERE task_id=?")
    .run(helper.id);
  assert.equal(
    (await f.owner(`/tasks/${task.id}/adopt`, "POST", body())).status,
    409,
  );
  // Simulated trusted terminal receipt for this fixture helper; no real process.
  f.app.db
    .prepare("UPDATE task_runs SET state='stopped' WHERE task_id=?")
    .run(helper.id);
  assert.equal(
    (await f.owner(`/tasks/${task.id}/adopt`, "POST", body())).status,
    200,
  );
  assert.equal(
    f.app.db.prepare("SELECT state FROM help_requests WHERE id=?").get(helpId)
      .state,
    "paused",
  );
  assert.equal(
    f.app.db
      .prepare("SELECT checkpoint FROM help_requests WHERE id=?")
      .get(helpId).checkpoint,
    "Checkpoint retained",
  );
  assert.equal(
    f.app.db.prepare("SELECT state FROM tasks WHERE id=?").get(helper.id).state,
    "cancelled",
  );
});

test("adoption refuses a goal that would truncate reviewed progress or constraints", async (t) => {
  const { f, task, body } = await prepared(t, { start: false });
  const response = await f.owner(`/tasks/${task.id}/adopt`, "POST", {
    ...body(),
    goal: "x".repeat(19990),
  });
  assert.equal(response.status, 400);
  assert.match(response.data.error, /合计过长/);
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM task_adoptions").get().n,
    0,
  );
});
