import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { platformFixture } from "./platform.mjs";
import { createDesktopComputer } from "../../desktop/computer.mjs";
import { createDesktopChat } from "../../desktop/chat.mjs";
import { createCompletionRegistry } from "../../runner/completion-registry.mjs";

export async function handoffFixture(
  t,
  {
    provider = "codex",
    liveSnapshot,
    respond,
    transport,
    browser = false,
    runCommand,
    group = false,
    pushTransport,
    pushInterval,
  } = {},
) {
  const f = await platformFixture(t, { pushTransport, pushInterval });
  const installationId = randomUUID(),
    agent = "agent-" + provider,
    root = join(f.dir, "project"),
    dataDir = join(f.dir, "desktop");
  await mkdir(root);
  const call = async (path, method, body) => {
    const r = await f.owner(path, method, body);
    assert.ok(
      r.status < 300,
      path + " " + r.status + " " + (r.data.error || ""),
    );
    return r.data;
  };
  const snapshot = liveSnapshot || {
    provider,
    status: "authenticated_subscription",
    plan: "fixture",
    models: [{ id: "fixture", name: "Fixture", isDefault: true }],
    quota: [{ id: "fixture", primary: { remainingPercent: 80 } }],
    capturedAt: new Date().toISOString(),
    allowExtraCost: false,
  };
  const origin = "http://127.0.0.1:" + f.app.server.address().port;
  await call("/client-devices", "POST", {
    id: installationId,
    name: "Test workstation",
    kind: "desktop",
    platform: "Windows",
  });
  await call("/agent-profiles/desktop-sync", "POST", {
    installationId,
    chatProtocol: 1,
    computerProtocol: 1,
    mcpProtocol: 1,
    chatProviders: [provider],
    snapshots: [snapshot],
  });
  const events = [];
  const computer = createDesktopComputer({
    dataDir,
    installationId,
    origin,
    request: async (path, method, body) => {
      const r = await call(path, method, body);
      if (path.endsWith("/interactions") || path.endsWith("/operations")) {
        events.push(body.kind);
        if (respond)
          await respond({ f, call, path, body, id: r.id, response: r });
      }
      return r;
    },
    chooseDirectory: async () => root,
    confirmDirectory: async () => true,
    commandRunner:
      runCommand || (() => assert.fail("Unexpected operating system effect")),
  });
  t.after(() => computer.stop());
  const picked = await computer.pick(f.channel);
  const workspace = await call(
    "/computer/workspaces",
    "POST",
    process.platform === "win32" ? picked : { ...picked, path: "D:\\Fixture" },
  );
  const grant = await call(
    "/computer/workspaces/" + workspace.id + "/grants/" + agent,
    "PUT",
    {
      version: 0,
      rights: { read: true, write: true, execute: false, mcp: browser },
    },
  );
  const pending = (await call("/computer/pending")).grants.find(
    (g) => g.id === grant.id,
  );
  await call("/computer/grants/" + grant.id + "/decision", "POST", {
    version: pending.version,
    decision: "approve",
  });
  const channel = group
    ? f.channel
    : (
        await call("/channels", "POST", {
          name: provider,
          kind: "direct",
          members: [agent],
        })
      ).id;
  const registry = createCompletionRegistry(),
    trace = [];
  const chat = createDesktopChat({
    computer,
    dataDir,
    ...(liveSnapshot
      ? {
          registry: {
            has: (id) => registry.has(id),
            complete: (id, options) => {
              if (!options.onToolCall) return registry.complete(id, options);
              return registry.complete(id, {
                ...options,
                onToolCall: async (call) => {
                  const info = {
                    tool: call.tool,
                    keys: Object.keys(call.args || {}),
                  };
                  trace.push(info);
                  try {
                    return await options.onToolCall(call);
                  } catch (e) {
                    info.error = /^[A-Z0-9_]+$/.test(e.message)
                      ? e.message
                      : e.name;
                    throw e;
                  }
                },
              });
            },
          },
        }
      : { find: async () => "fixture" }),
    discover: async () => snapshot,
    transport,
  });
  const messages = "/channels/" + channel + "/messages";
  const issue = async (text) => {
    const name = (await call("/state")).members.find(
      (m) => m.id === agent,
    ).name;
    const body = group ? "@" + name + " " + text : text;
    const sent = await call(messages, "POST", {
      requestId: randomUUID(),
      body,
      mentions: group
        ? [{ kind: "member", start: 0, end: name.length + 1, memberId: agent }]
        : [],
      attachments: [],
    });
    const { job } = await call("/discussions/claim", "POST", {
      installationId,
    });
    assert.equal(job?.sourceMessageId, sent.id);
    assert.equal(job?.computerAccess?.workspaceId, workspace.id);
    return job;
  };
  const run = async (text) => {
    const job = await issue(text);
    const end = "/discussions/" + job.id;
    const key = { installationId, leaseId: job.leaseId };
    const interval = setInterval(() => {
      void call(end + "/heartbeat", "POST", key).catch(() => {});
    }, 30000);
    try {
      const a = await chat(job);
      await call(end + "/complete", "POST", { ...key, ...a });
      return a;
    } finally {
      clearInterval(interval);
    }
  };
  return {
    f,
    root,
    call,
    installationId,
    workspace,
    agent,
    events,
    trace,
    channel,
    messages,
    issue,
    run,
    grant,
  };
}
