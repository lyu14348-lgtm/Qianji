import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, unlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  initializeMailBudget,
  reserveMailBudget,
} from "../server/mail-budget.mjs";
import { configuredMailer } from "../server/mail.mjs";
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "tb-mail-budget-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "budget.sqlite");
}
test("mail allowance is durable, reserves before transport, and never rolls back uncertain deliveries", async (t) => {
  const file = await fixture(t);
  initializeMailBudget(file, { daily: 2, total: 3 });
  assert.deepEqual(reserveMailBudget(file), {
    remainingToday: 1,
    remainingTotal: 2,
  });
  assert.deepEqual(reserveMailBudget(file), {
    remainingToday: 0,
    remainingTotal: 1,
  });
  assert.throws(() => reserveMailBudget(file), /paused/);
  assert.throws(
    () => initializeMailBudget(file, { daily: 200, total: 2000 }),
    /exist/i,
  );
  assert.deepEqual(reserveMailBudget(file, Date.now() + 86400000), {
    remainingToday: 1,
    remainingTotal: 0,
  });
  assert.throws(
    () => reserveMailBudget(file, Date.now() + 2 * 86400000),
    /paused/,
  );
});
test("mail day changes at Singapore midnight, with total allowance preserved", async (t) => {
  const file = await fixture(t),
    before = Date.parse("2026-12-10T15:59:59Z");
  initializeMailBudget(file, { daily: 1, total: 2 }, before);
  reserveMailBudget(file, before);
  assert.throws(() => reserveMailBudget(file, before + 500), /paused/);
  assert.equal(reserveMailBudget(file, before + 1000).remainingTotal, 0);
});
test("deleted allowance cannot recreate itself; free-only Aliyun requires an approved ledger", async (t) => {
  const file = await fixture(t);
  initializeMailBudget(file, { daily: 1, total: 1 });
  await unlink(file);
  assert.throws(() => reserveMailBudget(file), /ENOENT/);
  await assert.rejects(readFile(file), /ENOENT/);
  assert.throws(
    () =>
      configuredMailer({
        TB_MODE: "server",
        TB_SMTP_HOST: "smtpdm.aliyun.com",
        TB_SMTP_FROM: "login@example.test",
        TB_SMTP_USER: "login@example.test",
        TB_SMTP_PASSWORD: "fixture-only",
      }),
    /budget/,
  );
});
