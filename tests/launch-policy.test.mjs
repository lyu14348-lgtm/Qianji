import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { platformFixture } from "./fixtures/platform.mjs";
import { join, parse, resolve } from "node:path";
import {
  compileLaunchPolicy,
  createLaunchFactory,
} from "../runner/launch-policy.mjs";
const hash = (v) => createHash("sha256").update(v).digest("hex");
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "three-body-launch-code-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "workspace"),
    executable = join(dir, "fixture.exe");
  await mkdir(path);
  await writeFile(executable, "not executable; code-test fixture only");
  const compiled = compileLaunchPolicy({
    workspace: path,
    executable,
    mode: "elevated",
  });
  const accountRef = "acct_" + hash("fixture-owner"),
    clock = () => 1800000000000;
  const snapshot = {
    status: "authenticated_subscription",
    accountRef,
    version: "fixture-v1",
    allowExtraCost: false,
    noExtraCostVerified: true,
    billingControl: { source: "official_cli", disabled: true },
    models: [{ id: "balanced-fixture" }],
    quota: [{ primary: { remainingPercent: 80 } }],
  };
  const binding = {
    enabled: true,
    provider: "codex",
    accountRef,
    allowedModels: ["balanced-fixture"],
    policyVersion: 1,
    epoch: 1,
    mode: "elevated",
    cliVersion: "fixture-v1",
    executableHash: hash("not executable; code-test fixture only"),
    report: {
      status: "verified",
      scope: "workspace",
      provider: "codex",
      mode: "elevated",
      deviceId: "device-fixture",
      epoch: 1,
      workspaceId: "workspace-fixture",
      workspaceHash: hash(path),
      executableHash: hash("not executable; code-test fixture only"),
      accountRef,
      cliVersion: "fixture-v1",
      policyHash: compiled.policyHash,
      capturedAt: new Date(clock()).toISOString(),
      providerExecutionVerified: true,
      toolBridgeVerified: true,
      nativeDelegationDisabled: true,
      approvalEscalationDenied: true,
      checks: Object.fromEntries(
        [
          "workspaceReadable",
          "workspaceWritable",
          "outsideWriteDenied",
          "secretReadDenied",
          "envReadDenied",
          "ungrantedReadDenied",
          "childInherits",
          "loopbackBlocked",
          "hostCanConnect",
          "outsideOriginalPreserved",
        ].map((k) => [k, true]),
      ),
    },
  };
  const config = {
    deviceId: "device-fixture",
    epoch: 1,
    workspaces: { "workspace-fixture": { path } },
    providers: { "agent-fixture": { executable, provider: "codex" } },
    launchBindings: { "workspace-fixture": { "agent-fixture": binding } },
  };
  const run = {
    deviceId: config.deviceId,
    agentId: "agent-fixture",
    workspaceId: "workspace-fixture",
    workspacePath: path,
    provider: "codex",
    model: "balanced-fixture",
    accountRef,
    policyVersion: 1,
    goal: "Fixture task",
    context: [],
  };
  const calls = [];
  const factory = createLaunchFactory({
    loadConfig: async () => structuredClone(config),
    discover: async (provider, options) => {
      calls.push({ kind: "discovery", provider, options });
      return structuredClone(snapshot);
    },
    execution: (options) => {
      calls.push({ kind: "constructor", options });
      return {
        execute: async (input) => {
          calls.push({ kind: "execute", input });
          return {
            outcome: "completed",
            summary: "fixture",
            stopVerified: false,
          };
        },
      };
    },
    clock,
  });
  return {
    config,
    binding,
    compiled,
    snapshot,
    run,
    factory,
    calls,
    path,
    executable,
  };
}
test("launch factory creates no execution during prepare and binds only local argv and cwd", async (t) => {
  const f = await fixture(t);
  const launch = await f.factory({
    ...f.run,
    command: "malicious.exe",
    args: ["--unsafe"],
  });
  assert.equal(f.calls.filter((c) => c.kind === "constructor").length, 0);
  const result = await launch.execute({});
  assert.equal(result.outcome, "completed");
  const options = f.calls.find((c) => c.kind === "constructor").options;
  assert.equal(options.command, f.executable);
  assert.equal(options.cwd, f.path);
  assert.deepEqual(options.args, f.compiled.args);
  assert.equal(
    f.calls.find((c) => c.kind === "execute").input.permissions,
    f.compiled.profile,
  );
  await assert.rejects(
    launch.execute({}),
    (e) => e.code === "LAUNCH_ALREADY_USED",
  );
});

