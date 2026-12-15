import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { resolve, isAbsolute } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import { StdioRpc } from "../rpc.mjs";
import { providerLaunch } from "../provider-launch.mjs";
import { providerEnvironment } from "../environment.mjs";

const exec = promisify(execFile);
const idOk = (id) =>
  typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,139}$/.test(id);
const unavailable = () => {
  throw Error("SESSION_UNAVAILABLE");
};
const canonical = (value) =>
  process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value);
function clean(value) {
  return typeof value === "string"
    ? stripVTControlCharacters(value)
        .replace(/[\p{C}\p{Z}]+/gu, " ")
        .trim()
        .slice(0, 80)
    : "";
}
async function accountKey(provider, invoke) {
  let identity;
  if (provider === "qoder") {
    const { stdout } = await invoke(["status", "-o", "json"]);
    const state = JSON.parse(stdout);
    if (
      state.logged_in !== true ||
      state.auth_source !== "local" ||
      state.login_method !== "browser" ||
      state.allow_byok !== 0
    )
      unavailable();
    identity = state.user_id || state.email || state.username;
  } else {
    const { stdout, stderr } = await invoke(["login", "--status"]);
    // Not all agy versions report a stable account identifier on success.
    // A boolean login check alone requires fresh local confirmation at use.
    const emails = new Set(
      stripVTControlCharacters(stdout + "\n" + stderr).match(
        /[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi,
      ),
    );
    if (emails.size === 1) identity = [...emails][0];
  }
  if (!identity) return null;
  return createHash("sha256")
    .update(JSON.stringify([provider, identity]))
    .digest("hex");
}

function metadataCommand(command, options) {
  return (args) => {
    const launch = providerLaunch(command, args);
    return exec(launch.command, launch.args, {
      cwd: options.cwd,
      env: options.env,
      timeout: options.timeoutMs,
      windowsHide: true,
      shell: false,
      maxBuffer: 2 * 1024 * 1024,
    });
  };
}

// Managed conversations need the same account-change guard as explicit
// links. Do not enumerate the user's other sessions for this check.
export function acpSessionAccount({
  provider,
  command,
  cwd,
  env = process.env,
  timeoutMs = 10000,
}) {
  if (!["antigravity", "qoder"].includes(provider) || !command) unavailable();
  return accountKey(
    provider,
    metadataCommand(command, {
      cwd,
      env: providerEnvironment(env),
      timeoutMs,
    }),
  );
}

// ACP session/list is metadata only. Never use session/load, which can replay
// prior turns, or infer ids from the provider's private files. The RPC itself
// runs in an empty directory, never in a checkout with untrusted hooks.
export async function acpSessionList({
  provider,
  command,
  cwd,
  project,
  threadId,
  env = process.env,
  timeoutMs = 10000,
}) {
  if (
    !["antigravity", "qoder"].includes(provider) ||
    !isAbsolute(project) ||
    (threadId && !idOk(threadId))
  )
    unavailable();
  const options = { cwd, env: providerEnvironment(env), timeoutMs };
  const invoke = metadataCommand(command, options);
  const account = await accountKey(provider, invoke);
  const busy = new Set();
  if (provider === "antigravity") {
    const { stdout } = await invoke([
      "conversations",
      "list",
      "--sort",
      "age",
      "--limit",
      "0",
    ]);
    for (const line of stripVTControlCharacters(stdout).split(/\r?\n/)) {
      const match = /^\s*([a-zA-Z0-9_-]+)\s+.*?\b(idle|active)\b/i.exec(line);
      if (match?.[2].toLowerCase() === "active") busy.add(match[1]);
    }
  }
  const rpc = new StdioRpc(
    command,
    provider === "qoder" ? ["--acp"] : ["acp"],
    options,
  );
  rpc.on("request", (f) => rpc.rejectRequest(f.id));
  try {
    const init = await rpc.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "three-body-sessions", version: "1" },
    });
    const caps = init.agentCapabilities?.sessionCapabilities;
    if (init.protocolVersion !== 1 || !caps?.list || !caps.resume)
      unavailable();
    const items = new Map();
    let cursor;
    for (let page = 0; page < 6; page++) {
      const result = await rpc.request("session/list", {
        cwd: project,
        ...(cursor ? { cursor } : {}),
      });
      if (!Array.isArray(result.sessions)) unavailable();
      for (const s of result.sessions) {
        const id = s?.sessionId;
        if (
          !idOk(id) ||
          (threadId && threadId !== id) ||
          typeof s.cwd !== "string" ||
          !isAbsolute(s.cwd) ||
          canonical(s.cwd) !== canonical(project) ||
          s.parentSessionId ||
          s.archived ||
          s.ephemeral ||
          s._meta?.parentSessionId ||
          s._meta?.archived ||
          s._meta?.remote
        )
          continue;
        if (
          busy.has(id) ||
          s.active ||
          s._meta?.active ||
          /^(active|running|busy|in_progress)$/i.test(
            s.status?.type || s.status || s._meta?.status,
          )
        ) {
          if (id === threadId) throw Error("SESSION_BUSY");
          continue;
        }
        const title = clean(s.title);
        const updatedAt =
          typeof s.updatedAt === "string" ? Date.parse(s.updatedAt) : NaN;
        items.set(id, {
          id,
          title:
            title ||
            (provider === "qoder" ? "Qoder" : "Antigravity") +
              " · " +
              id.slice(-8),
          updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
        });
      }
      if (
        items.size >= (threadId ? 1 : 80) ||
        !result.nextCursor ||
        cursor === result.nextCursor
      )
        break;
      if (
        typeof result.nextCursor !== "string" ||
        result.nextCursor.length > 2048
      )
        unavailable();
      cursor = result.nextCursor;
    }
    return {
      account,
      items: [...items.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 80),
    };
  } finally {
    await rpc.close();
  }
}
