import { readFile, writeFile, realpath, lstat, chmod } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, connect } from "node:net";
import { randomUUID } from "node:crypto";
import {
  normalizeVerificationProfile,
  verificationProfileHash,
  verifyTrustedInputs,
  verificationFileHash,
  digest,
  within,
  VERIFICATION_REVISION,
} from "./verification-profile.mjs";
import {
  createVerificationSnapshot,
  inspectSnapshotArtifact,
  verifySnapshotIntegrity,
} from "./verification-snapshot.mjs";
import {
  runVerificationProcess,
  verificationEnvironment,
} from "./verification-process.mjs";
import { tomlValue } from "./isolation.mjs";
const root = dirname(fileURLToPath(import.meta.url)),
  childScript = join(root, "verification-child.mjs"),
  probeScript = join(root, "verification-probe.mjs");
const checkNames = [
  "snapshotReadable",
  "snapshotWriteDenied",
  "scratchWritable",
  "outsideReadDenied",
  "outsideWriteDenied",
  "childInherits",
  "hostLoopbackBlocked",
];
const must = (ok, code) => {
  if (!ok) throw Object.assign(new Error(code), { code });
};
export function compileVerificationSandbox({
  profile,
  snapshot,
  probeSpec,
  checkSpec,
  workspace,
  mode,
  wrapper,
  nodeExecutable = process.execPath,
  privateConfigPaths = [],
}) {
  must(["mxc", "elevated"].includes(mode), "VERIFICATION_MODE_UNSUPPORTED");
  const runtimes = [
    nodeExecutable,
    ...profile.checks.filter((c) => c.executable).map((c) => c.executable),
  ];
  must(
    !within(workspace, childScript) && !within(workspace, probeScript),
    "VERIFICATION_HOST_CODE_INSIDE_WORKSPACE",
  );
  for (const runtime of runtimes)
    must(
      !within(dirname(runtime), workspace) &&
        !within(dirname(runtime), snapshot.directory),
      "VERIFICATION_RUNTIME_SCOPE_TOO_BROAD",
    );
  const reads = [
    snapshot.snapshot,
    childScript,
    probeScript,
    probeSpec,
    ...(Array.isArray(checkSpec) ? checkSpec : [checkSpec]),
    ...runtimes.map(dirname),
    ...profile.checks.flatMap((c) => (c.inputs || []).map((i) => i.path)),
  ];
  const policy = {
    filesystem: {
      ":minimal": "read",
      ...Object.fromEntries(
        [...new Set(reads)].map((p) => [resolve(p), "read"]),
      ),
      [resolve(snapshot.scratch)]: "write",
      ...Object.fromEntries(
        [workspace, ...privateConfigPaths].map((p) => [resolve(p), "deny"]),
      ),
    },
    network: { enabled: false },
  };
  const policyHash = digest(
      JSON.stringify({
        revision: VERIFICATION_REVISION,
        wrapper: resolve(wrapper),
        mode,
        policy,
      }),
    ),
    name = "three_body_verify_" + policyHash.slice(0, 20);
  const args = [
    "-c",
    "windows.sandbox=" + JSON.stringify(mode),
    "-c",
    `permissions.${name}=` + tomlValue(policy),
    "sandbox",
    "--include-managed-config",
    "--permission-profile",
    name,
    "-C",
    snapshot.scratch,
    "--",
  ];
  return { policy, args, policyHash, runtimes };
}
async function hostProbe(port) {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.setTimeout(1000);
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}
async function withProbeServer(job) {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.end("owned verifier canary");
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const port = server.address().port;
    must(await hostProbe(port), "VERIFICATION_HOST_PROBE_UNAVAILABLE");
    return await job(port);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}
