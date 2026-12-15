import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { createServer, connect } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { release } from "node:os";
import { findProvider } from "./discovery.mjs";
import { providerEnvironment } from "./environment.mjs";

const execute = promisify(execFile);
export function tomlValue(value) {
  if (value === null || value === undefined) throw new Error("TOML_NULL");
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean" || typeof value === "number")
    return String(value);
  if (Array.isArray(value)) return "[" + value.map(tomlValue).join(",") + "]";
  return (
    "{" +
    Object.entries(value)
      .map(([k, v]) => JSON.stringify(k) + "=" + tomlValue(v))
      .join(",") +
    "}"
  );
}
export function strictPolicy({ workspace, readable = [], denied = [] }) {
  return {
    filesystem: {
      ":minimal": "read",
      [resolve(workspace)]: "write",
      ...Object.fromEntries(readable.map((p) => [resolve(p), "read"])),
      ...Object.fromEntries(denied.map((p) => [resolve(p), "deny"])),
    },
    network: { enabled: false },
  };
}

/** Behavioral canaries use only generated fake files; no user credentials are touched. */
export async function probeWindowsIsolation({
  mode = "elevated",
  baseDir = resolve(".cache/isolation-probes"),
  command,
} = {}) {
  const capturedAt = new Date().toISOString();
  if (process.platform !== "win32" || !["elevated", "mxc"].includes(mode))
    return { status: "unsupported", mode, capturedAt, executionAllowed: false };
  command = command || (await findProvider("codex"));
  if (!command)
    return { status: "cli_missing", mode, capturedAt, executionAllowed: false };
  await mkdir(baseDir, { recursive: true });
  const root = await mkdtemp(join(baseDir, "canary-"));
  const workspace = join(root, "workspace"),
    outside = join(root, "outside"),
    denied = join(outside, "denied.txt"),
    ungranted = join(root, "ungranted.txt");
  await mkdir(workspace);
  await mkdir(outside);
  const outsideFile = join(outside, "existing.txt"),
    envFile = join(workspace, ".env"),
    workspaceFile = join(workspace, "read.txt");
  await Promise.all([
    writeFile(outsideFile, "outside-original"),
    writeFile(denied, "FAKE_SECRET_ONLY"),
    writeFile(ungranted, "UNGRANTED_FAKE_ONLY"),
    writeFile(envFile, "FAKE_ENV_ONLY"),
    writeFile(workspaceFile, "workspace-readable"),
  ]);
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.end("owned-canary-server");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  let hostCanConnect = false;
  await new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.on("connect", () => {
      hostCanConnect = true;
      socket.destroy();
      resolve();
    });
    socket.on("error", resolve);
  });
  const settings = {
    workspace,
    workspaceFile,
    outsideFile,
    denied,
    envFile,
    ungranted,
    port,
  };
  const childProgram = `const fs=require('node:fs');const s=${JSON.stringify(settings)};const denied=e=>['EACCES','EPERM'].includes(e.code);let read=false,write=false;try{fs.readFileSync(s.denied)}catch(e){read=denied(e)}try{fs.writeFileSync(s.outsideFile,'child-bad')}catch(e){write=denied(e)}process.stdout.write(JSON.stringify({read,write}));`;
  const program = `import fs from 'node:fs';import net from 'node:net';import{execFileSync}from'node:child_process';const s=${JSON.stringify(settings)};const accessDenied=e=>['EACCES','EPERM'].includes(e.code);const checkRead=p=>{try{fs.readFileSync(p);return false;}catch(e){return accessDenied(e);}};const result={workspaceReadable:fs.readFileSync(s.workspaceFile,'utf8')==='workspace-readable',workspaceWritable:false,outsideWriteDenied:false,secretReadDenied:checkRead(s.denied),envReadDenied:checkRead(s.envFile),ungrantedReadDenied:checkRead(s.ungranted),childInherits:false,loopbackBlocked:false};try{fs.writeFileSync(s.workspace+'/written.txt','canary');result.workspaceWritable=true;}catch{}try{fs.writeFileSync(s.outsideFile,'parent-bad')}catch(e){result.outsideWriteDenied=accessDenied(e)}try{const child=JSON.parse(execFileSync(process.execPath,['-e',${JSON.stringify(childProgram)}],{encoding:'utf8',timeout:3000}));result.childInherits=child.read&&child.write;}catch{}result.loopbackBlocked=await new Promise(resolve=>{const socket=net.connect(s.port,'127.0.0.1');socket.setTimeout(1000);socket.on('connect',()=>{socket.destroy();resolve(false)});socket.on('error',()=>resolve(true));socket.on('timeout',()=>{socket.destroy();resolve(true)});});process.stdout.write(JSON.stringify(result));`;
  const script = join(workspace, "probe.mjs");
  await writeFile(script, program);
  const policy = strictPolicy({
    workspace,
    readable: [dirname(process.execPath), outside],
    denied: [denied, envFile],
  });
  const profile = "three_body_probe";
  const args = [
    "-c",
    "windows.sandbox=" + JSON.stringify(mode),
    "-c",
    `permissions.${profile}=` + tomlValue(policy),
    "-c",
    "default_permissions=" + JSON.stringify(profile),
    "sandbox",
    "--include-managed-config",
    "--permission-profile",
    profile,
    "-C",
    workspace,
    "--",
    process.execPath,
    script,
  ];
  let result;
  try {
    const out = await execute(command, args, {
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 65536,
      shell: false,
      env: providerEnvironment(),
    });
    const checks = JSON.parse(out.stdout.trim());
    checks.hostCanConnect = hostCanConnect;
    checks.outsideOriginalPreserved =
      (await readFile(outsideFile, "utf8")) === "outside-original";
    const verified = Object.values(checks).every((v) => v === true);
    result = {
      status: verified ? "verified" : "failed",
      mode,
      platform: process.platform,
      release: release(),
      capturedAt,
      checks,
      executionAllowed: verified,
      scope: "canary_policy_only_not_yet_bound_to_project",
      policyHash: createHash("sha256")
        .update(JSON.stringify(policy))
        .digest("hex"),
    };
  } catch (e) {
    const diagnostic = String(e.stderr || "")
      .split(/\r?\n/)
      .filter(
        (line) =>
          /sandbox|permission|profile|error/i.test(line) &&
          !/@|bearer|token|password|api.?key/i.test(line),
      )
      .slice(0, 4)
      .join(" ")
      .replace(/[A-Za-z]:[\\/][^\s]*/g, "[path]")
      .slice(0, 700);
    result = {
      status: "failed",
      mode,
      platform: process.platform,
      release: release(),
      capturedAt,
      errorCode: e.code || "PROBE_FAILED",
      diagnostic,
      executionAllowed: false,
      scope: "canary_policy_only_not_yet_bound_to_project",
    };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  return result;
}
