import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStore as legacyStore } from "./fixtures/legacy-v1-store.mjs";
import { openStore } from "../server/store.mjs";
import { createMessageService } from "../server/messages.mjs";
test("real v0.1 schema with existing messages, delivery and notification survives actor migration without data loss", async () => {
  const dir = await mkdtemp(join(tmpdir(), "three-body-migration-"));
  try {
    const old = legacyStore(dir);
    const date = "2026-12-09T00:00:00.000Z";
    old.db
      .prepare("INSERT INTO users VALUES(?,?,?,?,?)")
      .run("old-human", "Legacy member", "fixture-hash", "owner", date);
    old.db
      .prepare("INSERT INTO channels VALUES(?,?,?,?)")
      .run("old-group", "Legacy project", "group", date);
    for (const id of ["old-human", "agent-codex"])
      old.db
        .prepare("INSERT INTO channel_members VALUES(?,?)")
        .run("old-group", id);
    old.db
      .prepare(
        "INSERT INTO messages(seq,id,channel_id,sender_id,body,mentions,attachments,request_id,fingerprint,created) VALUES(?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        42,
        "old-message",
        "old-group",
        "old-human",
        "Existing message survives migration",
        "[]",
        "[]",
        "old-request",
        "old-fingerprint",
        date,
      );
    old.db
      .prepare("INSERT INTO deliveries VALUES(?,?,?)")
      .run("old-message", "agent-codex", "not_connected");
    old.db
      .prepare("INSERT INTO notifications VALUES(?,?,?,?,?)")
      .run("old-notification", "old-human", "old-message", 0, date);
    old.db.close();
    const store = openStore(dir);
    try {
      assert.equal(
        store.db.prepare("SELECT body FROM messages WHERE seq=42").get().body,
        "Existing message survives migration",
      );
      assert.equal(
        store.db.prepare("SELECT COUNT(*) n FROM deliveries").get().n,
        1,
      );
      assert.equal(
        store.db.prepare("SELECT message_id FROM notifications").get()
          .message_id,
        "old-message",
      );
      assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
      const need = (v, message) => {
        if (!v) throw new Error(message);
      };
      const messages = createMessageService({ ...store, need });
      const posted = messages.send({
        channelId: "old-group",
        senderId: "agent-codex",
        body: "Genuine bound actor fixture",
        requestId: "new-agent-request",
      });
      assert.ok(posted.seq > 42);
      assert.equal(posted.senderKind, "agent");
      assert.equal(
        messages.send({
          channelId: "old-group",
          senderId: "agent-codex",
          body: "Genuine bound actor fixture",
          requestId: "new-agent-request",
        }).deduplicated,
        true,
      );
      assert.equal(
        store.db.prepare("SELECT COUNT(*) n FROM messages").get().n,
        2,
      );
    } finally {
      store.db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
