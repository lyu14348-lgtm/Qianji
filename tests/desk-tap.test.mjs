import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { handoffFixture } from "./fixtures/handoff.mjs";
import { buildDeskTap } from "../scripts/build-desk-tap.mjs";
import { resolve } from "node:path";
async function paired(t, allowTap) {
  const { f, installationId, channel, workspace, agent, call } =
    await handoffFixture(t);
  const scope = {
    channelId: channel,
    agentId: agent,
    workspaceId: workspace.id,
  };
  const hostPath = "/computer/desk-view/";
  const { host, code } = await call(hostPath + "start", "POST", {
    ...scope,
    installationId,
    allowTap,
  });
  const phoneSession = randomUUID();
  f.app.db
    .prepare("INSERT INTO sessions VALUES(?,?,?)")
    .run(
      createHash("sha256").update(phoneSession).digest("hex"),
      f.user.id,
      Date.now() + 60000,
    );
  const phone = (action, data) =>
    f.owner("/desk-view/" + action, "POST", data, undefined, {
      Cookie: "tb_session=" + phoneSession,
    });
  const pc = (action, data = {}) =>
    f.owner(hostPath + action, "POST", { host, ...data });
  const joined = await phone("join", { ...scope, code });
  assert.equal(joined.status, 200);
  assert.ok(joined.data.remainingMs > 0 && joined.data.remainingMs <= 300000);
  assert.equal(!!joined.data.canTap, allowTap);
  const { viewer } = joined.data;
  const frame = () => phone("frame", { viewer });
  const publish = (tapReady = true) =>
    pc("publish", {
      tapReady,
      image: Buffer.from([255, 216, 255, 224, 0, 255, 217]).toString("base64"),
    });
  const tap = (seq, extra = {}) =>
    phone("tap", { viewer, seq, x: 0.4, y: 0.5, ...extra });
  return { pc, phone, publish, tap, frame, viewer, f, agent, workspace };
}
test("view-only pairing never acquires control on viewer request", async (t) => {
  const { tap, frame, publish } = await paired(t, false);
  await publish();
  assert.equal((await frame()).data.seq, 1);
  assert.equal((await tap(1)).status, 403);
});
test("bound frame, one in-flight tap, host permission exactly once, result acknowledgement", async (t) => {
  const { tap, frame, publish, pc, viewer } = await paired(t, true);
  await publish();
  assert.equal((await tap(1)).status, 409);
  assert.equal((await frame()).data.canTap, true);
  assert.equal((await tap(1, { viewer: viewer + "x" })).status, 410);
  for (const extra of [
    { x: 1 },
    { x: "1" },
    { y: 0 },
    { command: "anything" },
    { button: "right" },
  ]) {
    assert.equal((await tap(1, extra)).status, 400);
  }
  assert.equal((await tap(1)).status, 200);
  assert.equal((await tap(1)).status, 409);
  const issued = (await publish()).data.tap;
  assert.equal(issued.seq, 1);
  assert.equal(issued.x, 0.4);
  const { ticket } = issued;
  assert.equal((await pc("publish")).data.tap, undefined);
  assert.equal((await pc("permit", { ticket: "wrong" })).status, 409);
  assert.equal(
    (await pc("publish", { tapSeq: 1, ticket, tapResult: "done" })).status,
    409,
  );
  assert.equal((await pc("permit", { ticket })).data.ok, true);
  assert.equal((await pc("permit", { ticket })).status, 409);
  assert.equal(
    (await pc("publish", { tapSeq: 1, ticket, tapResult: "done" })).status,
    200,
  );
  const ack = (await frame()).data;
  assert.equal(ack.tapSeq, 1);
  assert.equal(ack.tapResult, "done");
  assert.equal(ack.tapReady, false);
  assert.equal((await tap(1)).status, 409);
  assert.equal((await tap(2)).status, 409);
});
test("frames without a verified foreground do not accept taps or restore a stale click", async (t) => {
  const { publish, tap, frame } = await paired(t, true);
  await publish(false);
  assert.equal((await frame()).data.tapReady, false);
  assert.equal((await tap(1)).status, 409);
  await publish();
  assert.equal((await frame()).data.tapReady, true);
  assert.equal((await tap(2)).status, 200);
  assert.equal((await publish(false)).data.tap, undefined);
  assert.equal((await frame()).data.tapResult, "blocked");
  await publish();
  await frame();
  assert.equal((await tap(2)).status, 409);
  assert.equal((await tap(4)).status, 200);
});
test("removing a grant after delivery prevents the final tap permit", async (t) => {
  const { publish, tap, frame, pc, f, agent, workspace } = await paired(
    t,
    true,
  );
  await publish();
  await frame();
  await tap(1);
  const { ticket } = (await publish()).data.tap;
  f.app.db
    .prepare(
      "UPDATE agent_access SET state='revoked' WHERE workspace_id=? AND agent_id=?",
    )
    .run(workspace.id, agent);
  assert.notEqual((await pc("permit", { ticket })).status, 200);
  assert.equal((await frame()).status, 410);
});

test("capture latency counts against frame lifetime and only known tap reasons reach the viewer", async (t) => {
  const { publish, tap, frame, pc } = await paired(t, true);
  const image = Buffer.from([255, 216, 255, 0, 255, 217]).toString("base64");
  await pc("publish", { image, tapReady: true, captureMs: 3100 });
  const late = (await frame()).data;
  assert.equal(late.tapReady, false);
  assert.ok(late.frameAgeMs >= 3100);
  assert.equal((await tap(late.seq)).status, 409);
  for (const reason of ["busy", "private-window-name"]) {
    await publish();
    const next = (await frame()).data;
    assert.equal((await tap(next.seq)).status, 200);
    const issued = (await publish()).data.tap;
    await pc("publish", {
      tapSeq: issued.seq,
      ticket: issued.ticket,
      tapResult: "blocked",
      tapReason: reason,
    });
    const result = (await frame()).data;
    assert.equal(result.tapReason, reason === "busy" ? "busy" : undefined);
    assert.ok(!JSON.stringify(result).includes("private-window-name"));
  }
});
test("no replay of older screen or disconnected viewer grant", async (t) => {
  const { tap, frame, publish, pc, phone, viewer } = await paired(t, true);
  await publish();
  await frame();
  for (let i = 0; i < 3; i++) await publish();
  assert.equal((await tap(1)).status, 409);
  await frame();
  assert.equal((await tap(4)).status, 200);
  const { ticket } = (await publish()).data.tap;
  await phone("stop", { viewer });
  assert.equal((await pc("permit", { ticket })).status, 410);
});
test("helper output cannot be written into the source tree", async () => {
  await assert.rejects(buildDeskTap(resolve("desktop")), /staging folder/);
});
