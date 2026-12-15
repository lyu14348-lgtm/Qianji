import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { createApplication } from "../../server/index.mjs";
import { listenFixture } from "./http.mjs";
export async function platformFixture(
  test,
  {
    allowFixtureIsolation = true,
    sendMail = null,
    origins,
    backupConfig,
    backupArchiveFactory,
    pushTransport,
    pushInterval,
    backupCloudFactory,
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "three-body-scheduler-"));
  const app = createApplication({
    sendMail,
    requireEmailVerification: false,
    dataDir: dir,
    localDiscovery: false,
    backupConfig,
    backupArchiveFactory,
    pushTransport,
    pushInterval,
    backupCloudFactory,
    ...(origins ? { origins } : {}),
    ...(allowFixtureIsolation
      ? {
          isolationVerifier: (r) =>
            r.fixtureOnly === true && r.verified === true,
        }
      : {}),
  });
  test.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const server = await listenFixture(app.server);
  function client() {
    let cookie = "";
    return async (path, method = "GET", body, token, extraHeaders = {}) => {
      const res = await fetch(server + "/api" + path, {
        method,
        signal: AbortSignal.timeout(5000),
        headers: {
          Origin: "http://127.0.0.1:4173",
          "Content-Type": "application/json",
          "X-TB-Request": "1",
          ...(cookie ? { Cookie: cookie } : {}),
          ...(token ? { Authorization: "Bearer " + token } : {}),
          ...extraHeaders,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.headers.get("set-cookie"))
        cookie = res.headers.get("set-cookie").split(";")[0];
      return { status: res.status, data: await res.json() };
    };
  }
  const owner = client();
  const response = await owner("/setup", "POST", {
    name: "调度测试所有者",
    password: randomBytes(6).toString("hex"),
  });
  if (response.status !== 201) throw new Error("Fixture setup failed");
  const state = (await owner("/state")).data;
  const channel = state.channels[0].id;
  return {
    dir,
    app,
    owner,
    client,
    channel,
    user: state.me,
    async node({
      agentId = "agent-codex",
      name = "Fixture computer",
      isolated = true,
      accountRef = "acct_" +
        createHash("sha256").update(randomUUID()).digest("hex"),
    } = {}) {
      const code = (await owner("/devices/pairing", "POST", {})).data.code;
      const call = client();
      const device = (
        await call("/runner/pair", "POST", {
          code,
          name,
          platform: "win32",
          release: "fixture",
        })
      ).data;
      const ws = (
        await call(
          "/runner/workspaces",
          "POST",
          {
            epoch: 1,
            channelId: channel,
            path: "D:\\fixture\\" + randomUUID(),
            name: "Fixture workspace",
          },
          device.token,
        )
      ).data;
      const report = {
        deviceId: device.deviceId,
        workspaceId: ws.id,
        fixtureOnly: true,
        verified: isolated,
      };
      await call(
        `/runner/workspaces/${ws.id}/isolation`,
        "POST",
        { epoch: 1, report },
        device.token,
      );
      const snapshot = {
        provider: "codex",
        status: "authenticated_subscription",
        accountRef,
        plan: "fixture",
        models: [
          {
            id: "powerful-fixture",
            name: "Powerful fixture",
            isDefault: false,
          },
          { id: "balanced-fixture", name: "Balanced fixture", isDefault: true },
        ],
        quota: [{ id: "shared", primary: { remainingPercent: 80 } }],
        capturedAt: new Date().toISOString(),
        allowExtraCost: false,
        noExtraCostVerified: true,
        billingControl: { source: "official_cli", disabled: true },
      };
      await call(
        "/runner/snapshots",
        "POST",
        { epoch: 1, snapshot },
        device.token,
      );
      const grant = {
        enabled: true,
        allowExtraCost: false,
        allowedAgents: [agentId],
        preferredModels: [],
        version: 0,
      };
      const granted = await owner(`/workspaces/${ws.id}/grant`, "PUT", grant);
      if (granted.status !== 200)
        throw new Error("Fixture grant failed " + JSON.stringify(granted.data));
      return {
        device,
        workspaceId: ws.id,
        report,
        snapshot,
        call,
        grant,
        claim: (claimId = device.deviceId) =>
          call("/runner/claim", "POST", { epoch: 1, claimId }, device.token),
        event: (run, operation, extra = {}) =>
          call(
            `/runner/runs/${run.id}/${operation}`,
            "POST",
            {
              epoch: 1,
              fence: run.fence,
              claimId: run.claimId,
              eventId: randomUUID(),
              ...extra,
            },
            device.token,
          ),
      };
    },
    task: (
      title = "Fixture task",
      agentId = "agent-codex",
      dependencies = [],
    ) =>
      owner("/tasks", "POST", {
        channelId: channel,
        title,
        goal: "Fixture scheduler verification only",
        agentId,
        dependencies,
        requestId: randomUUID(),
      }),
  };
}
