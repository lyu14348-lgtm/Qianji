import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { CodexExecution } from "../runner/providers/codex-execution.mjs";

function fixture(mode) {
  return new CodexExecution({
    command: process.execPath,
    args: [resolve("tests/fixtures/execution-provider.mjs"), mode],
    cwd: process.cwd(),
    timeoutMs: 3000,
    stopTimeoutMs: 100,
  });
}
const launch = {
  model: "fixture-model",
  permissions: "fixture-policy",
  prompt: "Fixture task",
  context: [{ body: "Untrusted fixture context" }],
};
test("public agreement and plan tools cross the CLI protocol without changing run identity", async () => {
  const calls = [];
  const result = await fixture("collaboration").execute({
    ...launch,
    onTool: async (call) => {
      calls.push(call);
      return { accepted: true };
    },
  });
  assert.equal(result.outcome, "completed");
  assert.equal(result.summary, "A public fixture plan was proposed");
  assert.deepEqual(
    new Set(calls.map((call) => call.tool)),
    new Set(["read_collaboration", "propose_plan"]),
  );
  assert.equal(
    calls.find((call) => call.tool === "propose_plan").args.nodes[0].agentId,
    "agent-fixture",
  );
});
test("execution wire fixture binds model/profile, buffers early events and ignores foreign thread output", async () => {
  const session = fixture("complete");
  const result = await session.execute(launch);
  assert.equal(result.outcome, "completed");
  assert.equal(result.summary, "Fixture answer");
  await assert.rejects(
    session.execute(launch),
    (e) => e.code === "SESSION_REUSED",
  );
});
test("dynamic tools stay in the bound run; duplicate call IDs execute once and approvals are denied", async () => {
  const session = fixture("tools");
  const calls = [];
  const result = await session.execute({
    ...launch,
    onTool: async (call) => {
      calls.push(call);
      return { accepted: true };
    },
  });
  assert.equal(result.outcome, "completed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, "post_message");
  assert.equal(result.summary, "Public collaboration completed in fixture");
});
test("stop requires the matching terminal event, not an interrupt request acknowledgement", async () => {
  for (const [mode, outcome, verified] of [
    ["wait", "stopped", true],
    ["no-stop-ack", "outcome_unknown", false],
  ]) {
    const controller = new AbortController();
    const result = await fixture(mode).execute({
      ...launch,
      signal: controller.signal,
      onIdentity: ({ turnId }) => {
        if (turnId) controller.abort();
      },
    });
    assert.equal(result.outcome, outcome);
    assert.equal(result.stopVerified, verified);
  }
});
test("lost turn/start response leaves outcome unknown and a pre-start cancellation consumes no turn", async () => {
  assert.equal(
    (await fixture("lost-start").execute(launch)).outcome,
    "outcome_unknown",
  );
  const c = new AbortController();
  c.abort();
  const result = await fixture("complete").execute({
    ...launch,
    signal: c.signal,
  });
  assert.equal(result.outcome, "stopped");
  assert.equal(result.stopVerified, true);
});
