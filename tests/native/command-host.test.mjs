import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runApprovedCommand } from "../../desktop/scoped-command.mjs";
test("Windows Job Object host preserves UTF-8 and literal arguments, removes credentials, times out and kills descendants", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tb-command-"));
  t.after(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }),
  );
  const args = ["spaces inside", "a&b", 'quote"here', "中文"];
  const script =
    "process.stdout.write(JSON.stringify({args:process.argv.slice(1),secret:process.env.TB_COMMAND_SECRET||null}))";
  const result = await runApprovedCommand({
    program: process.execPath,
    args: ["-e", script, ...args],
    cwd: dir,
    dataDir: dir,
    env: { ...process.env, TB_COMMAND_SECRET: "must-not-leak" },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.stdout), { args, secret: null });
  const late = join(dir, "late.txt");
  const nested = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(`setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(late)},'bad'),5000);setInterval(()=>{},500)`)}],{stdio:'ignore'});setInterval(()=>{},1000)`;
  const timeout = await runApprovedCommand({
    program: process.execPath,
    args: ["-e", nested],
    cwd: dir,
    dataDir: dir,
    timeout: 1000,
  });
  assert.equal(timeout.timedOut, true);
  await new Promise((r) => setTimeout(r, 5200));
  await assert.rejects(readFile(late));
  const abort = new AbortController();
  const running = runApprovedCommand({
    program: process.execPath,
    args: ["-e", "setInterval(()=>{},1000)"],
    cwd: dir,
    dataDir: dir,
    signal: abort.signal,
  });
  setTimeout(() => abort.abort(), 1800);
  await assert.rejects(running, { name: "AbortError" });
});
