import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RunWorker } from "../runner/worker.mjs";
import { CodexExecution } from "../runner/providers/codex-execution.mjs";
import { resolve } from "node:path";
const memoryJournal = () => {
  const rows = new Map();
  return {
    entries: async () => [...rows.values()].map((r) => structuredClone(r)),
    put: async (r) => {
      rows.set(r.id, structuredClone(r));
    },
  };
};
const run = () => ({
  id: randomUUID(),
  taskId: randomUUID(),
  deviceId: randomUUID(),
  workspaceId: randomUUID(),
  provider: "codex",
  model: "fixture-model",
  fence: 1,
});

test("a public help yield stops the native turn without waiting for another model or blocking the worker", async () => {
  for (const mode of ["help", "help-completes"]) {
    const assignment = run(),
      journal = memoryJournal();
    let finish;
    const worker = new RunWorker({
      epoch: 1,
      journal,
      progressMs: 5000,
      request: async (path, body) => {
        if (path === "/claim") return { run: assignment };
        if (path.endsWith("/start"))
          return { accepted: true, runId: assignment.id, fence: 1 };
        if (path.endsWith("/tools")) {
          assert.equal(body.tool, "request_help");
          return { yieldRequired: true };
        }
        if (path.endsWith("/finish")) {
          finish = body;
          return { accepted: true };
        }
      },
      prepareLaunch: async () => ({
        execute: (options) =>
          new CodexExecution({
            command: process.execPath,
            args: [resolve("tests/fixtures/execution-provider.mjs"), mode],
            cwd: process.cwd(),
            timeoutMs: 3000,
            stopTimeoutMs: 200,
          }).execute({
            ...options,
            model: "fixture-model",
            permissions: "fixture-policy",
            prompt: "Fixture goal",
            context: [],
          }),
      }),
    });
    await worker.tick();
    assert.ok(["stopped", "completed"].includes(finish.outcome));
    assert.equal(finish.turnEndedVerified, true);
    assert.equal((await journal.entries())[0].phase, "finished");
  }
});
test("runner without a local launch factory never claims work", async () => {
  const worker = new RunWorker({
    epoch: 1,
    journal: memoryJournal(),
    request: async () => {
      throw new Error("Must not claim");
    },
  });
  assert.equal(await worker.tick(), false);
});

test("only a separately installed verifier runs after a confirmed work turn and durable verification intent", async () => {
  const assignment = {
      ...run(),
      verification: {
        id: randomUUID(),
        profileHash: "a".repeat(64),
        policyVersion: 2,
      },
    },
    journal = memoryJournal();
  let checks = 0,
    finish;
  const worker = new RunWorker({
    epoch: 1,
    journal,
    request: async (path, body) => {
      if (path === "/claim") return { run: assignment };
      if (path.endsWith("/start"))
        return { accepted: true, runId: assignment.id, fence: 1 };
      if (path.endsWith("/verification-start")) {
        assert.equal(
          (await journal.entries())[0].phase,
          "verification_pending",
        );
        assert.equal((await journal.entries())[0].finish, undefined);
        return {
          accepted: true,
          runId: assignment.id,
          fence: 1,
          verificationId: assignment.verification.id,
        };
      }
      if (path.endsWith("/progress")) return { cancelRequested: false };
      if (path.endsWith("/finish")) {
        finish = body;
        return { accepted: true };
      }
    },
    prepareLaunch: async () => ({
      execute: async () => ({
        outcome: "completed",
        turnEndedVerified: true,
        summary: "Fixture model result",
        verification: { passed: true },
      }),
      verify: async (options) => {
        await options.onCheckpoint({ stage: "snapshot" });
        checks++;
        await options.onCheckpoint({ stage: "finished" });
        return { source: "trusted_local_verifier_v1", status: "passed" };
      },
    }),
  });
  await worker.tick();
  assert.equal(checks, 1);
  assert.equal(finish.verification.source, "trusted_local_verifier_v1");
  assert.equal(finish.verification.passed, undefined);
});

