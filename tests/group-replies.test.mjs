import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
const payload = (body, mentions = []) => ({
  body,
  mentions,
  attachments: [],
  requestId: randomUUID(),
});
test("independent providers claim concurrently; one provider cannot overlap; agent follow-ups stay public and stop at one depth", async (t) => {
  const f = await platformFixture(t),
    installationId = await desktop(f);
  await f.owner(
    "/channels/" + f.channel + "/messages",
    "POST",
    payload("Discuss a design together."),
  );
  const jobs = [];
  for (let i = 0; i < 3; i++) {
    const r = await f.owner("/discussions/claim", "POST", { installationId });
    assert.ok(r.data.job);
    jobs.push(r.data.job);
  }
  assert.equal(new Set(jobs.map((j) => j.provider)).size, 3);
  assert.equal(
    (await f.owner("/discussions/claim", "POST", { installationId })).data.job,
    null,
  );
  const first = jobs[0],
    target = jobs[1];
  const done = async (job, replyToAgentId) =>
    f.owner("/discussions/" + job.id + "/complete", "POST", {
      installationId,
      leaseId: job.leaseId,
      ok: true,
      read: true,
      body: "Please review this design.",
      replyToAgentId,
    });
  await done(first, target.agentId);
  assert.equal(
    (await f.owner("/discussions/claim", "POST", { installationId })).data.job,
    null,
    "same provider still busy",
  );
  await done(target);
  await done(jobs[2]);
  const follow = (
    await f.owner("/discussions/claim", "POST", { installationId })
  ).data.job;
  assert.equal(follow.agentId, target.agentId);
  assert.equal(follow.discussionDepth, 1);
  await done(follow, first.agentId);
  assert.equal(
    (await f.owner("/discussions/claim", "POST", { installationId })).data.job,
    null,
    "no recursive agent loop",
  );
});
test("agent sends a real private message once into the inbox, not approval notifications; forged leases and recipients are rejected", async (t) => {
  const f = await platformFixture(t),
    installationId = await desktop(f);
  await f.owner(
    "/channels/" + f.channel + "/messages",
    "POST",
    payload("@Codex send me a private message", [
      { kind: "member", memberId: "agent-codex", start: 0, end: 6 },
    ]),
  );
  const job = (await f.owner("/discussions/claim", "POST", { installationId }))
    .data.job;
  const body = {
    installationId,
    leaseId: job.leaseId,
    recipientId: f.user.id,
    body: "PRIVATE_FIXTURE_OK",
  };
  assert.equal(
    (
      await f.owner("/discussions/" + job.id + "/private-message", "POST", {
        ...body,
        leaseId: "forged",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await f.owner("/discussions/" + job.id + "/private-message", "POST", {
        ...body,
        recipientId: "agent-qoder",
      })
    ).status,
    403,
  );
  const sent = await f.owner(
    "/discussions/" + job.id + "/private-message",
    "POST",
    body,
  );
  assert.equal(sent.status, 200);
  assert.equal(
    (await f.owner("/discussions/" + job.id + "/private-message", "POST", body))
      .status,
    200,
  );
  const dm = (await f.owner("/channels/" + sent.data.channelId + "/messages"))
    .data;
  assert.equal(dm.length, 1);
  assert.equal(dm[0].sender_id, "agent-codex");
  assert.equal(dm[0].body, "PRIVATE_FIXTURE_OK");
  assert.equal((await f.owner("/notification-history")).data.items.length, 0);
  let state = (await f.owner("/state")).data;
  assert.equal(
    state.channels.find((c) => c.id === sent.data.channelId).unread,
    1,
  );
  assert.equal(state.me.activityUnread, 0);
  assert.equal(
    (
      await f.owner("/channels/" + sent.data.channelId + "/read", "POST", {
        messageIds: [dm[0].id],
      })
    ).status,
    200,
  );
  state = (await f.owner("/state")).data;
  assert.equal(
    state.channels.find((c) => c.id === sent.data.channelId).unread,
    0,
  );
  assert.equal(
    (await f.owner("/channels/" + sent.data.channelId + "/messages")).data
      .length,
    1,
  );
});
async function desktop(f) {
  const installationId = randomUUID();
  await f.owner("/client-devices", "POST", {
    id: installationId,
    name: "Group discussion fixture",
    kind: "desktop",
    platform: "Windows",
  });
  await f.owner("/agent-profiles/desktop-sync", "POST", {
    installationId,
    chatProtocol: 1,
    computerProtocol: 1,
    chatProviders: ["codex", "antigravity", "qoder"],
    snapshots: ["codex", "antigravity", "qoder"].map((provider) => ({
      provider,
      status: provider === "codex" ? "authenticated_subscription" : "connected",
      models: [{ id: "fixture-mini", name: "Fixture", isDefault: true }],
      quota: [],
      capturedAt: new Date().toISOString(),
      allowExtraCost: false,
    })),
  });
  return installationId;
}
test("plain group conversation queues every current agent without creating mentions, notifications or false read receipts", async (t) => {
  const f = await platformFixture(t),
    installationId = await desktop(f);
  const sent = await f.owner(
    "/channels/" + f.channel + "/messages",
    "POST",
    payload("Please each introduce yourself in 30 words."),
  );
  assert.equal(sent.status, 201);
  assert.deepEqual(sent.data.mentions, []);
  assert.equal(sent.data.deliveries.length, 3);
  assert.ok(sent.data.reads.every((r) => r.readAt === null));
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM notifications").get().n,
    0,
  );
  const replied = [];
  for (let i = 0; i < 3; i++) {
    const job = (
      await f.owner("/discussions/claim", "POST", { installationId })
    ).data.job;
    assert.ok(job);
    assert.equal(job.sourceMessageId, sent.data.id);
    replied.push(job.agentId);
    const answer = await f.owner(
      "/discussions/" + job.id + "/complete",
      "POST",
      {
        installationId,
        leaseId: job.leaseId,
        ok: true,
        read: true,
        body: "Fixture introduction " + job.name,
      },
    );
    assert.equal(answer.status, 200);
  }
  assert.equal(new Set(replied).size, 3);
  assert.equal(
    (await f.owner("/discussions/claim", "POST", { installationId })).data.job,
    null,
    "agent replies must not start an automatic response loop",
  );
  const messages = (await f.owner("/channels/" + f.channel + "/messages")).data;
  assert.equal(messages.length, 4);
  assert.ok(
    messages
      .find((m) => m.id === sent.data.id)
      .reads.every((r) => r.readAt > 0),
  );
});
test("specific mentions are exclusive, including when the target is a human", async (t) => {
  const f = await platformFixture(t);
  const sent = (
    await f.owner(
      "/channels/" + f.channel + "/messages",
      "POST",
      payload("@Codex hello", [
        { kind: "member", memberId: "agent-codex", start: 0, end: 6 },
      ]),
    )
  ).data;
  assert.deepEqual(
    sent.deliveries.map((d) => d.memberId),
    ["agent-codex"],
  );
  const invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
      .data,
    peer = f.client();
  await peer("/invites/redeem", "POST", {
    token: invite.token,
    name: "Human peer",
    password: "fixture123",
  });
  const person = (await peer("/state")).data.me;
  const body = "@Human peer please confirm";
  const human = (
    await f.owner(
      "/channels/" + f.channel + "/messages",
      "POST",
      payload(body, [
        { kind: "member", memberId: person.id, start: 0, end: 11 },
      ]),
    )
  ).data;
  assert.deepEqual(
    human.deliveries.map((d) => d.memberId),
    [person.id],
  );
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM discussion_jobs WHERE message_id=?")
      .get(human.id).n,
    0,
  );
});
test("legacy unqueued messages can request replies once; another person cannot replay them or duplicate an existing execution", async (t) => {
  const f = await platformFixture(t);
  const sent = (
    await f.owner(
      "/channels/" + f.channel + "/messages",
      "POST",
      payload("Legacy introduction request"),
    )
  ).data;
  // Reproduce the old release: plain messages had no jobs or agent deliveries.
  f.app.db
    .prepare("DELETE FROM discussion_jobs WHERE message_id=?")
    .run(sent.id);
  f.app.db.prepare("DELETE FROM deliveries WHERE message_id=?").run(sent.id);
  const first = await f.owner("/discussions/request-replies", "POST", {
    messageId: sent.id,
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.requested, true);
  assert.equal(
    (
      await f.owner("/discussions/request-replies", "POST", {
        messageId: sent.id,
      })
    ).data.requested,
    false,
  );
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM discussion_jobs WHERE message_id=?")
      .get(sent.id).n,
    3,
  );
  const invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
      .data,
    peer = f.client();
  await peer("/invites/redeem", "POST", {
    token: invite.token,
    name: "Other member",
    password: "fixture123",
  });
  assert.equal(
    (await peer("/discussions/request-replies", "POST", { messageId: sent.id }))
      .status,
    404,
  );
  f.app.db
    .prepare("UPDATE channel_settings SET dissolved=1 WHERE channel_id=?")
    .run(f.channel);
  assert.equal(
    (
      await f.owner("/discussions/request-replies", "POST", {
        messageId: sent.id,
      })
    ).status,
    409,
  );
});

