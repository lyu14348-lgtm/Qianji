import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import ts from "typescript-ast";

const source = await readFile(
  "harmony/entry/src/main/ets/lib/ReplyReceipts.ets",
  "utf8",
);
const receipts = {};
vm.runInNewContext(
  ts.transpileModule(source, {
    fileName: "ReplyReceipts.ts",
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText,
  { exports: receipts },
  { timeout: 1000 },
);

test("Harmony group receipts keep actionable and uncertain results out of the folded list", () => {
  const pinned = [
    "awaiting_approval",
    "operation_uncertain",
    "launch_unverified",
    "outcome_unknown",
    "sensitive_input_blocked",
  ];
  const rows = [
    "platform_received",
    ...pinned,
    "cli_missing",
    "waiting_login",
    "desktop_update_required",
  ].map((status, i) => ({ status, memberId: String(i) }));
  assert.ok(pinned.every(receipts.inlineReceipt));
  const compact = receipts.replyRows(rows);
  assert.deepEqual(
    Array.from(compact, (r) => r.status),
    ["cli_missing", "waiting_login", "desktop_update_required"],
  );
  assert.equal(receipts.replySummary(compact, false), "3 个智能体需关注");
  assert.equal(receipts.replySummary(compact, true), "3 agents need attention");
});
test("Harmony counts only explicit replies and never treats an unknown status as success", () => {
  const rows = ["replied", "replied", "running", "queued", "new_state"].map(
    (status, i) => ({ status, memberId: String(i) }),
  );
  assert.equal(
    receipts.replySummary(rows, false),
    "已回复 2 · 处理中 1 · 排队中 1 · 需关注 1",
  );
  assert.equal(
    receipts.replySummary(rows, true),
    "2 replied · 1 in progress · 1 queued · Needs attention (1)",
  );
  assert.equal(receipts.replySummary([], false), "");
});
