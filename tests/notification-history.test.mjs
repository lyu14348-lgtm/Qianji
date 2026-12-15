import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";

test("mark all read covers older pages, is account scoped, preserves pending decisions and does not read future requests", async (t) => {
  const f = await platformFixture(t);
  const invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
    .data.token;
  const other = f.client();
  assert.equal(
    (
      await other("/invites/redeem", "POST", {
        token: invite,
        name: "Notice recipient fixture",
        password: "test-only-12",
      })
    ).status,
    201,
  );
  const otherId = (await other("/state")).data.me.id;
  const db = f.app.db,
    senders = [];
  for (let i = 0; i < 37; i++) {
    const id = randomUUID();
    senders.push(id);
    db.prepare("INSERT INTO users VALUES(?,?,?,?,?)").run(
      id,
      "Notice fixture " + id,
      "not-used-fixture-password",
      "member",
      new Date().toISOString(),
    );
    if (i < 36)
      db.prepare("INSERT INTO friend_requests VALUES(?,?,?,'pending',?,?)").run(
        randomUUID(),
        id,
        f.user.id,
        Date.now() + i,
        Date.now() + i,
      );
  }
  db.prepare("INSERT INTO friend_requests VALUES(?,?,?,'pending',?,?)").run(
    randomUUID(),
    senders[0],
    otherId,
    Date.now(),
    Date.now(),
  );
  const before = (await f.owner("/notification-history")).data;
  assert.equal(before.items.length, 30);
  assert.ok(before.next);
  assert.equal(before.unread, 36);
  assert.equal(
    (await f.owner("/notification-history?filter=read")).data.items.length,
    0,
  );
  await f.owner("/notification-history/read", "POST", { keys: [before.next] });
  const rest = (
    await f.owner(
      "/notification-history?filter=unread&before=" +
        encodeURIComponent(before.next),
    )
  ).data;
  assert.equal(rest.items.length, 6);
  const opened = (await f.owner("/notification-history?filter=read")).data;
  assert.equal(opened.items.length, 1);
  assert.equal(opened.items[0].key, before.next);
  assert.equal(opened.items[0].status, "pending");
  assert.equal(opened.unread, 35);
  assert.equal(
    (await f.client()("/notification-history/read-all", "POST", {})).status,
    401,
  );
  const result = await f.owner("/notification-history/read-all", "POST", {
    userId: otherId,
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.marked, 35);
  assert.equal(result.data.unread, 0);
  assert.equal(
    (await f.owner("/notification-history?filter=unread")).data.items.length,
    0,
  );
  assert.equal((await f.owner("/state")).data.me.activityUnread, 0);
  const history = (await f.owner("/notification-history")).data;
  assert.equal(history.items.length, 30);
  assert.ok(history.items.every((n) => n.is_read));
  assert.equal((await other("/notification-history")).data.unread, 1);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) n FROM friend_requests WHERE state='pending'")
      .get().n,
    37,
  );
  assert.equal(
    (await f.owner("/notification-history/read-all", "POST", {})).data.marked,
    0,
  );
  db.prepare("INSERT INTO friend_requests VALUES(?,?,?,'pending',?,?)").run(
    randomUUID(),
    senders[36],
    f.user.id,
    Date.now() + 100,
    Date.now() + 100,
  );
  assert.equal((await f.owner("/notification-history")).data.unread, 1);
  const pageOne = (await f.owner("/notification-history?filter=read")).data;
  assert.equal(pageOne.items.length, 30);
  assert.equal(pageOne.unread, 1);
  const pageTwo = (
    await f.owner(
      "/notification-history?filter=read&before=" +
        encodeURIComponent(pageOne.next),
    )
  ).data;
  assert.equal(pageTwo.items.length, 6);
  assert.equal(
    new Set([...pageOne.items, ...pageTwo.items].map((n) => n.key)).size,
    36,
  );
  assert.ok(
    [...pageOne.items, ...pageTwo.items].every(
      (n) => n.is_read && n.status === "pending",
    ),
  );
});
