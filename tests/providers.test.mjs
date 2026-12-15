import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { StdioRpc } from "../runner/rpc.mjs";
import {
  CodexAdapter,
  normalizeCodexQuota,
} from "../runner/providers/codex.mjs";
import { findProvider } from "../runner/discovery.mjs";
import { coordinatorUrl } from "../runner/daemon.mjs";
import { LoginBroker } from "../runner/login-broker.mjs";
import { providerEnvironment } from "../runner/environment.mjs";
const fixture = resolve("tests/fixtures/rpc-provider.mjs");
test("Codex wire adapter handshakes, discovers safe account/model/quota fields without starting a turn", async () => {
  const adapter = new CodexAdapter({
    command: process.execPath,
    args: [fixture],
  });
  try {
    const value = await adapter.discover();
    assert.equal(value.status, "authenticated_subscription");
    assert.equal(value.plan, "plus");
    assert.equal(value.models[0].id, "balanced-fixture");
    assert.equal(value.quota[0].primary.remainingPercent, 65);
    assert.equal(value.allowExtraCost, false);
    assert.ok(value.accountRef.startsWith("acct_"));
    assert.ok(!JSON.stringify(value).includes("never-store"));
    assert.ok(!JSON.stringify(value).includes("SHOULD_NOT_SURVIVE"));
    assert.equal(value.capabilities.execution, "unverified");
  } finally {
    await adapter.close();
  }
});
test("bounded RPC rejects bad frames, oversize frames, timeout and process exit", async () => {
  for (const [mode, expected] of [
    ["malformed", "PROTOCOL_INVALID"],
    ["large", "FRAME_TOO_LARGE"],
    ["timeout", "REQUEST_TIMEOUT"],
  ]) {
    const rpc = new StdioRpc(process.execPath, [fixture, mode], {
      maxFrameBytes: 128,
      timeoutMs: mode === "timeout" ? 150 : 3000,
    });
    try {
      await assert.rejects(rpc.request("test"), (e) => e.code === expected);
    } finally {
      await rpc.close();
    }
  }
  const rpc = new StdioRpc(process.execPath, ["-e", "process.exit(0)"]);
  try {
    await assert.rejects(rpc.request("test"), (e) =>
      ["PROCESS_EXITED", "PIPE_CLOSED"].includes(e.code),
    );
  } finally {
    await rpc.close();
  }
});
test("unknown quota is not converted to zero; missing CLI path never uses a shell", async () => {
  assert.deepEqual(normalizeCodexQuota({}), []);
  const q = normalizeCodexQuota({
    rateLimits: { primary: { usedPercent: null } },
  });
  assert.equal(q[0].primary.remainingPercent, null);
  assert.equal(await findProvider("codex", { path: "" }), null);
  assert.equal(await findProvider("codex", { override: "relative.exe" }), null);
});
test("runner refuses remote plaintext or credential-bearing coordinator URLs", () => {
  assert.equal(
    coordinatorUrl("http://127.0.0.1:4318"),
    "http://127.0.0.1:4318",
  );
  assert.equal(
    coordinatorUrl("https://workspace.example.invalid"),
    "https://workspace.example.invalid",
  );
  for (const url of [
    "http://example.invalid",
    "https://user:secret@example.invalid",
    "https://example.invalid/path",
    "https://example.invalid/?x=secret",
  ])
    assert.throws(() => coordinatorUrl(url));
});
test("private device login uses official URL, owner scope, verified account completion and code erasure", async () => {
  const broker = new LoginBroker({
    factory: async () =>
      new CodexAdapter({ command: process.execPath, args: [fixture] }),
  });
  try {
    const flow = await broker.start("owner");
    assert.equal(flow.status, "waiting");
    assert.equal(flow.userCode, "FIXTURE-ONLY");
    assert.equal(broker.get(flow.id, "other"), null);
    for (
      let i = 0;
      i < 100 && broker.get(flow.id, "owner").status !== "succeeded";
      i++
    )
      await new Promise((r) => setTimeout(r, 10));
    const result = broker.get(flow.id, "owner");
    assert.equal(result.status, "succeeded");
    assert.equal(result.userCode, undefined);
    assert.equal(result.verificationUrl, undefined);
  } finally {
    await broker.close();
  }
});
test("private login cannot be taken over by another owner and cancellation expires the code", async () => {
  const broker = new LoginBroker({
    factory: async () =>
      new CodexAdapter({
        command: process.execPath,
        args: [fixture, "login-wait"],
      }),
  });
  try {
    const flow = await broker.start("owner");
    await assert.rejects(broker.start("other"), /PROFILE_BUSY/);
    assert.equal(await broker.cancel(flow.id, "other"), null);
    const result = await broker.cancel(flow.id, "owner");
    assert.equal(result.status, "cancelled");
    assert.equal(result.userCode, undefined);
  } finally {
    await broker.close();
  }
});
test("provider process receives no host tool pipe, internal originator or extra-cost API credentials", () => {
  const env = providerEnvironment({
    PATH: "fixture-path",
    USERPROFILE: "fixture-user",
    OPENAI_API_KEY: "fixture-api-secret",
    CODEX_APP_TOOLS_PIPE_PATH: "fixture-pipe",
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "fixture-host",
    CODEX_SANDBOX_NETWORK_DISABLED: "1",
  });
  assert.deepEqual(env, {
    PATH: "fixture-path",
    USERPROFILE: "fixture-user",
    CODEX_SANDBOX_NETWORK_DISABLED: "1",
  });
});
test("concurrent starts share a single configuration-domain login flow", async () => {
  const broker = new LoginBroker({
    factory: async () =>
      new CodexAdapter({
        command: process.execPath,
        args: [fixture, "login-wait"],
      }),
  });
  try {
    const a = broker.start("owner");
    await assert.rejects(broker.start("other"), /PROFILE_BUSY/);
    const [first, second] = await Promise.all([a, broker.start("owner")]);
    assert.equal(first.id, second.id);
    assert.equal(broker.flows.size, 1);
  } finally {
    await broker.close();
  }
});