export function createIndependentVerifier({
  loadConfig,
  stateRoot,
  processRunner = runVerificationProcess,
  secureDirectory,
  clock = Date.now,
  withServer = withProbeServer,
}) {
  return async function verify(
    run,
    { signal, onCheckpoint = async () => {} } = {},
  ) {
    const started = clock();
    let snapshot, profile, initial, compiled;
    const receipts = [];
    const inspect = async () => {
      must(!signal?.aborted, "VERIFICATION_ABORTED");
      const config = await loadConfig(),
        entry = config.verificationProfiles?.[run.workspaceId],
        workspace = config.workspaces?.[run.workspaceId],
        binding = config.launchBindings?.[run.workspaceId]?.[run.agentId],
        provider = config.providers?.[run.agentId];
      must(
        config.deviceId === run.deviceId &&
          config.epoch === run.epoch &&
          entry?.enabled === true &&
          workspace &&
          binding?.enabled &&
          provider?.provider === "codex" &&
          binding.policyVersion === run.policyVersion,
        "VERIFICATION_LOCAL_AUTHORITY_CHANGED",
      );
      profile = normalizeVerificationProfile(entry.profile);
      must(
        run.accessMode !== "discussion" &&
          run.verification &&
          run.verification.profileHash === verificationProfileHash(profile) &&
          typeof run.verification.id === "string",
        "VERIFICATION_ASSIGNMENT_CHANGED",
      );
      const path = await realpath(workspace.path),
        wrapper = await realpath(provider.executable);
      must(
        resolve(path).toLowerCase() ===
          resolve(run.workspacePath).toLowerCase() &&
          resolve(path).toLowerCase() ===
            resolve(workspace.path).toLowerCase() &&
          !within(path, stateRoot) &&
          !within(path, wrapper) &&
          (await lstat(wrapper)).isFile(),
        "VERIFICATION_LOCAL_PATH_CHANGED",
      );
      must(
        (await verificationFileHash(wrapper, signal)) ===
          binding.executableHash,
        "VERIFICATION_WRAPPER_CHANGED",
      );
      await verifyTrustedInputs(profile, path, signal);
      const stable = digest(
        JSON.stringify({
          profileHash: verificationProfileHash(profile),
          wrapper,
          wrapperHash: binding.executableHash,
          mode: binding.mode,
          workspace: path,
          grantVersion: binding.policyVersion,
        }),
      );
      if (initial)
        must(initial.stable === stable, "VERIFICATION_LOCAL_AUTHORITY_CHANGED");
      return {
        path,
        wrapper,
        mode: binding.mode,
        stable,
        privatePaths: config.verificationDeniedPaths || [],
      };
    };
    const receipt = (status, error = null) => {
      const report = {
        source: "trusted_local_verifier_v1",
        revision: VERIFICATION_REVISION,
        verificationId: run.verification?.id,
        runId: run.id,
        fence: run.fence,
        workspaceId: run.workspaceId,
        profileHash: run.verification?.profileHash,
        policyVersion: run.verification?.policyVersion,
        status,
        subjectHash: snapshot?.subjectHash || null,
        fileCount: snapshot?.files.length || 0,
        bytes: snapshot?.bytes || 0,
        snapshotRef: snapshot
          ? join(snapshot.directory, "manifest.json")
              .split(/[\\/]/)
              .slice(-2, -1)[0]
          : null,
        checks: receipts,
        startedAt: new Date(started).toISOString(),
        finishedAt: new Date(clock()).toISOString(),
        isolationPolicyHash: compiled?.policyHash || null,
        error,
      };
      return { ...report, evidenceHash: digest(JSON.stringify(report)) };
    };
    try {
      initial = await inspect();
      await onCheckpoint({ stage: "snapshot" });
      snapshot = await createVerificationSnapshot({
        workspace: initial.path,
        stateRoot,
        profile,
        secureDirectory,
        signal,
      });
      await onCheckpoint({
        stage: "prepared",
        subjectHash: snapshot.subjectHash,
      });
      const external = profile.checks.some((c) => c.kind !== "artifact_check");
      let parentEnv, childEnv;
      if (external) {
        must(
          process.platform === "win32" ||
            processRunner !== runVerificationProcess,
          "VERIFICATION_PLATFORM_UNSUPPORTED",
        );
        const probeSpec = join(snapshot.directory, "probe-spec.json"),
          checkSpecs = profile.checks
            .filter((c) => c.kind !== "artifact_check")
            .map((c) => join(snapshot.directory, "check-" + c.id + ".json")),
          outside = join(snapshot.directory, "fake-denied.txt");
        compiled = compileVerificationSandbox({
          profile,
          snapshot,
          probeSpec,
          checkSpec: checkSpecs,
          workspace: initial.path,
          mode: initial.mode,
          wrapper: initial.wrapper,
          privateConfigPaths: initial.privatePaths,
        });
        childEnv = verificationEnvironment({
          scratch: snapshot.scratch,
          runtimes: compiled.runtimes,
        });
        parentEnv = {
          ...childEnv,
          ...Object.fromEntries(
            [
              "USERPROFILE",
              "HOME",
              "APPDATA",
              "LOCALAPPDATA",
              "CODEX_HOME",
              "PROGRAMFILES",
              "PROGRAMFILES(X86)",
              "PROGRAMW6432",
            ]
              .filter((k) => typeof process.env[k] === "string")
              .map((k) => [k, process.env[k]]),
          ),
        };
        for (const command of profile.checks.filter(
          (c) => c.kind !== "artifact_check",
        )) {
          const args = command.args.map((arg) =>
            arg
              .replaceAll("{{snapshot}}", snapshot.snapshot)
              .replaceAll("{{scratch}}", snapshot.scratch),
          );
          await writeFile(
            join(snapshot.directory, "check-" + command.id + ".json"),
            JSON.stringify({
              executable: command.executable,
              args,
              cwd: snapshot.scratch,
              env: childEnv,
            }),
            { flag: "wx", mode: 0o400 },
          );
        }
        await writeFile(outside, "FAKE_VERIFIER_SECRET_ONLY", {
          flag: "wx",
          mode: 0o600,
        });
        const probe = await withServer(async (port) => {
          const spec = {
            nonce: randomUUID(),
            snapshotFile: join(snapshot.snapshot, snapshot.files[0].path),
            expectedHash: snapshot.files[0].sha256,
            scratchFile: join(snapshot.scratch, "canary.txt"),
            outside,
            port,
          };
          await writeFile(probeSpec, JSON.stringify(spec), { mode: 0o400 });
          // A host-writable copy is required: a read-only file attribute alone
          // must never be mistaken for sandbox write denial.
          await chmod(spec.snapshotFile, 0o600);
          let result;
          try {
            result = await processRunner({
              command: initial.wrapper,
              args: [
                ...compiled.args,
                process.execPath,
                probeScript,
                probeSpec,
              ],
              cwd: snapshot.scratch,
              env: parentEnv,
              signal,
              timeoutMs: 10000,
            });
          } finally {
            await chmod(spec.snapshotFile, 0o400);
          }
          if (result.status === "unknown")
            throw Object.assign(new Error("VERIFICATION_PROCESS_UNKNOWN"), {
              code: "VERIFICATION_PROCESS_UNKNOWN",
            });
          must(
            result.status === "passed" && !result.overflow && result.closed,
            "VERIFICATION_ISOLATION_UNVERIFIED",
          );
          let report;
          try {
            report = JSON.parse(result.stdout);
          } catch {
            must(false, "VERIFICATION_ISOLATION_UNVERIFIED");
          }
          must(
            report.nonce === spec.nonce &&
              checkNames.every((name) => report.checks?.[name] === true),
            "VERIFICATION_ISOLATION_UNVERIFIED",
          );
          return report;
        });
        must(
          probe &&
            (await readFile(outside, "utf8")) === "FAKE_VERIFIER_SECRET_ONLY",
          "VERIFICATION_ISOLATION_UNVERIFIED",
        );
      }
      for (const check of profile.checks) {
        await inspect();
        await onCheckpoint({ stage: "check", checkId: check.id });
        must(clock() - started < profile.timeoutMs, "VERIFICATION_TIMEOUT");
        if (check.kind === "artifact_check") {
          try {
            const artifact = await inspectSnapshotArtifact(
              snapshot.snapshot,
              check,
            );
            receipts.push({
              id: check.id,
              kind: check.kind,
              status: artifact.passed ? "passed" : "failed",
              exitCode: artifact.passed ? 0 : 1,
              evidenceHash: digest(JSON.stringify(artifact)),
            });
          } catch {
            receipts.push({
              id: check.id,
              kind: check.kind,
              status: "failed",
              exitCode: 1,
              evidenceHash: digest("ARTIFACT_UNAVAILABLE"),
            });
          }
        } else {
          const result = await processRunner({
            command: initial.wrapper,
            args: [
              ...compiled.args,
              process.execPath,
              childScript,
              join(snapshot.directory, "check-" + check.id + ".json"),
            ],
            cwd: snapshot.scratch,
            env: parentEnv,
            signal,
            timeoutMs: Math.max(1, profile.timeoutMs - (clock() - started)),
          });
          await writeFile(
            join(snapshot.directory, "check-" + check.id + ".log.json"),
            JSON.stringify({
              exitCode: result.exitCode,
              status: result.status,
              stdout: result.stdout,
              stderr: result.stderr,
            }),
            { flag: "wx", mode: 0o600 },
          );
          if (
            result.status === "unknown" ||
            (signal?.aborted && !result.closed)
          )
            throw Object.assign(new Error("VERIFICATION_PROCESS_UNKNOWN"), {
              code: "VERIFICATION_PROCESS_UNKNOWN",
            });
          receipts.push({
            id: check.id,
            kind: check.kind,
            status:
              result.status === "passed" && result.closed && !result.overflow
                ? "passed"
                : "failed",
            exitCode: result.exitCode,
            stdoutHash: result.stdoutHash || null,
            stderrHash: result.stderrHash || null,
            evidenceHash: digest(
              JSON.stringify({
                exitCode: result.exitCode,
                stdoutHash: result.stdoutHash,
                stderrHash: result.stderrHash,
                outputBytes: result.outputBytes,
                status: result.status,
              }),
            ),
          });
        }
        await verifyTrustedInputs(profile, initial.path, signal);
      }
      await verifySnapshotIntegrity(snapshot, signal);
      await inspect();
      must(clock() - started < profile.timeoutMs, "VERIFICATION_TIMEOUT");
      await onCheckpoint({
        stage: "finished",
        subjectHash: snapshot.subjectHash,
      });
      return receipt(
        receipts.every((r) => r.status === "passed") ? "passed" : "failed",
      );
    } catch (error) {
      return receipt(
        error.code === "VERIFICATION_PROCESS_UNKNOWN"
          ? "unknown"
          : signal?.aborted
            ? "aborted"
            : "unavailable",
        /^[A-Z0-9_]{1,100}$/.test(error.code || "")
          ? error.code
          : "VERIFICATION_UNAVAILABLE",
      );
    }
  };
}
