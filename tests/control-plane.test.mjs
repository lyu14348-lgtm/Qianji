import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, randomBytes } from "node:crypto";
import { createApplication } from "../server/index.mjs";
import { listenFixture } from "./fixtures/http.mjs";
const origin = "http://127.0.0.1:4173";
const snapshot = {
  provider: "codex",
  status: "authenticated_subscription",
  plan: "fixture-plan",
  models: [{ id: "balanced-fixture", name: "Balanced", isDefault: true }],
  quota: [],
  capturedAt: new Date().toISOString(),
  allowExtraCost: false,
};
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "three-body-control-"));
  const app = createApplication({
    requireEmailVerification: false,
    dataDir: dir,
    discovery: async (provider) => ({ ...snapshot, provider }),
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const base = await listenFixture(app.server);
  const password = randomBytes(6).toString("hex");
  const client = () => {
    let cookie = "";
    return async (path, method = "GET", body, token) => {
      const response = await fetch(base + "/api" + path, {
        method,
        signal: AbortSignal.timeout(5000),
        headers: {
          Origin: origin,
          "X-TB-Request": "1",
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.headers.get("set-cookie"))
        cookie = response.headers.get("set-cookie").split(";")[0];
      return { status: response.status, data: await response.json() };
    };
  };
  const owner = client();
  await owner("/setup", "POST", { name: "测试所有者", password });
  const state = (await owner("/state")).data,
    channel = state.channels[0].id;
  const invite = (await owner("/invites", "POST", { channels: [channel] }))
    .data;
  const other = client();
  await other("/invites/redeem", "POST", {
    name: "测试成员",
    password,
    token: invite.token,
  });
  const otherState = (await other("/state")).data;
  return { app, owner, other, otherState, channel, client };
}
async function pair(f, name = "测试电脑") {
  const code = (await f.owner("/devices/pairing", "POST", {})).data.code;
  const device = await f.client()(
    "/runner/pair",
    "POST",
    { code, name, platform: "win32", release: "fixture" },
    undefined,
  );
  assert.equal(device.status, 201);
  return { device: device.data, code };
}
const newTask = (f, title = "接口契约", dependencies = []) => ({
  channelId: f.channel,
  title,
  goal: "明确字段和验收",
  agentId: "agent-codex",
  dependencies,
  requestId: randomUUID(),
});
test("device pairing is one use; tokens hashed; cross-user access denied; revoked tokens cannot heartbeat", async (t) => {
  const f = await fixture(t);
  const { device, code } = await pair(f);
  assert.equal((await f.owner("/devices")).data.length, 1);
  assert.equal((await f.other("/devices")).data.length, 0);
  assert.ok(
    !JSON.stringify(f.app.db.prepare("SELECT * FROM devices").get()).includes(
      device.token,
    ),
  );
  assert.equal(
    (await f.other("/devices/" + device.deviceId, "DELETE")).status,
    404,
  );
  assert.equal(
    (
      await f.client()("/runner/pair", "POST", {
        code,
        name: "重复",
        platform: "win32",
        release: "fixture",
      })
    ).status,
    410,
  );
  assert.equal(
    (await f.client()("/runner/heartbeat", "POST", { epoch: 2 }, device.token))
      .status,
    409,
  );
  assert.equal(
    (await f.client()("/runner/heartbeat", "POST", { epoch: 1 }, device.token))
      .status,
    200,
  );
  await f.owner("/devices/" + device.deviceId, "DELETE");
  assert.equal(
    (await f.client()("/runner/heartbeat", "POST", { epoch: 1 }, device.token))
      .status,
    401,
  );
});
test("device snapshots and model selection are per-owner; discovered models only; extra cost disabled", async (t) => {
  const f = await fixture(t);
  const { device } = await pair(f);
  const runner = f.client();
  assert.equal(
    (
      await runner(
        "/runner/snapshots",
        "POST",
        { epoch: 1, snapshot },
        device.token,
      )
    ).status,
    200,
  );
  const profiles = (await f.owner("/agent-profiles")).data;
  assert.equal(profiles[0].snapshots[0].plan, "fixture-plan");
  assert.equal((await f.other("/agent-profiles")).data[0].snapshots.length, 0);
  assert.equal(
    (
      await f.owner("/agent-profiles/agent-codex/selection", "PUT", {
        mode: "fixed",
        model: "balanced-fixture",
        version: 0,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await f.owner("/agent-profiles/agent-codex/selection", "PUT", {
        mode: "fixed",
        model: "made-up",
        version: 1,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.other("/agent-profiles/agent-codex/selection", "PUT", {
        mode: "fixed",
        model: "balanced-fixture",
        version: 0,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await runner(
        "/runner/snapshots",
        "POST",
        { epoch: 1, snapshot: { ...snapshot, allowExtraCost: true } },
        device.token,
      )
    ).status,
    400,
  );
});
test("read-only local discovery is owner-only, and does not grant task execution", async (t) => {
  const f = await fixture(t);
  assert.equal(
    (await f.other("/agent-profiles/agent-codex/probe", "POST", {})).status,
    403,
  );
  assert.equal(
    (await f.owner("/agent-profiles/agent-codex/probe", "POST", {})).data
      .status,
    "authenticated_subscription",
  );
  const d = (await f.owner("/devices")).data[0];
  assert.equal(d.capabilities.executionAllowed, false);
  await f.owner("/devices/" + d.id, "DELETE");
  assert.equal(
    (await f.owner("/agent-profiles/agent-codex/probe", "POST", {})).status,
    200,
  );
});
test("task creation is idempotent; dependencies stay in project; pause/resume/cancel enforce versions", async (t) => {
  const f = await fixture(t);
  const request = newTask(f);
  const created = await f.owner("/tasks", "POST", request);
  assert.equal(created.status, 201);
  const task = created.data;
  assert.equal((await f.owner("/tasks", "POST", request)).data.id, task.id);
  assert.equal(
    (await f.owner("/tasks", "POST", { ...request, title: "不同内容" })).status,
    409,
  );
  assert.equal(
    (await f.owner("/tasks", "POST", newTask(f, "依赖任务", [task.id]))).status,
    201,
  );
  assert.equal(
    (await f.owner("/tasks", "POST", newTask(f, "未知依赖", ["invalid"])))
      .status,
    400,
  );
  assert.equal(
    (
      await f.other("/tasks/" + task.id, "PATCH", {
        action: "pause",
        version: 1,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.owner("/tasks/" + task.id, "PATCH", {
        action: "pause",
        version: 1,
      })
    ).data.state,
    "paused",
  );
  assert.equal(
    (
      await f.owner("/tasks/" + task.id, "PATCH", {
        action: "resume",
        version: 1,
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await f.owner("/tasks/" + task.id, "PATCH", {
        action: "resume",
        version: 2,
      })
    ).data.state,
    "queued",
  );
  assert.equal(
    (
      await f.owner("/tasks/" + task.id, "PATCH", {
        action: "cancel",
        version: 3,
      })
    ).data.state,
    "cancelled",
  );
  const events = (await f.owner("/tasks/" + task.id + "/events")).data;
  assert.equal(events.filter((e) => e.kind.startsWith("task.")).length, 4);
  assert.ok(events.some((e) => e.kind === "admission.blocked"));
});
test("expired active run blocks migration; no claimed execution is fabricated", async (t) => {
  const f = await fixture(t);
  const { device } = await pair(f);
  const runner = f.client();
  assert.equal(
    (await runner("/runner/projects", "GET", undefined, device.token)).data[0]
      .id,
    f.channel,
  );
  const ws = (
    await runner(
      "/runner/workspaces",
      "POST",
      { epoch: 1, channelId: f.channel, name: "fixture", path: "D:\\fixture" },
      device.token,
    )
  ).data;
  const task = (await f.owner("/tasks", "POST", newTask(f))).data;
  const id = randomUUID();
  f.app.db
    .prepare("INSERT INTO task_runs VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(
      id,
      task.id,
      device.deviceId,
      ws.id,
      "agent-codex",
      "running",
      1,
      Date.now() - 100,
      Date.now() - 200,
      Date.now() - 200,
    );
  f.app.db.prepare("UPDATE tasks SET state='running' WHERE id=?").run(task.id);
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
  const claim = await runner(
    "/runner/claim",
    "POST",
    { epoch: 1, claimId: randomUUID() },
    device.token,
  );
  assert.equal(claim.status, 200);
  assert.equal(claim.data.run, null);
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM task_runs").get().n, 1);
});
