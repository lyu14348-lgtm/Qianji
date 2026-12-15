import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { handoffFixture } from "./fixtures/handoff.mjs";
import { createHandoff } from "../desktop/handoffs.mjs";

async function start(t, kind = "question", options = {}, extra = {}) {
  const h = await handoffFixture(t, { browser: true, ...options });
  const job = await h.issue("Perform the isolated task");
  const key = { installationId: h.installationId, leaseId: job.leaseId };
  const issue = (spec) =>
    h.call("/computer/runs/" + job.id + "/interactions", "POST", {
      ...key,
      prompt: "Fixture question",
      target: "https://localhost",
      ...spec,
    });
  const request = await issue({ kind, ...extra });
  const route = "/computer/interactions/" + request.id;
  return { ...h, job, key, issue, request, route };
}
test("a private question resumes the original execution, and only the bound desktop consumes its answer once", async (t) => {
  const h = await start(t);
  const pending = (await h.call("/state")).interactions;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].sourceMessageId, h.job.sourceMessageId);
  assert.equal(pending[0].channelId, h.channel);
  assert.equal(pending[0].requesterName, pending[0].ownerName);
  assert.equal(
    (await h.call(h.route + "/poll", "POST", h.key)).state,
    "pending",
  );
  assert.equal((await h.f.client()(h.route)).status, 401);
  const wrong = { ...h.key, leaseId: randomUUID() };
  assert.equal((await h.f.owner(h.route + "/poll", "POST", wrong)).status, 403);
  const r = { decision: "submit", value: "A custom fruit" };
  await h.call(h.route + "/answer", "POST", r);
  assert.equal((await h.f.owner(h.route + "/answer", "POST", r)).status, 409);
  assert.deepEqual((await h.call("/state")).interactions, []);
  assert.deepEqual(await h.call(h.route + "/poll", "POST", h.key), {
    state: "answered",
    ...r,
  });
  assert.equal((await h.f.owner(h.route + "/poll", "POST", h.key)).status, 404);
  assert.ok(!JSON.stringify(await h.call(h.messages)).includes(r.value));
});
test("a revoked workspace invalidates the open form before submission", async (t) => {
  const h = await start(t, "confirm");
  await h.call(
    "/computer/workspaces/" + h.workspace.id + "/revoke",
    "POST",
    {},
  );
  assert.equal(
    (await h.f.owner(h.route + "/answer", "POST", { decision: "submit" }))
      .status,
    409,
  );
  assert.deepEqual((await h.call("/state")).interactions, []);
});
test("phone and numeric codes are delivered privately and never become messages, status metadata or persistent results", async (t) => {
  const h = await start(t, "phone");
  for (const [kind, value] of [
    ["phone", "+12025550123"],
    ["code", "109732"],
  ]) {
    const id = kind === "phone" ? h.request.id : (await h.issue({ kind })).id;
    const path = "/computer/interactions/" + id;
    assert.equal(
      (
        await h.f.owner(path + "/answer", "POST", {
          decision: "submit",
          value: "not-a-number",
        })
      ).status,
      400,
    );
    await h.call(path + "/answer", "POST", { decision: "submit", value });
    assert.ok(!JSON.stringify(await h.call("/state")).includes(value));
    assert.equal((await h.call(path + "/poll", "POST", h.key)).value, value);
    assert.ok(!JSON.stringify(await h.call(h.messages)).includes(value));
    assert.ok(
      !JSON.stringify(
        h.f.app.db.prepare("SELECT * FROM computer_audit").all(),
      ).includes(value),
    );
  }
});
test("QR image is available only in private request detail and vanishes after confirmation", async (t) => {
  const image =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR5kAAAAASUVORK5CYII=";
  const h = await start(t, "qr", {}, { image });
  assert.equal((await h.call(h.route)).image, image);
  assert.ok(!JSON.stringify(await h.call("/state")).includes(image));
  await h.call(h.route + "/answer", "POST", { decision: "submit" });
  assert.equal((await h.f.owner(h.route)).status, 409);
  assert.deepEqual(await h.call(h.route + "/poll", "POST", h.key), {
    state: "answered",
    decision: "submit",
  });
});
test("an approved group result is bound to exact bytes, channel and sender, cannot be released twice", async (t) => {
  const bytes = Buffer.from([0, 1, 4, 0, 255]),
    hash = createHash("sha256").update(bytes).digest("hex");
  const h = await start(
    t,
    "file",
    { group: true },
    { file: { name: "result.bin", size: bytes.length, hash } },
  );
  assert.match((await h.call(h.route)).target, /群内所有成员/);
  const publish = (content) =>
    h.f.owner(h.route + "/deliver", "POST", {
      ...h.key,
      content: content.toString("base64"),
    });
  assert.equal((await publish(bytes)).status, 403);
  await h.call(h.route + "/answer", "POST", { decision: "submit" });
  await h.call(h.route + "/poll", "POST", h.key);
  assert.equal((await publish(Buffer.alloc(5))).status, 409);
  assert.equal((await publish(bytes)).status, 200);
  assert.equal((await publish(bytes)).status, 404);
  const last = (await h.call(h.messages)).at(-1);
  assert.equal(last.sender_id, h.agent);
  assert.equal(last.attachments[0].sha256, hash);
  assert.deepEqual(
    await readFile(join(h.f.dir, "files", last.attachments[0].id)),
    bytes,
  );
});
test("agent asks, resumes, writes then hands a verifiable file back into the same DM", async (t) => {
  let count = 0;
  const sequence = [
    { action: "ask_user", body: "Which season?", tool: "question" },
    { action: "write_file", content: "summer", path: "result.txt" },
    { action: "send_file", path: "result.txt" },
    { action: "reply", body: "Delivered" },
  ];
  const h = await handoffFixture(t, {
    respond: async ({ call, path, id, body }) => {
      if (path.endsWith("/interactions"))
        await call("/computer/interactions/" + id + "/answer", "POST", {
          decision: "submit",
          ...(body.kind === "question" ? { value: "summer" } : {}),
        });
    },
    transport: async ({ context }) => {
      if (count === 1)
        assert.equal(JSON.parse(context.at(-1).body).answer, "summer");
      return { ok: true, read: true, body: JSON.stringify(sequence[count++]) };
    },
  });
  const a = await h.run("Please prepare a season report");
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.body, "Delivered");
  assert.deepEqual(h.events, ["question", "write", "file"]);
  const sent = (await h.call(h.messages)).find((x) => x.attachments.length);
  assert.equal(sent.channel_id, h.channel);
  assert.equal(sent.sender_id, h.agent);
  assert.equal(
    await readFile(join(h.f.dir, "files", sent.attachments[0].id), "utf8"),
    "summer",
  );
});
test("sensitive reply goes only to the exact approved field and cannot be requested through a normal question", async () => {
  const fields = [],
    key = "483751",
    ref = { handle: "138", elementId: "1.3.5" };
  const handoff = createHandoff({
    job: { requesterId: "owner", id: "a" },
    access: { ownerId: "owner", rights: { mcp: true } },
    credentials: {},
    signal: new AbortController().signal,
    validate: async () => {},
    exclusive: (f) => f(),
    pollMs: 0,
    field: async (req) => {
      fields.push(req);
      return req.mode === "prepare"
        ? { stamp: "bound", target: "https://fixture.local" }
        : { filled: true };
    },
    request: async (path, _, body) => {
      if (path.endsWith("/interactions")) return { id: body.kind };
      return {
        state: "answered",
        decision: "submit",
        ...(path.includes("/code/") ? { value: key, remainingMs: 30000 } : {}),
      };
    },
  });
  await assert.rejects(
    handoff({ action: "ask_user", tool: "question", body: "请填写验证码" }),
    /SENSITIVE_INPUT_BLOCKED/,
  );
  const result = await handoff({
    action: "ask_user",
    tool: "code",
    body: "请完成验证",
    input: JSON.stringify(ref),
  });
  assert.equal(fields.length, 2);
  assert.ok(fields[1].deadline > Date.now());
  assert.deepEqual(fields[1], {
    deadline: fields[1].deadline,
    ...ref,
    kind: "code",
    mode: "fill",
    stamp: "bound",
    value: key,
  });
  assert.equal(result.filled, true);
  assert.ok(!JSON.stringify(result).includes(key));
});
test("cancel at the file approval stops the task, without publishing any attachment", async (t) => {
  let calls = 0;
  const h = await handoffFixture(t, {
    respond: async ({ call, id }) => {
      await call("/computer/interactions/" + id + "/answer", "POST", {
        decision: "cancel",
      });
    },
    transport: async () => {
      calls++;
      return {
        ok: true,
        read: true,
        body: JSON.stringify({ action: "send_file", path: "item.txt" }),
      };
    },
  });
  await writeFile(join(h.root, "item.txt"), "private");
  const result = await h.run("Send it");
  assert.equal(result.reason, "approval_denied");
  assert.equal(calls, 1);
  assert.ok(!(await h.call(h.messages)).some((m) => m.attachments.length));
});
test("another signed-in group member cannot read or answer the owner form", async (t) => {
  const h = await start(t, "confirm", { group: true });
  const peer = h.f.client();
  const invite = await h.call("/invites", "POST", { channels: [h.f.channel] });
  const accepted = await peer("/invites/redeem", "POST", {
    token: invite.token,
    name: "Peer",
    password: "fixture987",
  });
  assert.ok(accepted.status === 200 || accepted.status === 201);
  assert.deepEqual((await peer("/state")).data.interactions, []);
  assert.equal((await peer(h.route)).status, 404);
  assert.equal(
    (await peer(h.route + "/answer", "POST", { decision: "submit" })).status,
    404,
  );
  assert.equal(
    (await h.call(h.route + "/poll", "POST", h.key)).state,
    "pending",
  );
});
test("an expired numeric verification cannot be applied after queuing behind a desktop action", async () => {
  let fields = 0;
  const handoff = createHandoff({
    job: { requesterId: "owner", id: "a" },
    access: { ownerId: "owner", rights: { mcp: true } },
    credentials: {},
    signal: new AbortController().signal,
    validate: async () => {},
    exclusive: async (work) => {
      if (fields) await new Promise((done) => setTimeout(done, 15));
      return work();
    },
    pollMs: 0,
    field: async (req) => {
      fields++;
      return { stamp: "bound", target: "https://fixture.local" };
    },
    request: async (path, method, body) =>
      path.endsWith("/interactions")
        ? { id: body.kind }
        : {
            state: "answered",
            decision: "submit",
            remainingMs: 1,
            value: "342850",
          },
  });
  await assert.rejects(
    handoff({
      action: "ask_user",
      tool: "code",
      body: "请完成验证",
      input: JSON.stringify({ handle: "138", elementId: "1.3.5" }),
    }),
    /APPROVAL_EXPIRED/,
  );
  assert.equal(fields, 1);
});
