import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1sAAAAASUVORK5CYII=";
test("custom CLI agents, editable roles and human-agent direct messages are not limited to three software roles", async (t) => {
  const f = await platformFixture(t);
  const created = await f.owner("/agents", "POST", {
    name: "Growth helper",
    role: "Research and growth",
    provider: "custom",
    adapter: "acp",
    commandName: "example-cli",
  });
  assert.equal(created.status, 201);
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/members`, "POST", {
        add: [created.data.id],
        remove: [],
      })
    ).status,
    200,
  );
  const state = (await f.owner("/state")).data;
  assert.equal(
    state.members.find((m) => m.id === created.data.id).role,
    "Research and growth",
  );
  assert.equal(
    state.members.find((m) => m.id === "agent-antigravity").name,
    "Antigravity",
  );
  assert.equal(state.members.find((m) => m.id === "agent-codex").role, "");
  const direct = await f.owner("/channels", "POST", {
    name: "Growth discussion",
    kind: "direct",
    members: [created.data.id],
  });
  assert.equal(direct.status, 201);
  assert.equal(
    (
      await f.owner(`/channels/${direct.data.id}/role`, "POST", {
        agentId: created.data.id,
        role: "Researcher",
      })
    ).status,
    200,
  );
  assert.equal(
    (await f.owner("/state")).data.channels.find((c) => c.id === direct.data.id)
      .roles[created.data.id],
    "Researcher",
  );
  assert.equal(
    (
      await f.owner("/agents", "POST", {
        name: "Invalid command",
        role: "",
        adapter: "acp",
        commandName: "cmd.exe /c bad",
      })
    ).status,
    400,
  );
});
test("profile avatars use bounded image data, persist ownership and reject executable image formats", async (t) => {
  const f = await platformFixture(t);
  assert.equal(
    (
      await f.owner("/account/avatar", "PUT", {
        base64: Buffer.from("<svg><script>bad</script></svg>").toString(
          "base64",
        ),
      })
    ).status,
    400,
  );
  const uploaded = await f.owner("/account/avatar", "PUT", { base64: png });
  assert.equal(uploaded.status, 200);
  const state = (await f.owner("/state")).data;
  assert.equal(state.me.avatarUrl, uploaded.data.avatarUrl);
  assert.ok(
    f.app.db.prepare("SELECT bytes FROM avatar_images").get().bytes.length > 16,
  );
  assert.equal(
    (
      await f.owner("/account/profile", "PUT", {
        name: "New display name",
        language: "en",
        version: state.me.profileVersion,
      })
    ).status,
    200,
  );
  const next = (await f.owner("/state")).data;
  assert.equal(
    (
      await f.owner(
        "/account/profile",
        "PUT",
        {
          name: "Wrong session",
          language: "en",
          version: next.me.profileVersion,
        },
        undefined,
        { "X-TB-User": "another-account" },
      )
    ).status,
    403,
  );
  assert.equal(next.me.name, "New display name");
  assert.equal(next.me.language, "en");
  assert.equal(
    (
      await f.owner("/account/profile", "PUT", {
        name: "Stale",
        language: "zh-CN",
        version: 0,
      })
    ).status,
    409,
  );
});
test("clearing affects one viewer; hiding is recoverable; dissolution stops new public work", async (t) => {
  const f = await platformFixture(t);
  const posted = await f.owner(`/channels/${f.channel}/messages`, "POST", {
    body: "Keep history for other members",
    mentions: [],
    attachments: [],
    requestId: randomUUID(),
  });
  assert.equal(posted.status, 201);
  await f.owner(`/channels/${f.channel}/clear`, "POST", {});
  assert.deepEqual((await f.owner(`/channels/${f.channel}/messages`)).data, []);
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM messages").get().n, 1);
  await f.owner(`/channels/${f.channel}/hide`, "POST", {});
  assert.equal((await f.owner("/state")).data.channels.length, 0);
  await f.owner(`/channels/${f.channel}/restore`, "POST", {});
  const channel = (await f.owner("/state")).data.channels[0];
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/dissolve`, "POST", {
        confirm: "wrong",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/dissolve`, "POST", {
        confirm: channel.name,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/messages`, "POST", {
        body: "Must not send",
        mentions: [],
        attachments: [],
        requestId: randomUUID(),
      })
    ).status,
    409,
  );
});
test("dissolved projects still accept original runner stop receipts without reopening the group", async (t) => {
  const f = await platformFixture(t),
    device = await f.node();
  await f.task();
  const run = (await device.claim()).data.run;
  await device.event(run, "start");
  const channel = (await f.owner("/state")).data.channels[0];
  await f.owner(`/channels/${f.channel}/dissolve`, "POST", {
    confirm: channel.name,
  });
  assert.equal(
    (
      await device.event(run, "tools", {
        tool: "post_message",
        args: { body: "Denied" },
      })
    ).status,
    409,
  );
  const result = await device.event(run, "finish", {
    outcome: "stopped",
    stopVerified: true,
    summary: "Fixture stop confirmed",
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.state, "blocked");
  assert.equal((await device.claim()).data.run, null);
});
test("automatic client registration is owner scoped and does not grant runner authority", async (t) => {
  const f = await platformFixture(t),
    id = randomUUID();
  assert.equal(
    (
      await f.owner("/client-devices", "POST", {
        id,
        name: "Harmony client fixture",
        platform: "HarmonyOS",
        kind: "mobile",
      })
    ).status,
    200,
  );
  const deviceList = async () => (await f.owner("/client-devices", "GET")).data;
  const legacy = await deviceList();
  assert.equal(legacy[0].id, id);
  assert.equal(legacy[0].client_version, "");
  for (const clientVersion of ["0.21.8", "0.21.9", "not-a-version"]) {
    const updated = await f.owner("/client-devices", "POST", {
      id,
      name: "Harmony client fixture",
      platform: "HarmonyOS",
      kind: "mobile",
      clientVersion,
    });
    assert.equal(updated.status, 200);
    const rows = await deviceList();
    assert.equal(rows.length, 1);
    assert.equal(
      rows[0].client_version,
      clientVersion === "not-a-version" ? "" : clientVersion,
    );
  }
  assert.equal(f.app.db.prepare("SELECT COUNT(*) n FROM devices").get().n, 0);
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM execution_grants").get().n,
    0,
  );
});
test("server memories retain versions and tombstones, reject other accounts and stale writes", async (t) => {
  const f = await platformFixture(t),
    id = randomUUID();
  const memory = {
    id,
    title: "Fixture memory",
    content: "Preferred communication style",
    version: 0,
    deleted: false,
  };
  assert.equal((await f.owner("/memories", "PUT", memory)).data.version, 1);
  assert.equal(
    (
      await f.owner("/memories", "PUT", {
        ...memory,
        content: "Stale modification",
      })
    ).status,
    409,
  );
  const list = (await f.owner("/memories")).data;
  assert.equal(list.userId, f.user.id);
  assert.equal(list.items[0].content, memory.content);
  assert.equal(
    (
      await f.owner("/memories", "PUT", {
        ...memory,
        version: 1,
        deleted: true,
      })
    ).status,
    200,
  );
  assert.equal((await f.owner("/memories")).data.items[0].deleted, 1);
  assert.equal((await f.client()("/memories")).status, 401);
  const invitation = (
    await f.owner("/invites", "POST", { channels: [f.channel] })
  ).data;
  const other = f.client();
  assert.equal(
    (
      await other("/invites/redeem", "POST", {
        token: invitation.token,
        name: "Other memory fixture",
        password: "testpass1234",
      })
    ).status,
    201,
  );
  assert.equal((await other("/memories")).data.items.length, 0);
  assert.equal(
    (await other("/memories", "PUT", { ...memory, version: 2 })).status,
    403,
  );
});
test("automatic CLI icon refresh is deduplicated and cannot overwrite a user's chosen avatar", async (t) => {
  const f = await platformFixture(t),
    device = await f.node();
  const id = (
    await f.owner("/agents", "POST", {
      name: "Custom CLI",
      role: "",
      provider: "custom",
      adapter: "manual",
      commandName: "fixture-cli",
    })
  ).data.id;
  const body = {
    epoch: 1,
    agentId: id,
    icon: { base64: png, source: "local_manifest" },
  };
  assert.equal(
    (
      await device.call(
        "/runner/agent-icons",
        "POST",
        body,
        device.device.token,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await device.call(
        "/runner/agent-icons",
        "POST",
        body,
        device.device.token,
      )
    ).data.unchanged,
    true,
  );
  assert.equal(
    f.app.db.prepare("SELECT COUNT(*) n FROM avatar_images").get().n,
    1,
  );
  await f.owner(`/agents/${id}/avatar`, "PUT", { base64: png });
  assert.equal(
    (
      await device.call(
        "/runner/agent-icons",
        "POST",
        body,
        device.device.token,
      )
    ).data.retainedCustomAvatar,
    true,
  );
});
test("removing an active agent revokes tools while allowing its original runner to acknowledge stop", async (t) => {
  const f = await platformFixture(t),
    device = await f.node();
  await f.task();
  const run = (await device.claim()).data.run;
  await device.event(run, "start");
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/members`, "POST", {
        add: [],
        remove: ["agent-codex"],
      })
    ).status,
    200,
  );
  assert.equal(
    (await device.event(run, "tools", { tool: "read_messages", args: {} }))
      .status,
    403,
  );
  const stopped = await device.event(run, "finish", {
    outcome: "stopped",
    stopVerified: true,
    summary: "Fixture stopped",
  });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.data.state, "blocked");
  assert.equal(
    (
      await f.owner(`/channels/${f.channel}/members`, "POST", {
        add: [],
        remove: [f.user.id],
      })
    ).status,
    400,
  );
});
test("agents can read only project memories and publish source-backed memories visibly and idempotently", async (t) => {
  const f = await platformFixture(t),
    device = await f.node();
  const privateId = randomUUID(),
    sharedId = randomUUID();
  await f.owner("/memories", "PUT", {
    id: privateId,
    title: "Personal only",
    content: "Never expose this to project tools",
    version: 0,
    deleted: false,
  });
  await f.owner("/memories", "PUT", {
    id: sharedId,
    channelId: f.channel,
    title: "Public requirement",
    content: "Use inclusive language",
    version: 0,
    deleted: false,
  });
  await f.task();
  const run = (await device.claim()).data.run;
  await device.event(run, "start");
  const visible = await device.event(run, "tools", {
    tool: "read_memory",
    args: { userId: f.user.id, channelId: "forged" },
  });
  assert.deepEqual(
    visible.data.memories.map((m) => m.id),
    [sharedId],
  );
  assert.equal(
    (
      await device.event(run, "tools", {
        tool: "write_memory",
        args: {
          title: "No evidence",
          content: "Rejected",
          sourceSeqs: [9999999],
        },
      })
    ).status,
    400,
  );
  const seq = f.app.db
    .prepare("SELECT seq FROM messages WHERE channel_id=? LIMIT 1")
    .get(f.channel).seq;
  const request = {
    tool: "write_memory",
    args: {
      title: "Public working memory",
      content: "Confirmed shared context",
      sourceSeqs: [seq],
    },
    eventId: randomUUID(),
  };
  const first = await device.event(run, "tools", request),
    second = await device.event(run, "tools", request);
  assert.equal(first.status, 200);
  assert.equal(first.data.id, second.data.id);
  const posted = (await f.owner(`/channels/${f.channel}/messages`)).data.filter(
    (m) => m.id === first.data.messageId,
  );
  assert.equal(posted.length, 1);
  assert.equal(posted[0].sender_id, "agent-codex");
  assert.ok(posted[0].body.includes("Confirmed shared context"));
  const entry = (await f.owner("/memories")).data.items.find(
    (m) => m.id === first.data.id,
  );
  assert.equal(entry.source_actor, "agent-codex");
});

test("desktop metadata auto-sync is account scoped and never grants execution or accepts raw credentials", async (t) => {
  const f = await platformFixture(t),
    installation = randomUUID();
  const snapshot = {
    provider: "codex",
    status: "authenticated_subscription",
    plan: "fixture-plan",
    models: [{ id: "fixture-model", name: "Fixture" }],
    quota: [],
    capturedAt: new Date().toISOString(),
    allowExtraCost: false,
    password: "must-not-persist",
    executionAllowed: true,
    capabilities: { execution: "verified" },
  };
  assert.equal(
    (
      await f.owner("/agent-profiles/desktop-sync", "POST", {
        installationId: installation,
        snapshots: [snapshot],
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.owner("/client-devices", "POST", {
        id: installation,
        name: "Fixture PC",
        platform: "Windows fixture",
        kind: "desktop",
      })
    ).status,
    200,
  );
  const uploaded = await f.owner("/agent-profiles/desktop-sync", "POST", {
    installationId: installation,
    snapshots: [snapshot],
  });
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.data.executionAllowed, false);
  const profiles = (await f.owner("/agent-profiles")).data;
  const value = profiles.find((p) => p.provider === "codex").snapshots[0];
  assert.equal(value.plan, "fixture-plan");
  assert.equal(value.deviceName, "Fixture PC");
  assert.equal(value.password, undefined);
  assert.equal(value.capabilities.execution, "unverified");
  const device = (await f.owner("/devices")).data.find(
    (d) => d.id === uploaded.data.deviceId,
  );
  assert.equal(device.capabilities.executionAllowed, false);
  assert.equal(device.capabilities.discoveryOnly, true);
  const foreign = f.client();
  assert.equal((await foreign("/agent-profiles")).status, 401);
  const invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
    .data;
  assert.equal(
    (
      await foreign("/invites/redeem", "POST", {
        token: invite.token,
        name: "Other fixture account",
        password: "testpass1234",
      })
    ).status,
    201,
  );
  assert.equal(
    (await foreign("/agent-profiles")).data.find((p) => p.provider === "codex")
      .snapshots.length,
    0,
  );
  assert.equal(
    (
      await foreign("/agent-profiles/desktop-sync", "POST", {
        installationId: installation,
        snapshots: [snapshot],
      })
    ).status,
    403,
  );

  assert.equal(
    (
      await f.owner("/agent-profiles/desktop-sync", "POST", {
        installationId: installation,
        snapshots: [snapshot, snapshot],
      })
    ).status,
    400,
  );
  const catalog = (await f.owner("/provider-catalog")).data;
  for (const id of ["claude", "qwen", "kimi", "cursor", "deepseek"]) {
    const entry = catalog.find((p) => p.id === id);
    assert.ok(entry);
    const created = await f.owner("/agents", "POST", {
      name: entry.name,
      role: "",
      provider: entry.id,
      adapter: entry.adapter,
      commandName: entry.command,
    });
    assert.equal(created.status, 201);
    assert.equal(
      (await f.owner("/state")).data.members.find(
        (m) => m.id === created.data.id,
      ).provider,
      id,
    );
  }
});
