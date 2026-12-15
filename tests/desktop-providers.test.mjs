import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findProvider, discoverProvider } from "../runner/discovery.mjs";
import { discoverQoder } from "../runner/providers/qoder.mjs";
import {
  providerLaunch,
  resolveProviderLauncher,
} from "../runner/provider-launch.mjs";
import { discoverAcp } from "../runner/providers/acp.mjs";

test("Windows discovery finds official install directories even when PATH has not refreshed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tb-cli-path-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = join(root, "Local"),
    agy = join(local, "agy", "bin");
  await mkdir(agy, { recursive: true });
  await writeFile(join(agy, "agy.exe"), "fixture");
  assert.equal(
    await findProvider("antigravity", {
      path: "",
      env: { LOCALAPPDATA: local },
      includeKnownLocations: true,
    }),
    resolve(agy, "agy.exe"),
  );
  const base = join(local, "OpenAI", "Codex", "bin", "fixture-version");
  await mkdir(base, { recursive: true });
  await writeFile(join(base, "codex.exe"), "fixture");
  assert.equal(
    await findProvider("codex", {
      path: "",
      env: { LOCALAPPDATA: local },
      includeKnownLocations: true,
    }),
    resolve(base, "codex.exe"),
  );
  assert.equal(
    await findProvider("codex", {
      path: "",
      env: { LOCALAPPDATA: local },
      includeKnownLocations: false,
    }),
    null,
  );
});
test("npm wrappers resolve only a fixed package JS entry and never invoke a shell", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tb-cli-shim-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pkg = join(root, "node_modules", "@vendor", "cli");
  await mkdir(pkg, { recursive: true });
  const entry = join(pkg, "cli.js");
  await writeFile(entry, "");
  const wrapper = join(root, "claude.cmd");
  await writeFile(
    wrapper,
    '@echo off\r\n"%dp0%\\node.exe" "%dp0%\\node_modules\\@vendor\\cli\\cli.js" %*',
  );
  assert.equal(
    await resolveProviderLauncher(wrapper),
    await import("node:fs/promises").then((fs) => fs.realpath(entry)),
  );
  assert.deepEqual(providerLaunch(entry, ["--version"]), {
    command: process.execPath,
    args: [entry, "--version"],
  });
  assert.throws(() => providerLaunch(wrapper, []), /UNSAFE_CLI_LAUNCHER/);
  await writeFile(wrapper, "cmd /c arbitrary");
  assert.equal(await resolveProviderLauncher(wrapper), null);
});
test("ACP discovery handles model lists, denies filesystem requests and never sends prompts", async () => {
  const result = await discoverAcp("antigravity", {
    command: process.execPath,
    args: [resolve("tests/fixtures/acp-provider.mjs")],
    timeoutMs: 1000,
  });
  assert.equal(result.status, "connected");
  assert.equal(result.models[0].id, "fixture-model");
  assert.equal(result.plan, null);
  assert.deepEqual(result.quota, []);
  assert.equal(result.capabilities.execution, "unverified");
  await assert.rejects(
    discoverAcp("kimi", {
      command: process.execPath,
      args: [resolve("tests/fixtures/acp-provider.mjs"), "auth"],
      timeoutMs: 1000,
    }),
    (e) => e.code === "AUTH_REQUIRED",
  );
});

test("Antigravity usage buckets preserve unknown quotas and normalize only official valid fractions", async () => {
  const { normalizeAntigravityQuota } =
    await import("../runner/providers/antigravity.mjs");
  const q = normalizeAntigravityQuota({
    command: {
      data: {
        groups: [
          {
            buckets: [
              {
                id: "fixture",
                name: "Pool",
                remaining_fraction: 0.625,
                reset_time: "2026-12-11T00:00:00Z",
              },
              { id: "unknown", remaining_fraction: -1, reset_time: "invalid" },
            ],
          },
        ],
      },
    },
  });
  assert.equal(q[0].primary.remainingPercent, 62.5);
  assert.equal(q[1].primary.remainingPercent, null);
  assert.equal(q[1].primary.resetsAt, null);
  assert.throws(
    () => normalizeAntigravityQuota({}),
    /UNSUPPORTED_USAGE_SCHEMA/,
  );
});

test("Qoder standalone install is found without refreshed PATH and npm qoder.cmd resolves safely", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "tb-qoder-path-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, ".qoder", "bin", "qodercli");
  await mkdir(bin, { recursive: true });
  const exe = join(
    bin,
    process.platform === "win32" ? "qodercli.exe" : "qodercli",
  );
  await writeFile(exe, "fixture", { mode: 0o755 });
  assert.equal(
    await findProvider("qoder", {
      path: "",
      env: { USERPROFILE: home },
      includeKnownLocations: true,
    }),
    resolve(exe),
  );
  if (process.platform !== "win32") return;
  const npm = join(home, "npm");
  const entry = join(npm, "node_modules", "@qoder-ai", "qodercli", "cli.js");
  await mkdir(join(entry, ".."), { recursive: true });
  await writeFile(entry, "");
  await writeFile(
    join(npm, "qoder.cmd"),
    '@echo off\r\n"%dp0%\\node_modules\\@qoder-ai\\qodercli\\cli.js" %*',
  );
  assert.equal(
    await findProvider("qoder", { path: npm, includeKnownLocations: false }),
    await import("node:fs/promises").then((fs) => fs.realpath(entry)),
  );
});

test("Qoder uses official status and --acp, reads models without prompts or leaking identity", async () => {
  const result = await discoverProvider("qoder", {
    command: resolve("tests/fixtures/qoder-provider.mjs"),
    timeoutMs: 3000,
  });
  assert.equal(result.version, "qoder-fixture-1");
  assert.equal(result.status, "connected");
  assert.equal(result.models[0].id, "fixture-model");
  assert.equal(result.plan, null);
  assert.deepEqual(result.quota, []);
  assert.equal(result.quotaError, null);
  assert.equal(result.capabilities.execution, "unverified");
  assert.ok(!JSON.stringify(result).includes("never-upload"));
  assert.ok(!JSON.stringify(result).includes("SHOULD_NOT_SURVIVE"));
});

test("Qoder distinguishes logged out and unsupported status without starting ACP or guessing a plan", async () => {
  let acpStarted = false;
  const options = {
    command: process.execPath,
    discover: async () => {
      acpStarted = true;
      throw Error("Unexpected ACP");
    },
  };
  const result = await discoverQoder({
    ...options,
    execute: async () => ({ stdout: JSON.stringify({ logged_in: false }) }),
  });
  assert.equal(result.status, "login_required");
  assert.equal(acpStarted, false);
  await assert.rejects(
    discoverQoder({
      ...options,
      execute: async () => ({
        stdout: JSON.stringify({ account_type: "user" }),
      }),
    }),
    /QODER_STATUS_SCHEMA_UNSUPPORTED/,
  );
  assert.equal(acpStarted, false);
});
