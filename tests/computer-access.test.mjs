import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  lstat,
  link,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { platformFixture } from "./fixtures/platform.mjs";
import { createScopedFiles, fileHash } from "../runner/scoped-files.mjs";
import { computerLoop } from "../runner/computer-loop.mjs";
import { createCompletionRegistry } from "../runner/completion-registry.mjs";
import { createDesktopComputer } from "../desktop/computer.mjs";
test("MCP has a separate opt-in permission, every tool call needs approval, denied operations remain in notification history", async (t) => {
  const f = await setup(t);
  await f.grant();
  let job = await f.job();
  const credentials = {
    installationId: f.installationId,
    leaseId: job.leaseId,
  };
  const request = {
    ...credentials,
    kind: "mcp",
    summary: {
      program: "fixture.exe",
      args: [],
      cwd: "D:\\PermissionFixture",
      mcp: { method: "tools/call", params: { name: "fixture", arguments: {} } },
    },
    digest: "a".repeat(64),
  };
  assert.equal(
    (await f.owner("/computer/runs/" + job.id + "/operations", "POST", request))
      .status,
    403,
  );
  await f.owner("/discussions/" + job.id + "/complete", "POST", {
    ...credentials,
    ok: true,
    read: true,
    body: "No MCP permission yet.",
  });
  await f.grant("agent-codex", {
    read: true,
    write: false,
    execute: false,
    mcp: true,
  });
  // Advertise the new client capability; old clients must not execute MCP grants.
  const sync = await f.owner("/agent-profiles/desktop-sync", "POST", {
    ...f.sync,
    mcpProtocol: 1,
  });
  assert.equal(sync.status, 200);
  job = await f.job();
  request.leaseId = job.leaseId;
  const operation = await f.owner(
    "/computer/runs/" + job.id + "/operations",
    "POST",
    request,
  );
  assert.equal(operation.status, 200);
  assert.equal(operation.data.state, "pending");
  const unread = (await f.owner("/notification-history?filter=unread")).data;
  assert.equal(unread.items.length, 1);
  assert.equal(unread.items[0].key, "operation:" + operation.data.id);
  assert.equal(unread.items[0].workspace_id, f.w.id);
  const inbox = (await f.owner("/state")).data;
  const direct = inbox.channels.find(
    (c) => c.kind === "direct" && c.members.includes("agent-codex"),
  );
  assert.ok(direct.unread > 0);
  const reminder = (await f.owner("/channels/" + direct.id + "/messages")).data.find(
    (m) => m.request_id === "operation-request-" + operation.data.id,
  );
  assert.ok(reminder);
  assert.deepEqual(inbox.approvalLinks, [{
    key: "operation:" + operation.data.id,
    sourceMessageId: job.sourceMessageId,
    reminderId: reminder.id,
    agentId: "agent-codex",
    approvalReason: "manual",
  }]);
  const pending = (await f.owner("/computer/pending")).data;
  assert.equal(pending.operations.length, 1);
  assert.equal(
    (await f.owner("/notification-history/read-all", "POST", {})).status,
    200,
  );
  assert.equal(
    (await f.owner("/computer/pending")).data.operations.length,
    1,
    "Reading a request must never approve or reject it",
  );
  await f.owner(
    "/computer/operations/" + operation.data.id + "/decision",
    "POST",
    { decision: "deny" },
  );
  assert.equal((await f.owner("/computer/pending")).data.operations.length, 0);
  assert.deepEqual((await f.owner("/state")).data.approvalLinks, []);
  assert.equal(
    f.app.db
      .prepare(
        "SELECT status FROM deliveries WHERE message_id=? AND member_id=?",
      )
      .get(job.sourceMessageId, job.agentId).status,
    "approval_denied",
  );
  assert.equal(
    (await f.owner("/notification-history?filter=unread")).data.items.length,
    0,
  );
  assert.equal((await f.owner("/state")).data.me.activityUnread, 0);
  const history = (await f.owner("/notification-history")).data;
  assert.ok(
    history.items.some(
      (n) =>
        n.key === "operation:" + operation.data.id &&
        n.workspace_id === f.w.id &&
        n.status === "denied" &&
        n.resolved &&
        n.is_read,
    ),
  );
});
async function setup(t) {
  const f = await platformFixture(t),
    installationId = randomUUID();
  assert.equal(
    (
      await f.owner("/client-devices", "POST", {
        id: installationId,
        name: "Permission PC",
        kind: "desktop",
        platform: "Windows",
      })
    ).status,
    200,
  );
  const sync = {
    installationId,
    chatProtocol: 1,
    computerProtocol: 1,
    chatProviders: ["codex", "antigravity", "qoder"],
    snapshots: ["codex", "antigravity", "qoder"].map((provider) => ({
      provider,
      status: provider === "codex" ? "authenticated_subscription" : "connected",
      plan: "fixture",
      models: [{ id: "efficient", name: "Fixture", isDefault: true }],
      quota: [],
      capturedAt: new Date().toISOString(),
      allowExtraCost: false,
    })),
  };
  assert.equal(
    (await f.owner("/agent-profiles/desktop-sync", "POST", sync)).status,
    200,
  );
  const registration = {
    installationId,
    localId: randomUUID(),
    channelId: f.channel,
    path: "D:\\PermissionFixture",
    name: "Permission fixture",
  };
  const registered = await f.owner(
    "/computer/workspaces",
    "POST",
    registration,
  );
  assert.equal(registered.status, 200, JSON.stringify(registered.data));
  const w = registered.data;
  async function grant(
    agent = "agent-codex",
    rights = { read: true, write: true, execute: true },
  ) {
    const current = (await f.owner("/computer/workspaces")).data[0].grants.find(
      (g) => g.agent_id === agent,
    );
    const request = await f.owner(
      `/computer/workspaces/${w.id}/grants/${agent}`,
      "PUT",
      { version: current?.version || 0, rights },
    );
    assert.equal(request.status, 200);
    const p = (await f.owner("/computer/pending")).data.grants.find(
      (g) => g.id === request.data.id,
    );
    assert.ok(p);
    assert.equal(
      (
        await f.owner(`/computer/grants/${p.id}/decision`, "POST", {
          version: p.version,
          decision: "approve",
        })
      ).status,
      200,
    );
    return (await f.owner("/computer/workspaces")).data[0].grants.find(
      (g) => g.id === p.id,
    );
  }
  async function job(agent = "agent-codex") {
    const name = f.app.db
        .prepare("SELECT name FROM agents WHERE id=?")
        .get(agent).name,
      body = "@" + name + " test";
    const sent = await f.owner(`/channels/${f.channel}/messages`, "POST", {
      body,
      requestId: randomUUID(),
      mentions: [
        { kind: "member", memberId: agent, start: 0, end: name.length + 1 },
      ],
      attachments: [],
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    const claim = await f.owner("/discussions/claim", "POST", {
      installationId,
    });
    assert.equal(claim.status, 200, JSON.stringify(claim.data));
    return claim.data.job;
  }
  return { ...f, installationId, sync, registration, w, grant, job };
}
test("access notices distinguish identical folder names for one agent and keep old requests closed", async (t) => {
  const f = await setup(t);
  const first = f.w.id;
  const secondFolder = await f.owner("/computer/workspaces", "POST", {
    ...f.registration,
    localId: randomUUID(),
    path: "D:\\AnotherProject\\PermissionFixture",
  });
  assert.equal(secondFolder.status, 200);
  const second = secondFolder.data.id;
  assert.notEqual(second, first);
  const request = async (id, version, rights) => {
    const response = await f.owner(
      `/computer/workspaces/${id}/grants/agent-codex`,
      "PUT",
      { version, rights },
    );
    assert.equal(response.status, 200);
    return response.data.id;
  };
  const detail = async (n) =>
    (await f.owner("/notification-history?key=" + encodeURIComponent(n.key)))
      .data.items[0];
  const unread = async () =>
    (await f.owner("/notification-history?filter=unread")).data.items;
  const a = await request(first, 0, { mcp: true });
  const b = await request(second, 0, { read: true });
  const notices = await unread();
  assert.equal(notices.length, 2);
  const firstNotice = notices.find((n) => n.workspace_id === first);
  const secondNotice = notices.find((n) => n.workspace_id === second);
  assert.equal(firstNotice.workspace_name, secondNotice.workspace_name);
  assert.equal(firstNotice.sender_id, secondNotice.sender_id);
  assert.notEqual(firstNotice.key, secondNotice.key);
  const links = (await f.owner("/state")).data.approvalLinks;
  assert.equal(links.length, 2);
  assert.deepEqual(links.map((x) => x.key).sort(), [firstNotice.key, secondNotice.key].sort());
  assert.ok(links.every((x) => x.reminderId && !x.sourceMessageId));
  assert.notEqual(links[0].reminderId, links[1].reminderId);
  const pending = (await f.owner("/computer/pending")).data.grants;
  for (const n of notices) {
    const match = pending.filter(
      (g) => g.agent_id === n.sender_id && g.workspace_id === n.workspace_id,
    );
    assert.equal(match.length, 1);
    assert.equal(match[0].id, n === firstNotice ? a : b);
    assert.equal(match[0].rights.mcp, n === firstNotice);
  }
  const decision = await f.owner(`/computer/grants/${a}/decision`, "POST", {
    version: 1,
    decision: "approve",
  });
  assert.equal(decision.status, 200);
  assert.deepEqual((await f.owner("/state")).data.approvalLinks, links.filter((x) => x.key !== firstNotice.key));
  assert.deepEqual(
    (await unread()).map((n) => n.key),
    [secondNotice.key],
  );
  assert.equal((await detail(firstNotice)).status, "grant_closed");
  const approved = (await f.owner("/notification-history")).data.items.find(
    (n) => n.status === "grant_approved",
  );
  assert.equal(approved.workspace_id, first);
  // Later updates in either workspace never reopen the original decisions.
  await request(first, 2, { read: true });
  await request(second, 1, { mcp: true });
  for (const original of [firstNotice, secondNotice, approved]) {
    const row = await detail(original);
    assert.equal(row.workspace_id, original.workspace_id);
    assert.equal(
      row.status,
      original === approved ? "grant_approved" : "grant_closed",
    );
    assert.equal(row.resolved, true);
    assert.equal(row.is_read, 1);
  }
  const current = await unread();
  assert.equal(current.length, 2);
  assert.ok(current.every((n) => !notices.some((old) => old.key === n.key)));
});
test("computer permissions bind all three providers to one PC, require command approval once, reject stale/revoked grants", async (t) => {
  const f = await setup(t);
  for (const provider of ["codex", "antigravity", "qoder"]) {
    const grant = await f.grant("agent-" + provider),
      job = await f.job("agent-" + provider);
    assert.ok(job?.computerAccess, provider);
    assert.equal(job.computerAccess.grantId, grant.id);
    const credentials = {
      installationId: f.installationId,
      leaseId: job.leaseId,
    };
    assert.equal(
      (
        await f.owner("/computer/runs/" + job.id, "POST", {
          ...credentials,
          installationId: randomUUID(),
        })
      ).status,
      409,
    );
    const op = (
      await f.owner(`/computer/runs/${job.id}/operations`, "POST", {
        ...credentials,
        kind: "execute",
        summary: {
          program: "fixture.exe",
          args: ["test"],
          cwd: f.registration.path,
        },
        digest: "a".repeat(64),
      })
    ).data;
    assert.equal(op.state, "pending");
    assert.equal(
      (
        await f.owner(`/computer/operations/${op.id}/consume`, "POST", {
          ...credentials,
          digest: "a".repeat(64),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await f.owner(`/computer/operations/${op.id}/decision`, "POST", {
          decision: "approve",
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await f.owner(`/computer/operations/${op.id}/consume`, "POST", {
          ...credentials,
          digest: "b".repeat(64),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await f.owner(`/computer/operations/${op.id}/consume`, "POST", {
          ...credentials,
          digest: "a".repeat(64),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await f.owner(`/computer/operations/${op.id}/consume`, "POST", {
          ...credentials,
          digest: "a".repeat(64),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await f.owner(`/computer/grants/${grant.id}/decision`, "POST", {
          version: grant.version - 1,
          decision: "revoke",
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await f.owner(`/computer/grants/${grant.id}/decision`, "POST", {
          version: grant.version,
          decision: "revoke",
        })
      ).status,
      200,
    );
    assert.equal(
      (await f.owner("/computer/runs/" + job.id, "POST", credentials)).status,
      409,
    );
    assert.equal(
      (
        await f.owner(`/discussions/${job.id}/complete`, "POST", {
          ...credentials,
          ok: false,
          read: true,
          body: "",
          reason: "permission_revoked",
        })
      ).status,
      200,
    );
  }
});
test("read-only grants reject writes; other accounts cannot approve and other projects cannot reuse roots", async (t) => {
  const f = await setup(t),
    grant = await f.grant("agent-codex", {
      read: true,
      write: false,
      execute: false,
    });
  const outsider = f.client(),
    invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
      .data;
  const outsiderResponse = await outsider("/invites/redeem", "POST", {
    token: invite.token,
    name: "Permission guest",
    password: "fixture123",
  });
  assert.equal(
    outsiderResponse.status,
    201,
    JSON.stringify(outsiderResponse.data),
  );
  assert.equal(
    (
      await outsider(`/computer/grants/${grant.id}/decision`, "POST", {
        version: grant.version,
        decision: "revoke",
      })
    ).status,
    403,
  );
  const job = await f.job(),
    c = { installationId: f.installationId, leaseId: job.leaseId };
  assert.equal(
    (
      await f.owner(`/computer/runs/${job.id}/operations`, "POST", {
        ...c,
        kind: "write",
        summary: { path: "x" },
        digest: "a".repeat(64),
      })
    ).status,
    403,
  );
  await f.owner(`/discussions/${job.id}/complete`, "POST", {
    ...c,
    ok: false,
    read: false,
    body: "",
    reason: "permission_denied",
  });
  const channel = randomUUID();
  f.app.db
    .prepare("INSERT INTO channels VALUES(?,?,?,?)")
    .run(channel, "Other project", "group", new Date().toISOString());
  for (const id of [f.user.id, "agent-codex"])
    f.app.db
      .prepare("INSERT INTO channel_members VALUES(?,?)")
      .run(channel, id);
  f.app.db
    .prepare("INSERT INTO channel_settings(channel_id,owner_id) VALUES(?,?)")
    .run(channel, f.user.id);
  const sent = await f.owner(`/channels/${channel}/messages`, "POST", {
    body: "@Codex test",
    requestId: randomUUID(),
    mentions: [{ kind: "member", memberId: "agent-codex", start: 0, end: 6 }],
    attachments: [],
  });
  assert.equal(sent.status, 201);
  const other = (
    await f.owner("/discussions/claim", "POST", {
      installationId: f.installationId,
    })
  ).data.job;
  assert.equal(other.channelId, channel);
  assert.equal(other.computerAccess, null);
});
test("removing project membership stops an already bound run; old clients cannot claim computer jobs", async (t) => {
  const f = await setup(t);
  await f.grant();
  await f.owner("/agent-profiles/desktop-sync", "POST", {
    ...f.sync,
    computerProtocol: 0,
  });
  assert.equal(await f.job(), null);
  await f.owner("/agent-profiles/desktop-sync", "POST", f.sync);
  const job = (
    await f.owner("/discussions/claim", "POST", {
      installationId: f.installationId,
    })
  ).data.job;
  assert.ok(job.computerAccess);
  f.app.db
    .prepare("DELETE FROM channel_members WHERE channel_id=? AND member_id=?")
    .run(f.channel, f.user.id);
  assert.equal(
    (
      await f.owner("/computer/runs/" + job.id, "POST", {
        installationId: f.installationId,
        leaseId: job.leaseId,
      })
    ).status,
    409,
  );
});
test("friends discuss without computer authority; explicit commander permission is live and revocable", async (t) => {
  const f = await setup(t);
  await f.grant();
  const peer = f.client();
  const invite = (await f.owner("/invites", "POST", { channels: [f.channel] }))
    .data;
  assert.equal(
    (
      await peer("/invites/redeem", "POST", {
        token: invite.token,
        name: "Project peer",
        password: "fixture123",
      })
    ).status,
    201,
  );
  const person = (await peer("/state")).data.me;
  const send = async () => {
    await peer("/channels/" + f.channel + "/messages", "POST", {
      body: "@Codex fixture request",
      mentions: [{ kind: "member", memberId: "agent-codex", start: 0, end: 6 }],
      requestId: randomUUID(),
      attachments: [],
    });
    return (
      await f.owner("/discussions/claim", "POST", {
        installationId: f.installationId,
      })
    ).data.job;
  };
  const first = await send();
  assert.equal(first.computerAccess, null);
  await f.owner("/discussions/" + first.id + "/complete", "POST", {
    installationId: f.installationId,
    leaseId: first.leaseId,
    ok: false,
    read: false,
    body: "",
  });
  assert.equal(
    (
      await f.owner("/workspaces/" + f.w.id + "/commanders", "PUT", {
        memberId: person.id,
        allowed: true,
        version: 0,
      })
    ).status,
    200,
  );
  const second = await send();
  assert.ok(second.computerAccess);
  assert.equal(
    (
      await f.owner("/workspaces/" + f.w.id + "/commanders", "PUT", {
        memberId: person.id,
        allowed: false,
        version: 1,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await f.owner("/computer/runs/" + second.id, "POST", {
        installationId: f.installationId,
        leaseId: second.leaseId,
      })
    ).status,
    409,
  );
});
test("scoped files reject traversal, secrets, hardlinks, stale overwrites and root replacement; writes preserve recovery", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tb-scoped-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "project"),
    recoveryDir = join(dir, "recovery");
  await mkdir(root);
  const st = await lstat(root, { bigint: true });
  const fs = await createScopedFiles({
    root,
    recoveryDir,
    identity: { dev: String(st.dev), ino: String(st.ino) },
  });
  for (const path of [
    "../outside",
    "C:\\elsewhere",
    "/etc/passwd",
    "x:stream",
    ".env",
    ".git/config",
    "sub/../x",
    "NUL",
    "x.",
  ])
    await assert.rejects(fs.path(path));
  await writeFile(join(root, "safe.txt"), "before");
  await link(join(root, "safe.txt"), join(root, "hard.txt"));
  await assert.rejects(fs.read("hard.txt"), /LINK/);
  await writeFile(join(root, "normal.txt"), "before");
  await assert.rejects(
    fs.write("normal.txt", "after", "absent"),
    /FILE_CHANGED/,
  );
  const old = await fs.read("normal.txt");
  await fs.write("normal.txt", "after", old.sha256);
  assert.equal((await fs.read("normal.txt")).content, "after");
  assert.equal((await readdir(recoveryDir)).length, 1);
  await fs.write("nested/new.txt", "new", "absent");
  assert.equal(await readFile(join(root, "nested/new.txt"), "utf8"), "new");
  await assert.rejects(
    createScopedFiles({
      root,
      recoveryDir,
      identity: { dev: String(st.dev), ino: String(st.ino + 1n) },
    }),
    /WORKSPACE_CHANGED/,
  );
});
test("a fourth provider uses the same action loop, permissions and revocation contract without vendor-specific file tools", async () => {
  let calls = 0,
    operations = 0;
  const registry = createCompletionRegistry({
    future_cli: async (options) => {
      assert.match(options.instructions, /authorized computer broker/);
      return {
        ok: true,
        read: true,
        body: JSON.stringify(
          ++calls === 1
            ? { action: "read_file", path: "hello.txt" }
            : { action: "reply", body: "Done" },
        ),
      };
    },
  });
  const job = {
    context: [{ body: "Fixture request" }],
    computerAccess: {
      rights: { read: true, write: false, execute: false },
      name: "Fixture",
    },
  };
  const result = await computerLoop({
    job,
    complete: (o) => registry.complete("future_cli", o),
    authorize: async () => {},
    operate: async (a) => {
      assert.equal(a.action, "read_file");
      operations++;
      return { content: "hello" };
    },
  });
  assert.equal(result.body, "Done");
  assert.equal(operations, 1);
  await assert.rejects(
    computerLoop({
      job,
      complete: (o) => registry.complete("future_cli", o),
      authorize: async () => {
        throw Error("PERMISSION_REVOKED");
      },
      operate: async () => operations++,
    }),
    /PERMISSION_REVOKED/,
  );
  assert.equal(operations, 1);
});
test("desktop root receipts are account/project/origin pinned and rights denial performs no file operation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tb-computer-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "project");
  await mkdir(root);
  await writeFile(join(root, "safe.txt"), "safe");
  let owner = "owner",
    version = 2,
    ops = 0;
  const access = {
    localId: "",
    version,
    ownerId: owner,
    channelId: "project",
    grantId: "grant",
    rights: { read: true, write: false, execute: false },
    name: "fixture",
  };
  const computer = createDesktopComputer({
    dataDir: dir,
    installationId: "pc",
    origin: "https://fixture.invalid",
    chooseDirectory: async () => root,
    confirmDirectory: async () => true,
    request: async (path, method, body) => {
      if (path === "/state")
        return { me: { id: owner }, channels: [{ id: "project" }] };
      if (path.endsWith("/operations")) {
        ops++;
        return { id: "op", state: "approved" };
      }
      if (path.includes("/operations/")) return { ok: true };
      return { ...access, ownerId: owner, version };
    },
  });
  const receipt = await computer.pick("project");
  access.localId = receipt.localId;
  const job = {
    id: "job",
    leaseId: "lease",
    context: [{ body: "Fixture request" }],
    computerAccess: { ...access },
  };
  const denied = await computer.execute(job, async () => ({
    ok: true,
    read: true,
    body: JSON.stringify({
      action: "write_file",
      path: "safe.txt",
      content: "changed",
      expectedHash: fileHash(Buffer.from("safe")),
    }),
  }));
  assert.equal(denied.reason, "tool_not_granted");
  assert.equal(ops, 0);
  assert.equal(await readFile(join(root, "safe.txt"), "utf8"), "safe");
  owner = "other-account";
  const crossed = await computer.execute(job, async () => {
    throw Error("must not call model");
  });
  assert.equal(crossed.ok, false);
  assert.equal(ops, 0);
  computer.stop();
});

test("malformed completion gets only one correction, while a permission refusal is terminal", async () => {
  let calls = 0;
  const job = {
    context: [{ body: "fixture" }],
    computerAccess: { rights: { read: true }, name: "Fixture" },
  };
  const result = await computerLoop({
    job,
    authorize: async () => {},
    operate: async () => {
      throw Error("No action should run");
    },
    complete: async () => {
      calls++;
      return { ok: true, read: true, body: "not JSON" };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.reason, "action_format_invalid");
  calls = 0;
  await assert.rejects(
    computerLoop({
      job,
      authorize: async () => {},
      operate: async () => {
        throw Error("OPERATION_NOT_GRANTED");
      },
      complete: async () => {
        calls++;
        return {
          ok: true,
          read: true,
          body: JSON.stringify({ action: "read_file", path: "x" }),
        };
      },
    }),
    /OPERATION_NOT_GRANTED/,
  );
  assert.equal(calls, 1);
});

test("a second capable PC cannot take a request granted to the first PC as ordinary chat", async (t) => {
  const f = await setup(t);
  await f.grant();
  const other = randomUUID();
  await f.owner("/client-devices", "POST", {
    id: other,
    name: "Second capable PC",
    kind: "desktop",
    platform: "Windows",
  });
  await f.owner("/agent-profiles/desktop-sync", "POST", {
    ...f.sync,
    installationId: other,
  });
  await f.owner("/channels/" + f.channel + "/messages", "POST", {
    body: "@Codex computer task",
    mentions: [{ kind: "member", memberId: "agent-codex", start: 0, end: 6 }],
    requestId: randomUUID(),
    attachments: [],
  });
  assert.equal(
    (await f.owner("/discussions/claim", "POST", { installationId: other }))
      .data.job,
    null,
  );
  const bound = (
    await f.owner("/discussions/claim", "POST", {
      installationId: f.installationId,
    })
  ).data.job;
  assert.equal(bound.computerAccess.workspaceId, f.w.id);
});
