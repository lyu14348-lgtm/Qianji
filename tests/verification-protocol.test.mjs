import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const profile = {
  id: "fixture-acceptance",
  name: "Fixture artifact checks",
  revision: 1,
  profileHash: hash("fixture owner-approved definition"),
  sources: ["artifact.txt"],
  checks: [
    {
      id: "artifact",
      name: "Expected fixture artifact",
      kind: "artifact_check",
    },
  ],
  timeoutMs: 60000,
  maxBytes: 10000,
  maxFiles: 100,
};
async function registered(t, autoAccept = true) {
  const f = await platformFixture(t),
    n = await f.node();
  const put = await n.call(
    `/runner/workspaces/${n.workspaceId}/verification-profile`,
    "POST",
    { epoch: 1, version: 0, profile },
    n.device.token,
  );
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.enabled, false);
  const enabled = await f.owner(
    `/workspaces/${n.workspaceId}/verification`,
    "PUT",
    {
      version: put.data.version,
      profileHash: profile.profileHash,
      enabled: true,
      autoAccept,
    },
  );
  assert.equal(enabled.status, 200);
  const task = (await f.task("Independently checked fixture")).data,
    r = (await n.claim()).data.run;
  assert.equal((await n.event(r, "start")).status, 200);
  assert.ok(r.verification);
  const begin = () =>
    n.event(r, "verification-start", {
      verificationId: r.verification.id,
      profileHash: r.verification.profileHash,
      policyVersion: r.verification.policyVersion,
      workTurnEndedVerified: true,
    });
  const receipt = (status = "passed", patch = {}) => {
    const value = {
      source: "trusted_local_verifier_v1",
      revision: 1,
      verificationId: r.verification.id,
      runId: r.id,
      fence: r.fence,
      workspaceId: n.workspaceId,
      profileHash: profile.profileHash,
      policyVersion: r.verification.policyVersion,
      status,
      subjectHash: hash("fixture snapshot"),
      fileCount: 1,
      bytes: 20,
      snapshotRef: "snapshot-" + randomUUID(),
      checks: [
        {
          id: "artifact",
          kind: "artifact_check",
          status: status === "passed" ? "passed" : "failed",
          exitCode: status === "passed" ? 0 : 1,
          evidenceHash: hash("fixture check"),
        },
      ],
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      isolationPolicyHash: null,
      error: null,
      ...patch,
    };
    return { ...value, evidenceHash: hash(JSON.stringify(value)) };
  };
  return { f, n, r, task, begin, receipt, policy: enabled.data };
}
test("only configured independent receipts can release dependencies, and auto-accept is owner controlled", async (t) => {
  for (const autoAccept of [true, false]) {
    const { f, n, r, task, begin, receipt } = await registered(t, autoAccept);
    const dependent = (
      await f.task("Fixture dependent", "agent-codex", [task.id])
    ).data;
    assert.equal((await begin()).status, 200);
    let row = (await f.owner("/tasks?channelId=" + f.channel)).data.find(
      (t) => t.id === task.id,
    );
    assert.equal(row.state, "verifying");
    const finished = await n.event(r, "finish", {
      outcome: "completed",
      summary: "Fixture completed; independent assertion was observed",
      turnEndedVerified: true,
      verification: receipt(),
    });
    assert.equal(finished.status, 200, JSON.stringify(finished.data));
    assert.equal(finished.data.state, autoAccept ? "completed" : "review");
    row = (await f.owner("/tasks?channelId=" + f.channel)).data.find(
      (t) => t.id === task.id,
    );
    assert.equal(row.verification.state, "passed");
    assert.equal(row.verification.autoAccept, autoAccept);
    const next = (await n.claim(randomUUID())).data.run;
    assert.equal(next?.taskId || null, autoAccept ? dependent.id : null);
  }
});
test("legacy model-style receipts and wrong run or fence receipts cannot auto-complete a task", async (t) => {
  for (const mode of ["legacy", "wrong_run", "wrong_fence", "missing"]) {
    const { f, n, r, begin, receipt } = await registered(t, true);
    if (mode !== "legacy") assert.equal((await begin()).status, 200);
    const verification =
      mode === "legacy"
        ? {
            passed: true,
            checks: [{ kind: "test", exitCode: 0, evidenceHash: hash("fake") }],
          }
        : mode === "missing"
          ? undefined
          : receipt(
              "passed",
              mode === "wrong_run"
                ? { runId: randomUUID() }
                : { fence: r.fence + 1 },
            );
    const result = await n.event(r, "finish", {
      outcome: "completed",
      summary: "Never accept a model verdict",
      verification,
    });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.state, mode === "legacy" ? "review" : "blocked");
    if (mode !== "legacy")
      assert.equal(
        f.app.db.prepare("SELECT state FROM task_runs WHERE id=?").get(r.id)
          .state,
        "outcome_unknown",
      );
  }
});
test("revocation stops an active verifier and unknown processes remain fenced until confirmed reconciliation", async (t) => {
  const { f, n, r, begin, receipt, policy } = await registered(t, true);
  assert.equal((await begin()).status, 200);
  assert.equal(
    (
      await f.owner(`/workspaces/${n.workspaceId}/verification`, "PUT", {
        version: policy.version,
        profileHash: profile.profileHash,
        enabled: false,
        autoAccept: false,
      })
    ).status,
    200,
  );
  assert.equal((await n.event(r, "progress")).status, 409);
  const unknown = await n.event(r, "finish", {
    outcome: "outcome_unknown",
    summary: "Fixture verifier did not confirm close",
    verification: receipt("unknown", {
      checks: [],
      error: "VERIFICATION_PROCESS_UNKNOWN",
    }),
  });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.data.state, "blocked");
  assert.equal(
    f.app.db.prepare("SELECT state FROM task_runs WHERE id=?").get(r.id).state,
    "outcome_unknown",
  );
  assert.equal(
    (
      await n.event(r, "finish", {
        outcome: "stopped",
        summary: "Fixture operator confirmed processes stopped",
        stopVerified: true,
      })
    ).status,
    200,
  );
  assert.equal(
    f.app.db.prepare("SELECT state FROM task_runs WHERE id=?").get(r.id).state,
    "stopped",
  );
});
test("verification registration belongs to the actual computer owner; new definitions revoke prior enablement", async (t) => {
  const f = await platformFixture(t),
    n = await f.node();
  const token = (await f.owner("/invites", "POST", { channels: [f.channel] }))
      .data.token,
    guest = f.client();
  assert.equal(
    (
      await guest("/invites/redeem", "POST", {
        token,
        name: "Fixture computer owner",
        password: "test-only-12",
      })
    ).status,
    201,
  );
  const user = (await guest("/state")).data.me;
  f.app.db
    .prepare("UPDATE devices SET user_id=? WHERE id=?")
    .run(user.id, n.device.deviceId);
  const first = await n.call(
    `/runner/workspaces/${n.workspaceId}/verification-profile`,
    "POST",
    { epoch: 1, version: 0, profile },
    n.device.token,
  );
  assert.equal(first.status, 200);
  assert.equal(
    (
      await f.owner(`/workspaces/${n.workspaceId}/verification`, "PUT", {
        version: first.data.version,
        profileHash: profile.profileHash,
        enabled: true,
        autoAccept: true,
      })
    ).status,
    403,
  );
  const enabled = await guest(
    `/workspaces/${n.workspaceId}/verification`,
    "PUT",
    {
      version: first.data.version,
      profileHash: profile.profileHash,
      enabled: true,
      autoAccept: true,
    },
  );
  assert.equal(enabled.status, 200);
  const updated = await n.call(
    `/runner/workspaces/${n.workspaceId}/verification-profile`,
    "POST",
    {
      epoch: 1,
      version: enabled.data.version,
      profile: { ...profile, profileHash: hash("changed fixture checker") },
    },
    n.device.token,
  );
  assert.equal(updated.status, 200);
  assert.equal(updated.data.enabled, false);
  assert.equal(updated.data.autoAccept, false);
});
test("a pending verification policy change preserves work for manual review without running stale checks", async (t) => {
  const { f, n, r, policy } = await registered(t, true);
  assert.equal(
    (
      await f.owner(`/workspaces/${n.workspaceId}/verification`, "PUT", {
        version: policy.version,
        profileHash: profile.profileHash,
        enabled: false,
        autoAccept: false,
      })
    ).status,
    200,
  );
  assert.equal((await n.event(r, "progress")).status, 200);
  assert.equal(
    (
      await n.event(r, "verification-start", {
        verificationId: r.verification.id,
        profileHash: r.verification.profileHash,
        policyVersion: r.verification.policyVersion,
        workTurnEndedVerified: true,
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await n.event(r, "finish", {
        outcome: "completed",
        summary: "Work ended, old verification permission changed",
      })
    ).data.state,
    "review",
  );
});
