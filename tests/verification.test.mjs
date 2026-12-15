import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  link,
  symlink,
  chmod,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import {
  normalizeVerificationProfile,
  verificationProfileHash,
  publicVerificationProfile,
  digest,
  verifyTrustedInputs,
} from "../runner/verification-profile.mjs";
import { createVerificationSnapshot } from "../runner/verification-snapshot.mjs";
import {
  verificationEnvironment,
  runVerificationProcess,
} from "../runner/verification-process.mjs";
import { createIndependentVerifier } from "../runner/verification.mjs";
const secureDirectory = (path) => mkdir(path, { recursive: true, mode: 0o700 });
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "three-body-verifier-code-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = join(directory, "project"),
    stateRoot = join(directory, "private"),
    checker = join(directory, "checker.mjs"),
    wrapper = join(directory, "codex-fixture.exe");
  await mkdir(workspace);
  await writeFile(join(workspace, "artifact.txt"), "expected fixture artifact");
  await writeFile(
    checker,
    "import fs from 'node:fs';import assert from 'node:assert/strict';assert.equal(fs.readFileSync(process.argv[2]+'/artifact.txt','utf8'),'expected fixture artifact');process.stdout.write('Fixture check passed');",
  );
  await writeFile(wrapper, "NOT EXECUTABLE: fixture only");
  const profile = {
    revision: 1,
    id: "fixture-checks",
    name: "Fixture checks",
    sources: ["."],
    checks: [
      {
        id: "file",
        name: "Expected artifact",
        kind: "artifact_check",
        path: "artifact.txt",
        minBytes: 1,
        maxBytes: 1024,
        sha256: digest("expected fixture artifact"),
      },
      {
        id: "test",
        name: "Independent fixture assertions",
        kind: "test",
        executable: process.execPath,
        executableHash: digest(await readFile(process.execPath)),
        args: [checker, "{{snapshot}}"],
        inputs: [{ path: checker, sha256: digest(await readFile(checker)) }],
      },
    ],
  };
  const config = {
    deviceId: randomUUID(),
    epoch: 1,
    workspaces: { w: { path: workspace } },
    providers: { a: { provider: "codex", executable: wrapper } },
    launchBindings: {
      w: {
        a: {
          enabled: true,
          policyVersion: 3,
          mode: "elevated",
          executableHash: digest(await readFile(wrapper)),
        },
      },
    },
    verificationProfiles: { w: { enabled: true, serverVersion: 4, profile } },
  };
  const run = {
    id: randomUUID(),
    fence: 7,
    epoch: 1,
    deviceId: config.deviceId,
    workspaceId: "w",
    workspacePath: workspace,
    agentId: "a",
    accessMode: "execution",
    policyVersion: 3,
    verification: {
      id: randomUUID(),
      profileHash: verificationProfileHash(profile),
      policyVersion: 4,
    },
  };
  const calls = [];
  const processRunner = async (options) => {
    calls.push(options);
    const specPath = options.args.at(-1),
      spec = JSON.parse(await readFile(specPath, "utf8"));
    if (specPath.endsWith("probe-spec.json"))
      return {
        status: "passed",
        closed: true,
        exitCode: 0,
        stdout: JSON.stringify({
          nonce: spec.nonce,
          checks: Object.fromEntries(
            [
              "snapshotReadable",
              "snapshotWriteDenied",
              "scratchWritable",
              "outsideReadDenied",
              "outsideWriteDenied",
              "childInherits",
              "hostLoopbackBlocked",
            ].map((k) => [k, true]),
          ),
        }),
      };
    // The native sandbox is mocked; the fixed fixture assertion is a real code-test subprocess.
    return runVerificationProcess({
      command: spec.executable,
      args: spec.args,
      cwd: spec.cwd,
      env: spec.env,
      signal: options.signal,
      timeoutMs: 3000,
    });
  };
  const verify = (extra = {}) =>
    createIndependentVerifier({
      loadConfig: async () => structuredClone(config),
      stateRoot,
      secureDirectory,
      processRunner,
      withServer: (job) => job(54321),
      ...extra,
    });
  return {
    directory,
    workspace,
    stateRoot,
    checker,
    wrapper,
    profile,
    config,
    run,
    calls,
    verify,
    processRunner,
  };
}
test("verification profiles pin command inputs and expose no private executable paths", async (t) => {
  const f = await fixture(t),
    normalized = normalizeVerificationProfile(f.profile);
  assert.equal(
    verificationProfileHash(normalized),
    verificationProfileHash(f.profile),
  );
  const publicView = JSON.stringify(publicVerificationProfile(f.profile));
  assert.ok(!publicView.includes(f.checker));
  assert.ok(!publicView.includes(process.execPath));
  for (const path of [
    "../secret",
    "C:\\secret",
    "x:stream",
    "/root",
    "x/../../secret",
  ])
    assert.throws(() =>
      normalizeVerificationProfile({ ...f.profile, sources: [path] }),
    );
  assert.throws(() =>
    normalizeVerificationProfile({
      ...f.profile,
      checks: [f.profile.checks[0], f.profile.checks[0]],
    }),
  );
  await writeFile(f.checker, "modified checker");
  await assert.rejects(
    verifyTrustedInputs(normalized, f.workspace),
    /TRUSTED_INPUT_CHANGED/,
  );
});
test("snapshots are immutable versions, exclude conventional secrets and stop at configured limits", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.workspace, ".env"), "FAKE_SECRET");
  await mkdir(join(f.workspace, ".git"));
  await writeFile(join(f.workspace, ".git", "config"), "FAKE_GIT");
  const snapshot = await createVerificationSnapshot({
    workspace: f.workspace,
    stateRoot: f.stateRoot,
    profile: f.profile,
    secureDirectory,
  });
  assert.deepEqual(
    snapshot.files.map((file) => file.path),
    ["artifact.txt"],
  );
  await writeFile(
    join(f.workspace, "artifact.txt"),
    "later changed live workspace",
  );
  assert.equal(
    await readFile(join(snapshot.snapshot, "artifact.txt"), "utf8"),
    "expected fixture artifact",
  );
  const limited = {
    ...f.profile,
    maxBytes: 1,
    checks: f.profile.checks.map((check) =>
      check.kind === "artifact_check" ? { ...check, maxBytes: 1 } : check,
    ),
  };
  await assert.rejects(
    createVerificationSnapshot({
      workspace: f.workspace,
      stateRoot: f.stateRoot,
      profile: limited,
      secureDirectory,
    }),
    /SNAPSHOT_LIMIT/,
  );
  assert.equal((await readdir(f.stateRoot)).length, 1);
  await assert.rejects(
    createVerificationSnapshot({
      workspace: f.workspace,
      stateRoot: join(f.workspace, "private"),
      profile: f.profile,
      secureDirectory,
    }),
    /ROOT_OVERLAP/,
  );
  await assert.rejects(
    createVerificationSnapshot({
      workspace: f.workspace,
      stateRoot: f.stateRoot,
      profile: { ...f.profile, sources: [".env"] },
      secureDirectory,
    }),
    /SOURCE_FORBIDDEN/,
  );
});
test("source hard links and directory junctions cannot copy outside data into a snapshot", async (t) => {
  const f = await fixture(t),
    outside = join(f.directory, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "fake-secret"), "FAKE_ONLY");
  await link(join(outside, "fake-secret"), join(f.workspace, "linked.txt"));
  await assert.rejects(
    createVerificationSnapshot({
      workspace: f.workspace,
      stateRoot: f.stateRoot,
      profile: f.profile,
      secureDirectory,
    }),
    /SOURCE_UNSAFE/,
  );
  await rm(join(f.workspace, "linked.txt"));
  await symlink(
    outside,
    join(f.workspace, "jump"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(
    createVerificationSnapshot({
      workspace: f.workspace,
      stateRoot: f.stateRoot,
      profile: f.profile,
      secureDirectory,
    }),
    /SYMLINK_FORBIDDEN/,
  );
});
test("independent fixture checks produce run-bound receipts and keep raw output private", async (t) => {
  const f = await fixture(t),
    receipt = await f.verify()(f.run);
  assert.equal(receipt.status, "passed", JSON.stringify(receipt));
  assert.equal(receipt.source, "trusted_local_verifier_v1");
  assert.equal(receipt.verificationId, f.run.verification.id);
  assert.equal(receipt.fence, 7);
  assert.equal(receipt.checks.length, 2);
  assert.ok(receipt.checks.every((c) => c.status === "passed"));
  assert.ok(!JSON.stringify(receipt).includes("Fixture check passed"));
  const log = JSON.parse(
    await readFile(
      join(f.stateRoot, receipt.snapshotRef, "check-test.log.json"),
      "utf8",
    ),
  );
  assert.equal(log.stdout, "Fixture check passed");
  assert.ok(
    f.calls.every(
      (call) =>
        call.command === f.wrapper && call.env.OPENAI_API_KEY === undefined,
    ),
  );
});
test("a changed snapshot cannot pass even when the checker reports exit zero", async (t) => {
  const f = await fixture(t);
  const receipt = await f.verify({
    processRunner: async (options) => {
      if (options.args.at(-1).endsWith("probe-spec.json"))
        return f.processRunner(options);
      const spec = JSON.parse(await readFile(options.args.at(-1), "utf8"));
      const artifact = join(spec.args.at(-1), "artifact.txt");
      await chmod(artifact, 0o600);
      await writeFile(artifact, "tampered fixture artifact");
      return {
        status: "passed",
        closed: true,
        exitCode: 0,
        stdout: "passed",
        stderr: "",
        stdoutHash: digest("passed"),
        stderrHash: digest(""),
      };
    },
  })(f.run);
  assert.equal(receipt.status, "unavailable");
  assert.match(receipt.error, /SNAPSHOT_CHANGED/);
});

test("fake success output, tampered canaries, changed grants and timeout cannot pass verification", async (t) => {
  const f = await fixture(t);
  const bad = await f.verify({
    processRunner: async () => ({
      status: "passed",
      closed: true,
      exitCode: 0,
      stdout: JSON.stringify({ nonce: "wrong", checks: {} }),
    }),
  })(f.run);
  assert.equal(bad.status, "unavailable");
  assert.equal(bad.checks.length, 0);
  const changed = await f.verify()(f.run, {
    onCheckpoint: async (stage) => {
      if (stage.stage === "prepared")
        f.config.verificationProfiles.w.enabled = false;
    },
  });
  assert.equal(changed.status, "unavailable");
  f.config.verificationProfiles.w.enabled = true;
  const unknown = await f.verify({
    processRunner: async () => ({ status: "unknown", closed: false }),
  })(f.run);
  assert.equal(unknown.status, "unknown");
  const result = await runVerificationProcess({
    command: process.execPath,
    args: ["-e", "console.log(JSON.stringify({passed:true}));process.exit(1)"],
    cwd: f.directory,
    env: verificationEnvironment({
      scratch: f.directory,
      runtimes: [process.execPath],
    }),
    timeoutMs: 2000,
  });
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 1);
  const timeout = await runVerificationProcess({
    command: process.execPath,
    args: ["-e", "setInterval(()=>{},1000)"],
    cwd: f.directory,
    env: verificationEnvironment({
      scratch: f.directory,
      runtimes: [process.execPath],
    }),
    timeoutMs: 20,
  });
  assert.equal(timeout.status, "unknown");
  assert.equal(timeout.timedOut, true);
});
test("verification environments discard host tool bridges, API credentials and runtime injection flags", () => {
  const env = verificationEnvironment(
    { scratch: resolve("fixture-scratch"), runtimes: [process.execPath] },
    {
      SYSTEMROOT: "C:\\Windows",
      OPENAI_API_KEY: "FAKE",
      CODEX_HOME: "SECRET",
      NODE_OPTIONS: "--require injected.js",
      HTTP_PROXY: "http://FAKE@proxy",
      TB_RUNNER_TOKEN: "FAKE",
    },
  );
  for (const name of [
    "OPENAI_API_KEY",
    "CODEX_HOME",
    "NODE_OPTIONS",
    "HTTP_PROXY",
    "TB_RUNNER_TOKEN",
  ])
    assert.equal(env[name], undefined);
  assert.equal(env.HOME, resolve("fixture-scratch"));
});