test("discussion cannot reuse execution proof and requires verified write denial", async (t) => {
  const f = await fixture(t);
  const run = { ...f.run, accessMode: "discussion" };
  const compiled = compileLaunchPolicy({
    workspace: f.path,
    executable: f.executable,
    mode: "elevated",
    accessMode: "discussion",
  });
  assert.equal(compiled.policy.filesystem[resolve(f.path)], "read");
  assert.notEqual(compiled.policyHash, f.compiled.policyHash);
  await assert.rejects(
    f.factory(run),
    (e) => e.code === "LOCAL_CONFORMANCE_REQUIRED",
  );
  f.binding.discussionReport = {
    ...structuredClone(f.binding.report),
    policyHash: compiled.policyHash,
  };
  await assert.rejects(
    f.factory(run),
    (e) => e.code === "LOCAL_CONFORMANCE_REQUIRED",
  );
  f.binding.discussionReport.externalToolsDenied = true;
  f.binding.discussionReport.checks.workspaceWriteDenied = true;
  f.binding.discussionReport.checks.workspaceWritable = false;
  const launch = await f.factory(run);
  await launch.execute({});
  assert.equal(
    f.calls.find((c) => c.kind === "execute").input.accessMode,
    "discussion",
  );
  f.binding.discussionReport.externalToolsDenied = false;
  await assert.rejects(
    f.factory(run),
    (e) => e.code === "LOCAL_CONFORMANCE_REQUIRED",
  );
});
test("remote workspaces, models, identities and unsupported protocols cannot expand a local grant", async (t) => {
  const f = await fixture(t);
  for (const patch of [
    { deviceId: "foreign" },
    { workspacePath: resolve(f.path, "..") },
    { model: "powerful-foreign" },
    { accountRef: "acct_" + hash("foreign") },
    { policyVersion: 2 },
    { provider: "custom-unknown" },
  ])
    await assert.rejects(f.factory({ ...f.run, ...patch }));
  assert.equal(f.calls.length, 0);
});
test("missing, stale, fixture-only or incomplete conformance never reaches a provider", async (t) => {
  const f = await fixture(t),
    original = structuredClone(f.binding.report);
  for (const patch of [
    { fixtureOnly: true },
    { capturedAt: new Date(0).toISOString() },
    { policyHash: hash("changed") },
    { epoch: 2 },
    { toolBridgeVerified: false },
    { nativeDelegationDisabled: false },
    { checks: {} },
  ]) {
    f.binding.report = { ...original, ...patch };
    await assert.rejects(
      f.factory(f.run),
      (e) => e.code === "LOCAL_CONFORMANCE_REQUIRED",
    );
  }
  assert.equal(f.calls.length, 0);
});
test("changed CLI bytes are rejected before discovery", async (t) => {
  const f = await fixture(t);
  await writeFile(f.executable, "changed fake file");
  await assert.rejects(
    f.factory(f.run),
    (e) => e.code === "CLI_BINARY_CHANGED",
  );
  assert.equal(f.calls.length, 0);
});
test("live identity, version, billing or quota changes deny the launch", async (t) => {
  const f = await fixture(t),
    original = structuredClone(f.snapshot);
  for (const patch of [
    { accountRef: "acct_" + hash("changed") },
    { version: "new-version" },
    { noExtraCostVerified: false },
    { billingControl: { source: "manual", disabled: true } },
    { quota: [{ primary: { remainingPercent: 0 } }] },
  ]) {
    Object.assign(f.snapshot, original, patch);
    await assert.rejects(
      f.factory(f.run),
      (e) => e.code === "LIVE_ACCOUNT_POLICY_CHANGED",
    );
  }
  assert.equal(f.calls.filter((c) => c.kind === "constructor").length, 0);
});
test("local revocation and cancellation after preparation consume no model turn", async (t) => {
  const f = await fixture(t),
    launch = await f.factory(f.run);
  f.binding.enabled = false;
  await assert.rejects(
    launch.execute({}),
    (e) => e.code === "LOCAL_GRANT_MISSING",
  );
  f.binding.enabled = true;
  const next = await f.factory(f.run),
    controller = new AbortController();
  controller.abort();
  assert.equal(
    (await next.execute({ signal: controller.signal })).outcome,
    "stopped",
  );
  assert.equal(f.calls.filter((c) => c.kind === "constructor").length, 0);
});
test("compiled policies cannot grant a filesystem root, workspace ancestor or weaker mode", () => {
  const workspace = resolve(".cache/fake-project"),
    executable = resolve(".cache/fake.exe");
  for (const patch of [
    { workspace: parse(workspace).root },
    { readable: [parse(workspace).root] },
    { readable: [resolve(workspace, "..")] },
    { mode: "unelevated" },
  ])
    assert.throws(() =>
      compileLaunchPolicy({
        workspace,
        executable,
        mode: "elevated",
        ...patch,
      }),
    );
  const a = compileLaunchPolicy({ workspace, executable, mode: "elevated" });
  const b = compileLaunchPolicy({ workspace, executable, mode: "mxc" });
  assert.notEqual(a.policyHash, b.policyHash);
  assert.equal(a.policy.network.enabled, false);
});
test("runner workspace inventory is scoped to its own paired computer", async (t) => {
  const f = await platformFixture(t),
    a = await f.node(),
    b = await f.node();
  for (const [own, foreign] of [
    [a, b],
    [b, a],
  ]) {
    const result = await own.call(
      "/runner/workspaces",
      "GET",
      undefined,
      own.device.token,
    );
    assert.equal(result.status, 200);
    assert.equal(result.data.length, 1);
    assert.equal(result.data[0].id, own.workspaceId);
    assert.equal(result.data[0].grantVersion, 1);
    assert.notEqual(result.data[0].id, foreign.workspaceId);
  }
});