test("human can start and continue a direct conversation with every built-in agent without mentions; failure sends one real private status", async (t) => {
  const f = await platformFixture(t),
    installationId = await desktop(f);
  for (const agentId of ["agent-codex", "agent-antigravity", "agent-qoder"]) {
    const name = (await f.owner("/state")).data.members.find(
      (m) => m.id === agentId,
    ).name;
    const created = await f.owner("/channels", "POST", {
      name,
      kind: "direct",
      members: [agentId],
    });
    assert.ok([200, 201].includes(created.status));
    const id = created.data.id;
    const repeated = await f.owner("/channels", "POST", {
      name,
      kind: "direct",
      members: [agentId],
    });
    assert.equal(repeated.data.id, id);
    await f.owner(
      "/channels/" + id + "/messages",
      "POST",
      payload("Hello in private"),
    );
    const job = (
      await f.owner("/discussions/claim", "POST", { installationId })
    ).data.job;
    assert.equal(job.agentId, agentId);
    assert.equal(job.channelId, id);
    const completion = {
      installationId,
      leaseId: job.leaseId,
      ok: false,
      read: true,
      body: "",
      reason: "region_unavailable",
    };
    assert.equal(
      (
        await f.owner(
          "/discussions/" + job.id + "/complete",
          "POST",
          completion,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await f.owner(
          "/discussions/" + job.id + "/complete",
          "POST",
          completion,
        )
      ).status,
      409,
    );
    const messages = (await f.owner("/channels/" + id + "/messages")).data;
    assert.equal(messages.length, 2);
    assert.equal(messages[1].sender_id, agentId);
    assert.match(messages[1].body, /^\[任务状态\] .*当前网络地区/);
    assert.doesNotMatch(messages[1].body, /region_unavailable/);
    assert.equal((await f.owner("/notification-history")).data.items.length, 0);
  }
});

test("computer failure codes stay machine-readable on deliveries but private advice is localized and omits raw details", async (t) => {
  const f = await platformFixture(t);
  const installationId = await desktop(f);
  const cases = [
    ["workspace_unavailable", /项目文件夹/, /project folder/i],
    ["access_check_failed", /无法核实权限/, /access could not be verified/i],
    ["program_unavailable", /所需程序/, /required program/i],
    ["file_unavailable", /所选文件/, /the file/i],
    ["software_failed", /软件操作/, /app action/i],
    ["approval_expired", /审批已过期/, /approval request expired/i],
    ["operation_uncertain", /避免重复操作/, /before repeating/i],
    ["execution_failed", /查看最近的操作/, /recent activity/i],
    ["workspace_boundary", /受保护的路径/, /protected path/i],
    ["service_rejected", /服务端拒绝/, /server rejected/i],
    ["sensitive_input_blocked", /专用验证表单/, /secure form/i],
    ["software_not_requested", /没有发起打开请求/, /did not request a launch/i],
    ["software_access_missing", /浏览器与软件/, /browser and app access/i],
    ["tool_not_granted", /该工具未执行/, /tool was not run/i],
    ["launch_unverified", /尚未确认窗口/, /window was not verified/i],
    ["permission_denied", /核对授权范围/, /allowed scope/i],
    ["quota_exhausted", /使用上限/, /subscription limit/i],
    ["untrusted_server_text", /有效回复/, /valid reply/i],
  ];
  const direct = (
    await f.owner("/channels", "POST", {
      name: "Codex",
      kind: "direct",
      members: ["agent-codex"],
    })
  ).data;
  for (const en of [false, true]) {
    if (en) {
      const me = (await f.owner("/state")).data.me;
      assert.equal(
        (
          await f.owner("/account/profile", "PUT", {
            name: me.name,
            version: me.profileVersion,
            language: "en",
          })
        ).status,
        200,
      );
    }
    for (const [reason, zhText, enText] of cases) {
      const sent = await f.owner(
        "/channels/" + f.channel + "/messages",
        "POST",
        payload("@Codex fixture", [
          { kind: "member", memberId: "agent-codex", start: 0, end: 6 },
        ]),
      );
      assert.equal(sent.status, 201);
      const job = (
        await f.owner("/discussions/claim", "POST", { installationId })
      ).data.job;
      assert.equal(job.sourceMessageId, sent.data.id);
      const response = await f.owner(
        "/discussions/" + job.id + "/complete",
        "POST",
        {
          installationId,
          leaseId: job.leaseId,
          ok: false,
          read: true,
          reason,
          body: "DO_NOT_ECHO_RESPONSE",
          code: "DO_NOT_ECHO_CODE",
          diagnostics: {
            command: "DO_NOT_ECHO_COMMAND",
            quota: 92741,
            hostname: "DO_NOT_ECHO_HOST",
            path: "D:\\DO_NOT_ECHO_FOLDER",
          },
        },
      );
      assert.equal(response.status, 200);
      const delivery = (
        await f.owner("/channels/" + f.channel + "/messages")
      ).data.at(-1);
      assert.equal(delivery.id, sent.data.id);
      assert.equal(
        delivery.deliveries[0].status,
        reason === "untrusted_server_text" ? "reply_failed" : reason,
      );
      const privateStatus = (
        await f.owner("/channels/" + direct.id + "/messages")
      ).data.at(-1);
      assert.equal(privateStatus.request_id, "failure-" + job.id);
      assert.match(
        privateStatus.body,
        en ? /^\[Task status\] / : /^\[任务状态\] /,
      );
      assert.match(privateStatus.body, en ? enText : zhText);
      assert.doesNotMatch(
        privateStatus.body,
        /DO_NOT_ECHO|92741|[a-z]+_[a-z]+/,
      );
    }
  }
  assert.equal((await f.owner("/notification-history")).data.items.length, 0);
});
