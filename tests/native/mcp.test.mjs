import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runApprovedCommand } from "../../desktop/scoped-command.mjs";
test("native MCP host completes the initialize handshake, lists/calls a real stdio server and filters credentials", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tb-mcp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = {
    program: process.execPath,
    args: [resolve("tests/fixtures/mcp-server.mjs")],
    cwd: dir,
    dataDir: dir,
    env: { ...process.env, TB_MCP_SECRET: "must-not-leak" },
  };
  const list = await runApprovedCommand({
    ...options,
    mcp: { method: "tools/list", params: {} },
  });
  assert.equal(list.exitCode, 0);
  assert.equal(list.outputLimit, false);
  assert.equal(JSON.parse(list.stdout).tools[0].name, "fixture_echo");
  const call = await runApprovedCommand({
    ...options,
    mcp: {
      method: "tools/call",
      params: { name: "fixture_echo", arguments: { text: "MCP_OK" } },
    },
  });
  assert.equal(call.outputLimit, false);
  assert.deepEqual(JSON.parse(JSON.parse(call.stdout).content[0].text), {
    echo: "MCP_OK",
    secret: null,
  });
});
