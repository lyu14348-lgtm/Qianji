import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
async function person(f, name = "Guest fixture", detached = false) {
  const invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
      .data.token,
    client = f.client();
  assert.equal(
    (
      await client("/invites/redeem", "POST", {
        token: invite,
        name,
        password: "test-only-12",
      })
    ).status,
    201,
  );
  const state = (await client("/state")).data;
  if (detached)
    f.app.db
      .prepare("DELETE FROM channel_members WHERE channel_id=? AND member_id=?")
      .run(f.channel, state.me.id);
  return { client, id: state.me.id, name };
}
test("account and QR lookup require an accepted request before friendship; both sides synchronize without device authority", async (t) => {
  const f = await platformFixture(t),
    b = await person(f, "Detached friend", true);
  const social = (await b.client("/social")).data;
  assert.match(social.account, /^tb_[a-f0-9]{12}$/);
  assert.equal(
    (
      await f.owner("/channels", "POST", {
        name: "Not a friend yet",
        kind: "direct",
        members: [b.id],
      })
    ).status,
    403,
  );
  const code = (await b.client("/friends/code", "POST", {})).data;
  assert.match(code.content, /^tb-friend:v1:[A-Za-z0-9_-]{32}$/);
  assert.equal(
    (await f.owner("/friends/lookup", "POST", { query: code.content })).data
      .person.id,
    b.id,
  );
  assert.equal(
    (await f.owner("/friends/lookup", "POST", { query: social.account })).data
      .person.id,
    b.id,
  );
  const requested = await f.owner("/friends/requests", "POST", {
    userId: b.id,
  });
  assert.equal(requested.status, 200);
  const repeated = await f.owner("/friends/requests", "POST", { userId: b.id });
  assert.equal(repeated.data.id, requested.data.id);
  assert.equal(
    (
      await f.owner(`/friends/requests/${requested.data.id}`, "PATCH", {
        action: "accept",
      })
    ).status,
    404,
  );
  assert.equal((await b.client("/social")).data.incoming.length, 1);
  assert.equal(
    (
      await b.client(`/friends/requests/${requested.data.id}`, "PATCH", {
        action: "accept",
      })
    ).status,
    200,
  );
  assert.equal((await f.owner("/social")).data.friends[0].id, b.id);
  assert.equal((await b.client("/social")).data.friends[0].id, f.user.id);
  const direct = await f.owner("/channels", "POST", {
    name: "Friend DM",
    kind: "direct",
    members: [b.id],
  });
  assert.equal(direct.status, 201);
  const group = await f.owner("/channels", "POST", {
    name: "Friend project",
    kind: "group",
    members: [b.id, "agent-codex"],
  });
  assert.equal(group.status, 201);
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM command_grants").get().n,
    0,
  );
  const replacement = (await b.client("/friends/code", "POST", {})).data;
  assert.notEqual(replacement.content, code.content);
  assert.equal(
    (await f.owner("/friends/lookup", "POST", { query: code.content })).status,
    404,
  );
  await f.owner("/friends/" + b.id, "DELETE");
  assert.equal((await b.client("/social")).data.friends.length, 0);
  assert.equal(
    (await b.client(`/channels/${group.data.id}/messages`)).status,
    200,
  );
});

const direct = (client, peer) =>
  client("/channels", "POST", {
    name: "Initial chat name",
    kind: "direct",
    members: [peer],
  });
const send = (client, id, body, requestId = randomUUID()) =>
  client(`/channels/${id}/messages`, "POST", { body, requestId });
async function acceptedDm(t) {
  const f = await platformFixture(t);
  const b = await person(f, "Private recipient", true);
  const request = await f.owner("/friends/requests", "POST", { userId: b.id });
  assert.equal(request.status, 200);
  const before = (await b.client("/state")).data;
  assert.equal(before.me.activityUnread, 1);
  assert.equal(before.social.incoming[0].id, request.data.id);
  assert.equal(before.me.messageUnread, 0);
  assert.equal((await direct(f.owner, b.id)).status, 403);
  assert.equal(
    (
      await b.client("/friends/requests/" + request.data.id, "PATCH", {
        action: "accept",
      })
    ).status,
    200,
  );
  const result = await direct(f.owner, b.id);
  assert.equal(result.status, 201);
  return { f, b, id: result.data.id };
}