test("an unconfirmed verification start runs no checks, and verification recovery never replays a checker", async () => {
  const assignment = {
      ...run(),
      verification: {
        id: randomUUID(),
        profileHash: "a".repeat(64),
        policyVersion: 2,
      },
    },
    journal = memoryJournal();
  let checks = 0,
    finish;
  const worker = new RunWorker({
    epoch: 1,
    journal,
    request: async (path, body) => {
      if (path === "/claim") return { run: assignment };
      if (path.endsWith("/start"))
        return { accepted: true, runId: assignment.id, fence: 1 };
      if (path.endsWith("/verification-start"))
        throw new Error("Lost acknowledgement");
      if (path.endsWith("/finish")) {
        finish = body;
        return { accepted: true };
      }
    },
    prepareLaunch: async () => ({
      execute: async () => ({
        outcome: "completed",
        turnEndedVerified: true,
        summary: "Fixture",
      }),
      verify: async (options) => {
        await options.onCheckpoint({ stage: "snapshot" });
        checks++;
        return { status: "passed" };
      },
    }),
  });
  await worker.tick();
  assert.equal(checks, 0);
  assert.equal(finish.outcome, "outcome_unknown");
  await journal.put({
    id: assignment.id,
    epoch: 1,
    fence: 1,
    phase: "verification_pending",
    workResult: { outcome: "completed", summary: "Must not auto-accept" },
  });
  const recovery = new RunWorker({
    epoch: 1,
    journal,
    request: async (path, body) => {
      assert.equal(body.outcome, "outcome_unknown");
      return { accepted: true };
    },
    prepareLaunch: async () => {
      throw new Error("Must not replay");
    },
  });
  await recovery.recover();
  assert.equal(checks, 0);
});
test("runner persists intent before starting; completion retries the same receipt without executing twice", async () => {
  const journal = memoryJournal(),
    assignment = run(),
    finishes = [];
  let executions = 0;
  const request = async (path, body) => {
    if (path === "/claim") return { run: assignment };
    if (path.endsWith("/start")) {
      assert.equal((await journal.entries())[0].phase, "start_pending");
      return { accepted: true, runId: assignment.id, fence: 1 };
    }
    if (path.endsWith("/finish")) {
      finishes.push(body);
      if (finishes.length === 1) throw new Error("Lost response");
      return { accepted: true };
    }
  };
  const worker = new RunWorker({
    epoch: 1,
    journal,
    request,
    prepareLaunch: async () => ({
      execute: async () => {
        executions++;
        assert.equal((await journal.entries())[0].phase, "launch_pending");
        return {
          outcome: "completed",
          summary: "Fixture result",
          verification: { passed: true },
        };
      },
    }),
  });
  await worker.tick();
  assert.equal((await journal.entries())[0].phase, "finish_pending");
  assert.equal(await worker.tick(), false);
  await worker.recover();
  assert.equal(executions, 1);
  assert.deepEqual(finishes[0], finishes[1]);
  assert.equal(finishes[0].verification, undefined);
  assert.equal((await journal.entries())[0].phase, "finished");
});
test("restart reports outcome unknown without re-launching old work", async () => {
  const journal = memoryJournal(),
    assignment = run();
  await journal.put({ ...assignment, epoch: 1, phase: "launch_pending" });
  let reports = 0;
  const worker = new RunWorker({
    epoch: 1,
    journal,
    request: async (path, body) => {
      assert.ok(path.endsWith("/finish"));
      assert.equal(body.outcome, "outcome_unknown");
      assert.equal(body.stopVerified, false);
      reports++;
    },
    prepareLaunch: async () => {
      throw new Error("Must not relaunch");
    },
  });
  await worker.recover();
  assert.equal(reports, 1);
});
test("lost start acknowledgement never launches; failed local validation declines unstarted work", async () => {
  for (const denied of [false, true]) {
    const assignment = run(),
      journal = memoryJournal();
    let executions = 0,
      declines = 0;
    const worker = new RunWorker({
      epoch: 1,
      journal,
      request: async (path, body) => {
        if (path === "/claim") return { run: assignment };
        if (path.endsWith("/decline")) {
          declines++;
          return {};
        }
        if (path.endsWith("/start"))
          throw new Error("Uncertain acknowledgement");
        if (path.endsWith("/finish")) {
          assert.equal(body.outcome, "outcome_unknown");
          return {};
        }
      },
      prepareLaunch: async () => {
        if (denied) throw new Error("Local policy mismatch");
        return {
          execute: async () => {
            executions++;
          },
        };
      },
    });
    await worker.tick();
    assert.equal(executions, 0);
    assert.equal(declines, denied ? 1 : 0);
  }
});
test("revoked progress aborts execution, and tool calls carry the pinned fence and stable ID", async () => {
  const assignment = run(),
    journal = memoryJournal();
  const toolCalls = [];
  let result;
  const worker = new RunWorker({
    epoch: 2,
    journal,
    progressMs: 10,
    request: async (path, body) => {
      if (path === "/claim") return { run: assignment };
      if (path.endsWith("/start"))
        return { accepted: true, runId: assignment.id, fence: 1 };
      if (path.endsWith("/tools")) {
        toolCalls.push(body);
        return {};
      }
      if (path.endsWith("/progress")) throw new Error("Revoked");
      if (path.endsWith("/finish")) {
        result = body;
        return {};
      }
    },
    prepareLaunch: async () => ({
      execute: async ({ signal, onTool }) => {
        for (let i = 0; i < 2; i++)
          await onTool({
            tool: "post_message",
            args: { body: "Fixture" },
            callId: "same-fixture",
          });
        await new Promise((resolve) =>
          signal.addEventListener("abort", resolve, { once: true }),
        );
        await assert.rejects(
          onTool({ tool: "post_message", args: {}, callId: "stopped" }),
        );
        return {
          outcome: "stopped",
          stopVerified: true,
          summary: "Fixture confirmed stop",
        };
      },
    }),
  });
  await worker.tick();
  assert.equal(toolCalls[0].eventId, toolCalls[1].eventId);
  assert.equal(toolCalls[0].fence, 1);
  assert.equal(toolCalls[0].epoch, 2);
  assert.equal(result.stopVerified, true);
});
