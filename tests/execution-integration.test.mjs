import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { platformFixture } from "./fixtures/platform.mjs";
import { RunWorker } from "../runner/worker.mjs";
import { RunJournal } from "../runner/journal.mjs";
import { CodexExecution } from "../runner/providers/codex-execution.mjs";

test("HTTP coordinator → durable runner → wire fixture → public group → human review completes without impersonation", async (t) => {
  const f = await platformFixture(t);
  const node = await f.node();
  const task = (await f.task()).data;
  const journalDirectory = join(f.dir, "fixture-run-journal");
  await mkdir(journalDirectory);
  const journal = new RunJournal(journalDirectory, {
    load: async (path) => JSON.parse(await readFile(path, "utf8")),
    save: async (path, value) => writeFile(path, JSON.stringify(value)),
  }); // Explicit code fixture: no real operating-system credential store is invoked.
  const worker = new RunWorker({
    epoch: 1,
    journal,
    request: async (path, body) => {
      const response = await node.call(
        "/runner" + path,
        "POST",
        body,
        node.device.token,
      );
      if (response.status !== 200)
        throw new Error("HTTP fixture request rejected " + response.status);
      return response.data;
    },
    // Explicit injection only in tests; production cannot select this fixture policy.
    prepareLaunch: async (run) => ({
      execute: (callbacks) =>
        new CodexExecution({
          command: process.execPath,
          args: [resolve("tests/fixtures/execution-provider.mjs"), "tools"],
          cwd: process.cwd(),
          timeoutMs: 3000,
        }).execute({
          model: run.model,
          permissions: "fixture-policy",
          prompt: run.goal,
          context: run.context,
          ...callbacks,
        }),
    }),
  });
  assert.equal(await worker.tick(), true);
  const record = (await journal.entries())[0];
  assert.equal(record.phase, "finished");
  assert.equal(record.identity.threadId, "thread-fixture");
  assert.equal(record.identity.turnId, "turn-fixture");
  const current = (await f.owner("/tasks?channelId=" + f.channel)).data[0];
  assert.equal(current.id, task.id);
  assert.equal(current.state, "review");
  const messages = (await f.owner(`/channels/${f.channel}/messages`)).data;
  const posted = messages.filter((m) => m.body === "Fixture public message");
  assert.equal(posted.length, 1);
  assert.equal(posted[0].sender_id, "agent-codex");
  assert.equal(posted[0].senderKind, "agent");
  assert.equal(
    (
      await f.owner("/tasks/" + task.id, "PATCH", {
        action: "accept",
        version: current.version,
      })
    ).data.state,
    "completed",
  );
});
