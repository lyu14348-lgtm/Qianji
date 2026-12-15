import { test } from "node:test";
import assert from "node:assert/strict";
import { RunnerMaintenance } from "../runner/maintenance.mjs";
test("device heartbeats continue while read-only discovery is waiting", async (t) => {
  let beats = 0,
    release,
    probes = 0;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const m = new RunnerMaintenance({
    epoch: 1,
    periodMs: 5,
    refreshMs: 60000,
    request: async (path) => {
      if (path === "/heartbeat") {
        beats++;
        if (beats >= 3) release();
        return { epoch: 1 };
      }
      return { ok: true };
    },
    discover: async () => {
      probes++;
      await waiting;
      return [{ provider: "codex", status: "fixture-only" }];
    },
  });
  t.after(() => m.stop());
  await m.start();
  assert.ok(beats >= 3);
  assert.equal(probes, 1);
});
test("revoked maintenance stops authority and never posts a discovered snapshot afterwards", async () => {
  let lost = 0,
    uploads = 0;
  const m = new RunnerMaintenance({
    epoch: 1,
    request: async (path) => {
      if (path === "/heartbeat")
        throw Object.assign(new Error("Revoked fixture"), { status: 401 });
      uploads++;
    },
    discover: async () => [{ provider: "fixture" }],
    onLost: () => lost++,
  });
  await m.start();
  assert.equal(lost, 1);
  assert.equal(m.healthy, false);
  assert.equal(uploads, 0);
  assert.equal(m.stopped, true);
});
