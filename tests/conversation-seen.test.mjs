import { test } from "node:test";
import assert from "node:assert/strict";
import { platformFixture } from "./fixtures/platform.mjs";

test("opening a conversation dismisses only its account badge, without inventing message receipts or consuming future messages", async (t) => {
  const f = await platformFixture(t);
  const invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
    .data.token;
  const reader = f.client();
  assert.equal(
    (
      await reader("/invites/redeem", "POST", {
        token: invite,
        name: "Badge reader",
        password: "fixture-only",
      })
    ).status,
    201,
  );
  const readerId = (await reader("/state")).data.me.id;
  const send = async (body) => {
    const response = await f.owner(
      "/channels/" + f.channel + "/messages",
      "POST",
      {
        body,
        mentions: [],
        attachments: [],
        requestId: crypto.randomUUID(),
      },
    );
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return response.data;
  };
  const first = await send("Long message\n".repeat(80)),
    last = await send("Latest message");
  const unread = async () =>
    (await reader("/state")).data.channels.find((c) => c.id === f.channel)
      .unread;
  assert.equal(await unread(), 2);
  const seen = await reader("/channels/" + f.channel + "/seen", "POST", {
    messageId: last.id,
    userId: f.user.id,
  });
  assert.equal(seen.status, 200);
  assert.equal(await unread(), 0);
  const receipts = (await reader("/channels/" + f.channel + "/messages")).data;
  assert.equal(
    receipts
      .find((m) => m.id === first.id)
      .reads.find((r) => r.memberId === readerId).readAt,
    null,
  );
  assert.equal(
    f.app.db
      .prepare("SELECT COUNT(*) n FROM conversation_seen WHERE user_id=?")
      .get(f.user.id).n,
    0,
  );
  await send("New after opening");
  assert.equal(await unread(), 1);
  await reader("/channels/" + f.channel + "/seen", "POST", {
    messageId: first.id,
  });
  assert.equal(await unread(), 1);
  assert.equal(
    (
      await reader("/channels/" + f.channel + "/seen", "POST", {
        messageId: "missing",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.client()("/channels/" + f.channel + "/seen", "POST", {
        messageId: last.id,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await reader("/channels/" + f.channel + "/read", "POST", {
        messageIds: [first.id],
      })
    ).status,
    200,
  );
  const actual = (
    await reader("/channels/" + f.channel + "/messages")
  ).data.find((m) => m.id === first.id);
  assert.ok(actual.reads.find((r) => r.memberId === readerId).readAt);
});

test("seen cursor requires channel membership and a message from that same channel", async (t) => {
  const f = await platformFixture(t);
  const second = (
    await f.owner("/channels", "POST", {
      name: "Second badge fixture",
      kind: "group",
      members: [],
    })
  ).data;
  const message = (
    await f.owner("/channels/" + second.id + "/messages", "POST", {
      body: "Other channel",
      mentions: [],
      attachments: [],
      requestId: crypto.randomUUID(),
    })
  ).data;
  assert.equal(
    (
      await f.owner("/channels/" + f.channel + "/seen", "POST", {
        messageId: message.id,
      })
    ).status,
    400,
  );
  const invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
    .data.token;
  const reader = f.client();
  await reader("/invites/redeem", "POST", {
    token: invite,
    name: "Scoped badge reader",
    password: "fixture-only",
  });
  assert.equal(
    (
      await reader("/channels/" + second.id + "/seen", "POST", {
        messageId: message.id,
      })
    ).status,
    404,
  );
});
