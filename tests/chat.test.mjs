import { test } from "node:test";
import { createProviderDiscoveryCache } from "../desktop/provider-cache.mjs";
test("provider status discovery shares in-flight and short-lived results without retaining failures", async () => {
  let now = 0,
    calls = 0;
  const discover = createProviderDiscoveryCache({
    clock: () => now,
    ttlMs: 30,
    discover: async () => {
      calls++;
      if (calls === 3) throw Error("probe");
      return { calls };
    },
  });
  assert.deepEqual(await Promise.all([discover("codex"), discover("codex")]), [
    { calls: 1 },
    { calls: 1 },
  ]);
  await discover("codex");
  assert.equal(calls, 1);
  now = 31;
  await discover("codex");
  assert.equal(calls, 2);
  now = 62;
  await assert.rejects(discover("codex"));
  await discover("codex");
  assert.equal(calls, 4);
});
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { codexChat } from "../runner/providers/codex-chat.mjs";
import { antigravityChat } from "../runner/providers/antigravity-chat.mjs";
import { qoderChat } from "../runner/providers/qoder-chat.mjs";
import { createDesktopChat } from "../desktop/chat.mjs";
import { discussionModel, discussionQuota } from "../runner/chat-policy.mjs";
import { COMPUTER_ACTION_SCHEMA } from "../runner/computer-loop.mjs";
test("Codex computer actions request structured output and ignore commentary as executable data", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "tb-json-chat-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const answer = await codexChat({
    command: resolve("tests/fixtures/chat-provider.mjs"),
    cwd,
    model: "fixture",
    name: "Codex",
    context: [{ body: "Fixture" }],
    instructions: "Return JSON",
    outputSchema: COMPUTER_ACTION_SCHEMA,
    timeoutMs: 4000,
  });
  assert.equal(answer.ok, true);
  assert.deepEqual(JSON.parse(answer.body), {
    action: "reply",
    body: "STRUCTURED_FINAL_OK",
  });
  assert.ok(!answer.body.includes("wrong.txt"));
});

test("routine discussion prefers a light model without mistaking gemini for mini; quota pools remain provider/model scoped", () => {
  const models = [
    { id: "gemini-4-neon-high", isDefault: true },
    { id: "gemini-4-neon-low" },
    { id: "claude-sonnet-high" },
  ];
  assert.equal(discussionModel(models), "gemini-4-neon-low");
  assert.equal(
    discussionModel(models, { mode: "fixed", model: "claude-sonnet-high" }),
    "claude-sonnet-high",
  );
  const snapshot = {
    quota: [
      { id: "gemini-weekly", primary: { remainingPercent: 20 } },
      { id: "3p-weekly", primary: { remainingPercent: 0 } },
    ],
  };
  assert.equal(
    discussionQuota(snapshot, "antigravity", "gemini-4-neon-low"),
    null,
  );
  assert.equal(
    discussionQuota(snapshot, "antigravity", "claude-sonnet-high"),
    "quota_exhausted",
  );
});

test("Codex conversation denies permission requests, handles early events and rejects foreign-thread output", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "tb-chat-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let read = 0;
  const answer = await codexChat({
    command: resolve("tests/fixtures/chat-provider.mjs"),
    cwd,
    model: "fixture",
    name: "Codex",
    context: [{ body: "Hello" }],
    onRead: () => read++,
    timeoutMs: 4000,
  });
  assert.deepEqual(answer, {
    ok: true,
    body: "Codex fixture reply",
    read: true,
  });
  assert.equal(read, 1);
});
test("Antigravity conversation uses strict deny rules and disables paid AI credits", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "tb-agy-chat-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  assert.deepEqual(
    await antigravityChat({
      command: resolve("tests/fixtures/chat-provider.mjs"),
      cwd,
      model: "fixture",
      name: "Antigravity",
      context: [],
      timeoutMs: 4000,
    }),
    { ok: true, body: "ACP fixture reply", read: true },
  );
});

test("a locally accepted input rejected by the provider stays unread and reports the actual region blocker", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "tb-region-chat-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let reads = 0;
  const result = await antigravityChat({
    command: resolve("tests/fixtures/chat-provider.mjs"),
    cwd,
    model: "region-fixture",
    name: "Antigravity",
    context: [],
    timeoutMs: 4000,
    onRead: () => reads++,
  });
  assert.equal(result.ok, false);
  assert.equal(result.read, false);
  assert.equal(reads, 0);
  assert.equal(result.reason, "region_unavailable");
});
test("desktop conversation cannot fall back to a paid API account or an unlisted model", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "tb-host-chat-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let calls = 0;
  const snapshot = {
    status: "authenticated_other",
    models: [{ id: "fixture" }],
    quota: [{ primary: { remainingPercent: 90 } }],
  };
  const chat = createDesktopChat({
    dataDir,
    find: async () => resolve("tests/fixtures/chat-provider.mjs"),
    discover: async () => snapshot,
    transport: async () => {
      calls++;
      return { ok: true, read: true, body: "yes" };
    },
  });
  const job = {
    provider: "codex",
    model: "fixture",
    name: "Codex",
    context: [],
  };
  assert.equal((await chat(job)).ok, false);
  assert.equal(calls, 0);
  snapshot.status = "authenticated_subscription";
  assert.equal((await chat({ ...job, model: "not-allowed" })).ok, false);
  assert.equal(calls, 0);
  assert.equal((await chat(job)).ok, true);
  assert.equal(calls, 1);
});

test("Qoder replies with denied tools, filtered credentials and a single read after actual model output", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "tb-qoder-chat-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let reads = 0;
  const options = {
    command: resolve("tests/fixtures/qoder-chat-provider.mjs"),
    cwd,
    name: "Qoder",
    context: [],
    timeoutMs: 3000,
    onRead: () => reads++,
    env: {
      ...process.env,
      OPENAI_API_KEY: "must-not-pass",
      QODER_PERSONAL_ACCESS_TOKEN: "must-not-pass",
    },
  };
  assert.deepEqual(await qoderChat({ ...options, model: "fixture" }), {
    ok: true,
    body: "Qoder fixture reply",
    read: true,
  });
  assert.equal(reads, 1);
  for (const [model, reason] of [
    ["auth", "login_required"],
    ["quota", "quota_exhausted"],
    ["unsafe", "protocol_rejected"],
    ["tool", "protocol_rejected"],
    ["forged", "protocol_rejected"],
    ["timeout", "reply_timeout"],
  ]) {
    reads = 0;
    const result = await qoderChat({
      ...options,
      model,
      timeoutMs: model === "timeout" ? 400 : 3000,
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.equal(result.read, false);
    assert.equal(reads, 0);
  }
});

test("Qoder auto mode prefers Efficient; unavailable quota only permits verified browser membership and never masks known exhaustion", () => {
  const models = [{ id: "ultimate", isDefault: true }, { id: "efficient" }];
  assert.equal(discussionModel(models, null, "qoder"), "efficient");
  assert.equal(
    discussionModel(models, { mode: "fixed", model: "ultimate" }, "qoder"),
    "ultimate",
  );
  assert.equal(
    discussionQuota({ quota: [] }, "qoder", "efficient"),
    "quota_unknown",
  );
  assert.equal(
    discussionQuota(
      { quota: [], membershipAuthVerified: true },
      "qoder",
      "efficient",
    ),
    null,
  );
  assert.equal(
    discussionQuota(
      {
        quota: [{ primary: { remainingPercent: 0 } }],
        membershipAuthVerified: true,
      },
      "qoder",
      "efficient",
    ),
    "quota_exhausted",
  );
});