test("each direct chat shows the peer's current name on both sides, including a reused chat", async (t) => {
  const { f, b, id } = await acceptedDm(t);
  const title = async (client) =>
    (await client("/state")).data.channels.find((c) => c.id === id).name;
  assert.equal(await title(f.owner), b.name);
  assert.equal(await title(b.client), f.user.name);
  const renamed = await b.client("/account/profile", "PUT", {
    name: "Updated recipient",
    language: "en",
    version: (await b.client("/state")).data.me.profileVersion,
  });
  assert.equal(renamed.status, 200);
  assert.equal(await title(f.owner), "Updated recipient");
  const reused = await direct(b.client, f.user.id);
  assert.equal(reused.status, 200);
  assert.equal(reused.data.id, id);
  assert.equal(reused.data.name, f.user.name);
});

test("a second session receives refresh events for a restored chat and a new private message", async (t) => {
  const { f, b, id } = await acceptedDm(t);
  await b.client(`/channels/${id}/hide`, "POST", {});
  const url = "http://127.0.0.1:" + f.app.server.address().port + "/api";
  const login = await fetch(url + "/login", {
    method: "POST",
    headers: {
      Origin: "http://127.0.0.1:4173",
      "Content-Type": "application/json",
      "X-TB-Request": "1",
    },
    body: JSON.stringify({ name: b.name, password: "test-only-12" }),
  });
  assert.equal(login.status, 200);
  await login.json();
  const headers = { Cookie: login.headers.get("set-cookie").split(";")[0] };
  const state = async () => (await fetch(url + "/state", { headers })).json();
  assert.ok(!(await state()).channels.some((c) => c.id === id));
  const events = await fetch(url + "/events", {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(events.status, 200);
  const reader = events.body.getReader();
  const nextEvent = async () => {
    let text = "";
    while (!text.includes("\n\n")) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      text += Buffer.from(value).toString();
    }
    return text;
  };
  try {
    assert.match(await nextEvent(), /event: ready/);
    assert.equal((await direct(b.client, f.user.id)).data.id, id);
    assert.match(await nextEvent(), /event: changed/);
    assert.equal((await state()).channels.find((c) => c.id === id).unread, 0);
    const sent = await send(f.owner, id, "Private content");
    assert.equal(await nextEvent(), "event: changed\ndata: {}\n\n");
    const chat = (await state()).channels.find((c) => c.id === id);
    assert.equal(chat.unread, 1);
    assert.equal(chat.last.id, sent.data.id);
  } finally {
    await reader.cancel();
  }
});

test("friend messages wake the recipient once and opening a chat clears only delivered alerts without fabricating reads", async (t) => {
  const { f, b, id } = await acceptedDm(t);
  const requestId = randomUUID();
  const first = await send(f.owner, id, "Private hello", requestId);
  assert.equal(first.status, 201);
  const retry = await send(f.owner, id, "Private hello", requestId);
  assert.equal(retry.status, 200);
  assert.equal(retry.data.id, first.data.id);
  const state = async () => (await b.client("/state")).data;
  const chat = (s) => s.channels.find((c) => c.id === id);
  const start = await state();
  assert.equal(chat(start).canMessage, true);
  assert.equal(start.me.activityUnread, 0);
  assert.equal(start.me.messageUnread, 1);
  assert.equal(chat(start).unread, 1);
  assert.equal(start.notifications.length, 1);
  assert.equal(start.notifications[0].is_read, 0);
  assert.equal((await f.owner("/state")).data.me.messageUnread, 0);
  const second = await send(f.owner, id, "Follow-up");
  assert.equal(
    (
      await b.client(`/channels/${id}/seen`, "POST", {
        messageId: first.data.id,
      })
    ).status,
    200,
  );
  const seen = await state();
  const alert = (s, message) =>
    s.notifications.find((n) => n.message_id === message.data.id);
  assert.equal(seen.me.messageUnread, 1);
  assert.equal(alert(seen, first).is_read, 1);
  assert.equal(alert(seen, second).is_read, 0);
  assert.equal(chat(seen).last.id, second.data.id);
  assert.equal(chat(seen).last.seq, second.data.seq);
  assert.equal(
    (
      await b.client(`/channels/${id}/read`, "POST", {
        messageIds: [second.data.id],
      })
    ).data.updated,
    1,
  );
  const read = await state();
  assert.equal(read.me.messageUnread, 0);
  assert.equal(alert(read, second).is_read, 1);
  const messages = (await f.owner(`/channels/${id}/messages`)).data;
  assert.equal(messages.length, 2);
  assert.equal(messages[0].reads[0].readAt, null);
  assert.ok(messages[1].reads[0].readAt);
  assert.equal((await send(b.client, id, "Reply")).status, 201);
  assert.equal((await f.owner("/state")).data.me.messageUnread, 1);
  assert.equal((await state()).me.messageUnread, 0);
});

test("a former friend's direct history does not authorize new messages or invitations without an active shared project", async (t) => {
  const { f, b, id } = await acceptedDm(t);
  assert.equal((await send(f.owner, id, "History")).status, 201);
  assert.equal((await f.owner("/friends/" + b.id, "DELETE")).status, 200);
  const messages = await b.client(`/channels/${id}/messages`);
  assert.equal(messages.data[0].body, "History");
  assert.equal(
    (await b.client("/state")).data.channels.find((c) => c.id === id)
      .canMessage,
    false,
  );
  assert.equal((await send(f.owner, id, "Blocked")).status, 403);
  assert.equal((await send(b.client, id, "Blocked")).status, 403);
  assert.equal((await direct(b.client, f.user.id)).status, 403);
  assert.equal(
    (
      await b.client(`/channels/${id}/files`, "POST", "fixture", undefined, {
        "X-File-Name": "fixture.txt",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/members`, "POST", {
        add: [b.id],
        remove: [],
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.owner("/channels", "POST", {
        kind: "group",
        name: "Blocked",
        members: [b.id],
      })
    ).status,
    403,
  );
  assert.equal((await b.client(`/channels/${id}/messages`)).data.length, 1);
  const again = await b.client("/friends/requests", "POST", {
    userId: f.user.id,
  });
  assert.equal(
    (
      await f.owner("/friends/requests/" + again.data.id, "PATCH", {
        action: "accept",
      })
    ).status,
    200,
  );
  assert.equal((await direct(f.owner, b.id)).data.id, id);
  assert.equal((await send(b.client, id, "Reconnected")).status, 201);
});

test("current project peers and owned agents can message, while a dissolved project grants no contact", async (t) => {
  const f = await platformFixture(t);
  const b = await person(f);
  const chat = await direct(f.owner, b.id);
  assert.equal(chat.status, 201);
  assert.equal(
    (await send(b.client, chat.data.id, "Project discussion")).status,
    201,
  );
  const project = (await f.owner("/state")).data.channels.find(
    (c) => c.id === f.channel,
  );
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/dissolve`, "POST", {
        confirm: project.name,
      })
    ).status,
    200,
  );
  assert.equal(
    (await send(f.owner, chat.data.id, "Expired contact")).status,
    403,
  );
  const agent = await direct(f.owner, "agent-codex");
  assert.equal(agent.status, 201);
  assert.equal(
    (await send(f.owner, agent.data.id, "Fixture only")).status,
    201,
  );
  const own = await f.owner("/agents", "POST", {
    name: "Private helper",
    role: "Fixture",
    provider: "custom",
    adapter: "acp",
    commandName: "fixture-cli",
  });
  assert.equal(own.status, 201);
  const owned = await direct(f.owner, own.data.id);
  assert.equal(owned.status, 201);
  assert.equal(
    (await send(f.owner, owned.data.id, "Fixture only")).status,
    201,
  );
  assert.equal((await direct(b.client, own.data.id)).status, 403);
});

test("group guests can exchange agent messages, but their proposed work needs an authorized human to adopt it", async (t) => {
  const f = await platformFixture(t),
    b = await person(f),
    n = await f.node();
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/automation`, "PUT", {
        version: 0,
        enabled: true,
        value: {
          goal: "Discuss ideas with invited members",
          coordinatorId: "agent-codex",
          allowedAgents: ["agent-codex"],
          autoApplyPlans: true,
          reactive: true,
        },
      })
    ).status,
    200,
  );
  const message = (
    await b.client(`/channels/${f.channel}/messages`, "POST", {
      body: "Please propose changes",
      mentions: [],
      attachments: [],
      requestId: randomUUID(),
    })
  ).data;
  const r = (await n.claim()).data.run;
  assert.equal(r.accessMode, "discussion");
  assert.equal(r.initiatorId, b.id);
  assert.equal((await n.event(r, "start")).status, 200);
  assert.equal(
    (
      await b.client("/tasks", "POST", {
        channelId: f.channel,
        title: "Run commands",
        goal: "Do it",
        agentId: "agent-codex",
        dependencies: [],
        requestId: randomUUID(),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await n.event(r, "tools", {
        tool: "write_memory",
        args: {
          title: "Unauthorized memory",
          content: "Do work",
          sourceSeqs: [message.seq],
        },
      })
    ).status,
    403,
  );
  const proposed = await n.event(r, "tools", {
    tool: "propose_plan",
    args: {
      policyVersion: 1,
      summary: "A guest suggestion",
      sourceSeqs: [message.seq],
      nodes: [
        {
          key: "work",
          title: "Change artifact",
          goal: "Modify artifact",
          acceptance: "Evidence exists",
          agentId: "agent-codex",
          dependsOn: [],
        },
      ],
    },
  });
  assert.equal(proposed.status, 200);
  assert.equal(proposed.data.state, "proposed");
  assert.equal(proposed.data.tasks.length, 0);
  assert.equal(
    (
      await n.event(r, "tools", {
        tool: "post_message",
        args: { body: "What do you think?", mentions: [b.id] },
      })
    ).status,
    200,
  );
  assert.ok(
    (await b.client("/state")).data.notifications.some((item) =>
      item.body.includes("What do you think?"),
    ),
  );
  assert.equal(
    (
      await f.owner(`/plans/${proposed.data.id}`, "PATCH", {
        version: 1,
        action: "apply",
      })
    ).status,
    200,
  );
  const work = f.app.db
    .prepare(
      "SELECT a.* FROM task_authorities a JOIN collaboration_jobs j ON j.task_id=a.task_id WHERE j.purpose='work'",
    )
    .get();
  assert.equal(work.human_id, f.user.id);
  assert.equal(work.access_mode, "execution");
});

test("only the actual computer owner can grant execution, and revocation invalidates active run authority", async (t) => {
  const f = await platformFixture(t),
    b = await person(f);
  const pairing = (await b.client("/devices/pairing", "POST", {})).data.code;
  const node = f.client(),
    device = (
      await node("/runner/pair", "POST", {
        code: pairing,
        name: "Guest owned computer",
        platform: "win32",
        release: "fixture",
      })
    ).data;
  const workspace = (
    await node(
      "/runner/workspaces",
      "POST",
      {
        epoch: 1,
        channelId: f.channel,
        path: "D:\\fixture\\" + randomUUID(),
        name: "Guest workspace",
      },
      device.token,
    )
  ).data;
  const report = {
    deviceId: device.deviceId,
    workspaceId: workspace.id,
    fixtureOnly: true,
    verified: true,
  };
  await node(
    "/runner/workspaces/" + workspace.id + "/isolation",
    "POST",
    { epoch: 1, report },
    device.token,
  );
  const snapshot = {
    provider: "codex",
    status: "authenticated_subscription",
    accountRef:
      "acct_" + createHash("sha256").update(randomUUID()).digest("hex"),
    plan: "fixture",
    models: [{ id: "balanced-fixture", isDefault: true }],
    quota: [{ id: "shared", primary: { remainingPercent: 80 } }],
    capturedAt: new Date().toISOString(),
    allowExtraCost: false,
    noExtraCostVerified: true,
    billingControl: { source: "official_cli", disabled: true },
  };
  await node("/runner/snapshots", "POST", { epoch: 1, snapshot }, device.token);
  await b.client(`/workspaces/${workspace.id}/grant`, "PUT", {
    enabled: true,
    allowedAgents: ["agent-codex"],
    preferredModels: [],
    allowExtraCost: false,
    version: 0,
  });
  const grant = { memberId: f.user.id, allowed: true, version: 0 };
  assert.equal(
    (await f.owner(`/workspaces/${workspace.id}/commanders`, "PUT", grant))
      .status,
    403,
  );
  assert.equal((await f.task()).status, 403);
  assert.equal(
    (await b.client(`/workspaces/${workspace.id}/commanders`, "PUT", grant))
      .status,
    200,
  );
  assert.equal((await f.task()).status, 201);
  const claimId = randomUUID(),
    r = (
      await node("/runner/claim", "POST", { epoch: 1, claimId }, device.token)
    ).data.run;
  assert.equal(r.accessMode, "execution");
  assert.equal(r.initiatorId, f.user.id);
  const event = { epoch: 1, claimId, fence: r.fence, eventId: randomUUID() };
  assert.equal(
    (await node(`/runner/runs/${r.id}/start`, "POST", event, device.token))
      .status,
    200,
  );
  assert.equal(
    (
      await b.client(`/workspaces/${workspace.id}/commanders`, "PUT", {
        ...grant,
        allowed: false,
        version: 1,
      })
    ).status,
    200,
  );
  assert.equal(
    (await node(`/runner/runs/${r.id}/progress`, "POST", event, device.token))
      .status,
    409,
  );
  assert.equal(
    f.app.db.prepare("SELECT state FROM task_runs WHERE id=?").get(r.id).state,
    "cancel_requested",
  );
});
