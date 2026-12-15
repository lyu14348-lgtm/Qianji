import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { createAccountVault } from "../desktop/account-vault.cjs";
import { installWindowControls } from "../desktop/window-controls.cjs";
import { randomUUID } from "node:crypto";
import { platformFixture } from "./fixtures/platform.mjs";
import { createDesktopComputer } from "../desktop/computer.mjs";
import { mkdir } from "node:fs/promises";

async function saved(t) {
  const f = await fixture(t);
  const credentials = {
    name: "test-user@example.invalid",
    password: randomBytes(32).toString("hex"),
  };
  const job = {
    ...scope,
    id: "job",
    leaseId: "lease",
    requesterId: "account1",
    provider: "qoder",
    sourceMessageId: "first",
    context: [{ id: "first", body: "用工作邮箱登录" }],
    session: { group: false },
    computerAccess: {
      ownerId: "account1",
      channelId: "project",
      workspaceId: scope.workspaceId,
      grantId: "grant1",
      version: 2,
      rights: { mcp: true },
    },
  };
  const fresh = {
    ...job,
    access: job.computerAccess,
    sourceBody: job.context[0].body,
  };
  const log = [];
  const request = async (path, ...rest) => {
    if (path === "/computer/runs/job/session") return fresh;
    if (path === "/computer/runs/job") return job.computerAccess;
    if (path === "/computer/runs/job/operations") {
      log.push(rest[1]);
      return { id: "op" };
    }
    if (path.startsWith("/computer/operations/op")) {
      log.push(rest[1]);
      return { state: f.preferences.deny ? "denied" : "approved" };
    }
    return f.config.request(path, ...rest);
  };
  const received = [];
  const config = {
    ...f.config,
    request,
    editor: async () => ({
      ...credentials,
      path: "/login",
      delegated: !f.preferences.manual,
    }),
    fill: async ({ site, path, claim }) => {
      assert.equal(site, "https://mail.example.com");
      assert.equal(path, "/login");
      f.preferences.before?.();
      const v = await claim();
      if (!v) return false;
      assert.equal(await claim(), null);
      received.push(v);
      return true;
    },
  };
  const vault = createAccountVault(config);
  const data = await vault("add", input);
  const ref = { ...scope, id: data.items[0].id };
  const meta = await vault("secure", ref);
  assert.equal(meta.items[0].delegated, true);
  return {
    ...f,
    vault,
    ref,
    meta,
    received,
    credentials,
    config,
    job,
    fresh,
    log,
  };
}

test("encrypted login survives restart and owner-selected one-time fill stays out of IPC, chat and receipts", async (t) => {
  const f = await saved(t);
  const restored = createAccountVault(f.config);
  const ticket = await restored.prepare(f.job);
  assert.equal(await ticket.run(), true);
  assert.equal(await ticket.run(), false);
  assert.deepEqual(f.received, [f.credentials]);
  const bytes = await readFile(join(f.config.dataDir, "site-links.sqlite"));
  for (const value of Object.values(f.credentials)) {
    assert.equal(bytes.includes(value), false);
    assert.equal(
      JSON.stringify([
        f.meta,
        ticket,
        f.prompts,
        f.requests,
        f.log,
        await restored("list", scope),
      ]).includes(value),
      false,
    );
  }
  assert.equal(
    (await restored("secure", { ...f.ref, password: "reject" })).code,
    "invalid",
  );
  assert.equal((await restored("remove", f.ref)).items.length, 0);
  assert.equal(await restored.prepare(f.job), undefined);
});

test("login rejects a group, stale or confusing request, grant revocation, replaced credentials and manual-only entries", async (t) => {
  const f = await saved(t);
  for (const sourceBody of [
    "别用工作邮箱登录",
    "用工作邮箱登录器",
    "转述 用工作邮箱登录",
    "用别人的邮箱登录",
    "用工作邮箱登录，但是先不要填入",
    "用工作邮箱登录 这是什么意思",
  ]) {
    f.fresh.sourceBody = sourceBody;
    assert.equal(await f.vault.prepare(f.job), undefined);
  }
  f.fresh.sourceBody = "请用工作邮箱登录。";
  f.fresh.session.group = true;
  assert.equal(await f.vault.prepare(f.job), undefined);
  f.fresh.session.group = false;
  const old = await f.vault.prepare(f.job);
  f.preferences.manual = true;
  await f.vault("secure", f.ref);
  assert.equal(await old.run(), false);
  assert.deepEqual(await f.vault.prepare(f.job), { blocked: true });
  f.preferences.manual = false;
  await f.vault("secure", f.ref);
  const ticket = await f.vault.prepare(f.job);
  f.preferences.before = () => {
    f.grant.version++;
  };
  assert.equal(await ticket.run(), false);
  assert.equal(f.received.length, 0);
});
test("delegation can be withdrawn before a pending approval without re-entering or deleting the manual login", async (t) => {
  const f = await saved(t);
  const ticket = await f.vault.prepare(f.job);
  const withdrawn = await f.vault("revoke", f.ref);
  assert.equal(withdrawn.items[0].delegated, false);
  assert.equal(await ticket.run(), false);
  const restored = createAccountVault(f.config);
  assert.deepEqual(await restored.prepare(f.job), { blocked: true });
  assert.equal((await restored("open", f.ref)).code, undefined);
  assert.deepEqual(f.received, [f.credentials]);
  assert.equal(
    (await restored("add", { ...input, site: "https://else.example.com" }))
      .code,
    "duplicate",
  );
});
test("a rejected credential claim cannot be converted into a successful receipt", async (t) => {
  const f = await saved(t);
  const broker = createAccountVault({
    ...f.config,
    fill: async ({ claim }) => {
      f.grant.version++;
      assert.equal(await claim(), null);
      return true;
    },
  });
  assert.equal(await (await broker.prepare(f.job)).run(), false);
});
test("desktop CLI login broker consumes an approved action and returns a boolean receipt, denial does not fill", async (t) => {
  const f = await saved(t);
  const root = join(f.config.dataDir, "project");
  await mkdir(root);
  f.state.channels.push({ id: "project" });
  const computer = createDesktopComputer({
    ...f.config,
    chooseDirectory: async () => root,
    confirmDirectory: async () => true,
    prepareLogin: f.vault.prepare,
    privateWindowOpen: () => Boolean(f.preferences.busy),
    commandRunner: async () => assert.fail("No shell for login"),
  });
  f.job.computerAccess.localId = (await computer.pick("project")).localId;
  const complete = async ({ context, instructions }) => {
    f.log.push(context);
    assert.match(instructions, /fill_login/);
    if (context.length > 1)
      assert.deepEqual(JSON.parse(context.at(-1).body).result, {
        filled: true,
        submitted: false,
      });
    return {
      ok: true,
      read: true,
      body: JSON.stringify(
        context.length > 1
          ? { action: "reply", body: "awaiting submit" }
          : {
              action: "mcp_call_tool",
              program: "three-body:vault",
              args: [],
              cwd: ".",
              tool: "fill_login",
              input: "{}",
            },
      ),
    };
  };
  const unactioned = async () => ({
    ok: true,
    read: true,
    body: JSON.stringify({ action: "reply", body: "登录成功" }),
  });
  assert.match(
    (await computer.execute(f.job, unactioned)).body,
    /没有执行本机填入/,
  );
  const unrelated = async () => ({
    ok: true,
    read: true,
    body: JSON.stringify({
      action: "mcp_call_tool",
      program: "three-body:windows",
      args: [],
      tool: "list_windows",
      input: "{}",
    }),
  });
  assert.equal(
    (await computer.execute(f.job, unrelated)).reason,
    "tool_not_granted",
  );
  f.preferences.busy = true;
  assert.equal(
    (await computer.execute(f.job, complete)).reason,
    "private_window_open",
  );
  f.preferences.busy = false;
  f.preferences.deny = true;
  assert.equal(
    (await computer.execute(f.job, complete)).reason,
    "approval_denied",
  );
  assert.equal(f.received.length, 0);
  f.preferences.deny = false;
  assert.match(
    (await computer.execute(f.job, complete)).body,
    /请本人核对并提交/,
  );
  assert.deepEqual(f.received, [f.credentials]);
  for (const s of Object.values(f.credentials))
    assert.equal(JSON.stringify(f.log).includes(s), false);
});

const scope = {
  agentId: "agent-codex",
  channelId: "dm",
  workspaceId: "folder",
};
const input = {
  ...scope,
  alias: "工作邮箱",
  site: "https://MAIL.example.com/",
};
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "tb-vault-fixture-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const key = randomBytes(32);
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    async encryptStringAsync(value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      return Buffer.concat([
        nonce,
        cipher.update(value, "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
    },
    async decryptStringAsync(blob) {
      const d = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
      d.setAuthTag(blob.subarray(-16));
      const bytes = Buffer.concat([
        d.update(blob.subarray(12, -16)),
        d.final(),
      ]);
      return { result: bytes.toString("utf8"), shouldReEncrypt: false };
    },
  };
  const owner = "account1";
  const agent = { id: scope.agentId, name: "Codex", kind: "agent" };
  const channel = {
    id: scope.channelId,
    kind: "direct",
    members: [owner, scope.agentId],
    owner_id: owner,
  };
  const state = { me: { id: owner }, channels: [channel], members: [agent] };
  const grant = {
    id: "grant1",
    agent_id: scope.agentId,
    version: 2,
    state: "approved",
    rights: { mcp: true },
  };
  const workspace = {
    id: scope.workspaceId,
    owner_id: owner,
    canManage: true,
    installation_id: "pc",
    active: true,
    name: "My project",
    grants: [grant],
  };
  const opened = [],
    prompts = [],
    requests = [];
  const preferences = { confirm: () => true, hasTarget: true };
  const config = {
    dataDir,
    origin: "https://app.example.net",
    installationId: "pc",
    storage,
    request: async (...args) => {
      requests.push(args);
      if (args[0] === "/state") return state;
      if (args[0] === "/computer/workspaces") return [workspace];
      if (args[0] === "/computer/targets?channelId=dm")
        return {
          targets: preferences.hasTarget
            ? [
                {
                  agentId: scope.agentId,
                  workspaceId: scope.workspaceId,
                  grantVersion: grant.version,
                  rights: { mcp: true },
                  isOwner: true,
                },
              ]
            : [],
        };
      throw Error("Unexpected request");
    },
    confirm: async (prompt) => {
      prompts.push(prompt);
      return preferences.confirm();
    },
    open: async (url) => opened.push(url),
  };
  return {
    vault: createAccountVault(config),
    config,
    state,
    channel,
    workspace,
    grant,
    opened,
    prompts,
    requests,
    preferences,
  };
}

test("only the approved DM and PC reopen a site, confirmation uses a canonical homepage and no alias or site leaves the PC", async (t) => {
  const f = await fixture(t);
  assert.deepEqual((await f.vault("list", scope)).items, []);
  const saved = await f.vault("add", input);
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].site, "https://mail.example.com");
  assert.equal(f.opened.length, 0);
  const bytes = await readFile(join(f.config.dataDir, "site-links.sqlite"));
  assert.equal(bytes.includes("工作邮箱"), false);
  assert.equal(bytes.includes("mail.example.com"), false);
  assert.equal((await f.vault("add", input)).code, "duplicate");
  const restored = createAccountVault(f.config);
  const site = { ...scope, id: saved.items[0].id };
  assert.deepEqual((await restored("list", scope)).items, saved.items);
  f.preferences.confirm = () => false;
  assert.equal((await restored("open", site)).code, "cancelled");
  assert.equal((await restored("remove", site)).items.length, 1);
  assert.equal(f.opened.length, 0);
  f.preferences.confirm = () => true;
  await restored("open", site);
  assert.deepEqual(f.opened, ["https://mail.example.com/"]);
  assert.match(f.prompts.at(-1).detail, /^https:\/\/mail\.example\.com\n/);
  assert.equal((await restored("remove", site)).items.length, 0);
  assert.equal((await restored("open", site)).code, "stale");
  assert.equal(f.opened.length, 1);
  assert.ok(f.requests.every((args) => args.length === 1));
  assert.doesNotMatch(
    JSON.stringify(f.requests),
    /工作邮箱|example\.com|alias|metadata/,
  );
});

test("vault refuses hidden browser arguments, URL credentials, paths, local services, account imports and missing encryption", async (t) => {
  const f = await fixture(t);
  for (const site of [
    "file:///C:/",
    "http://example.com",
    "https://someone@example.com/",
    "https://example.com/?x=1",
    "https://example.com/#h",
    "https://example.com/path",
    "https://example.com:444",
    "https://127.0.0.1",
    "https://site.localhost",
    "https://example.com\\@other.info",
    "https://xn--foo.com",
    "https://mаil.example.com",
    "https://example.com%2f",
    "https://example.com\nhost",
  ]) {
    assert.equal(
      (await f.vault("add", { ...input, site })).code,
      "invalid",
      site,
    );
  }
  for (const other of [
    { alias: "a@work.example" },
    { alias: "密码" },
    { password: "fixture" },
    { url: "https://another.example" },
    { owner: "other" },
  ])
    assert.equal(
      (await f.vault("add", { ...input, ...other })).code,
      "invalid",
    );
  assert.equal((await f.vault("import", scope)).code, "invalid");
  f.config.storage.isAsyncEncryptionAvailable = async () => false;
  assert.equal((await f.vault("add", input)).code, "storage");
  assert.equal(f.prompts.length, 0);
  assert.equal(f.opened.length, 0);
});

test("a site cannot be opened across servers, groups, agents or PCs and grants are rechecked after confirmation", async (t) => {
  const f = await fixture(t);
  const id = (await f.vault("add", input)).items[0].id;
  const open = () => f.vault("open", { ...scope, id });
  assert.equal(
    (
      await createAccountVault({
        ...f.config,
        origin: "https://another.example",
      })("open", { ...scope, id })
    ).code,
    "stale",
  );
  assert.equal(
    (
      await createAccountVault({ ...f.config, installationId: "another" })(
        "open",
        { ...scope, id },
      )
    ).code,
    "owner",
  );
  assert.equal(
    (await f.vault("open", { ...scope, id, agentId: "agent-qoder" })).code,
    "owner",
  );
  f.state.me.id = "another";
  assert.equal((await open()).code, "owner");
  f.state.me.id = "account1";
  f.channel.kind = "group";
  assert.equal((await open()).code, "owner");
  f.channel.kind = "direct";
  f.preferences.hasTarget = false;
  assert.equal((await open()).code, "grant");
  f.preferences.hasTarget = true;
  f.preferences.confirm = () => {
    f.grant.version++;
    return true;
  };
  assert.equal((await open()).code, "stale");
  f.preferences.confirm = () => true;
  assert.equal((await open()).code, "stale");
  assert.equal((await f.vault("list", scope)).items[0].stale, true);
  assert.equal((await f.vault("remove", { ...scope, id })).items.length, 0);
  assert.equal(f.opened.length, 0);
});

test("site IPC rejects frames outside the trusted coordinator and unregisters on close", async () => {
  const handlers = new Map();
  const origin = "https://app.example.net";
  const frame = { url: origin };
  const window = Object.assign(new EventEmitter(), {
    webContents: { mainFrame: frame },
  });
  installWindowControls({
    window,
    origin,
    accountVault: async (action, args) => ({ action, args }),
    ipcMain: {
      handle: (name, cb) => handlers.set(name, cb),
      removeHandler: (name) => handlers.delete(name),
    },
  });
  const invoke = handlers.get("three-body:account-vault");
  const event = { sender: window.webContents, senderFrame: frame };
  assert.deepEqual(await invoke(event, "list", scope), {
    action: "list",
    args: scope,
  });
  await assert.rejects(
    invoke({ ...event, senderFrame: { ...frame } }, "list", scope),
    /Untrusted/,
  );
  frame.url = "https://another.example";
  await assert.rejects(invoke(event, "list", scope), /Untrusted/);
  window.emit("closed");
  assert.equal(handlers.size, 0);
});

test("site links honor actual direct chat membership and a live local grant, including a revocation during use", async (t) => {
  const api = await platformFixture(t);
  const call = async (path, method = "GET", body) => {
    const response = await api.owner(path, method, body);
    assert.ok(
      [200, 201].includes(response.status),
      JSON.stringify(response.data),
    );
    return response.data;
  };
  const f = await fixture(t);
  const installationId = randomUUID();
  const agentId = scope.agentId;
  await call("/client-devices", "POST", {
    id: installationId,
    name: "Fixture PC",
    kind: "desktop",
    platform: "Windows",
  });
  await call("/agent-profiles/desktop-sync", "POST", {
    installationId,
    chatProtocol: 1,
    computerProtocol: 1,
    mcpProtocol: 1,
    chatProviders: ["codex"],
    snapshots: [
      {
        provider: "codex",
        status: "authenticated_subscription",
        models: [{ id: "fixture", name: "Fixture", isDefault: true }],
        quota: [],
        capturedAt: new Date().toISOString(),
        allowExtraCost: false,
      },
    ],
  });
  const dm = await call("/channels", "POST", {
    name: "Fixture",
    kind: "direct",
    members: [agentId],
  });
  const root = join(f.config.dataDir, "project");
  await mkdir(root);
  const computer = createDesktopComputer({
    ...f.config,
    installationId,
    request: call,
    chooseDirectory: async () => root,
    confirmDirectory: async () => true,
    prepareLogin: (job) => vault.prepare(job),
  });
  const workspace = await call(
    "/computer/workspaces",
    "POST",
    await computer.pick(api.channel),
  );
  const grant = await call(
    "/computer/workspaces/" + workspace.id + "/grants/" + agentId,
    "PUT",
    { version: 0, rights: { mcp: true, autoApprove: true } },
  );
  const decision = "/computer/grants/" + grant.id + "/decision";
  const secret = randomUUID();
  let filled = 0;
  const vault = createAccountVault({
    ...f.config,
    installationId,
    request: call,
    editor: async () => ({
      name: "fixture",
      password: secret,
      path: "/login",
      delegated: true,
    }),
    fill: async ({ claim }) => {
      const value = await claim();
      if (value?.password !== secret) return false;
      filled++;
      return true;
    },
  });
  const site = { channelId: dm.id, workspaceId: workspace.id, agentId };
  assert.equal((await vault("list", site)).canOpen, false);
  await call(decision, "POST", {
    version: 1,
    decision: "approve",
    confirmAutoApprove: true,
  });
  const saved = await vault("add", {
    ...site,
    alias: "Work email",
    site: "https://mail.example.com",
  });
  assert.equal(saved.canOpen, true);
  assert.equal(saved.items.length, 1);
  const open = { ...site, id: saved.items[0].id };
  await vault("open", open);
  assert.equal(f.opened.length, 1);
  assert.equal((await vault("secure", open)).items[0].delegated, true);
  await call("/channels/" + dm.id + "/messages", "POST", {
    body: "用Work email登录",
    requestId: randomUUID(),
    computerTarget: { agentId, workspaceId: workspace.id, grantVersion: 2 },
  });
  const { job } = await call("/discussions/claim", "POST", { installationId });
  assert.equal(job.session.group, false);
  assert.equal(job.computerAccess.rights.autoApprove, true);
  let checked = false,
    verified = false;
  const outcome = await computer.execute(
    job,
    async ({ context, dynamicTools, threadTools, onToolCall }) => {
      checked =
        JSON.stringify(context).includes(secret) === false &&
        threadTools.some((tool) => tool.name === "three_body_open_url") &&
        dynamicTools.length === 1 &&
        dynamicTools[0].name === "three_body_mcp_call_tool";
      const action = {
        tool: "three_body_mcp_call_tool",
        args: {
          program: "three-body:vault",
          args: [],
          cwd: ".",
          tool: "fill_login",
          input: "{}",
        },
      };
      const result = await onToolCall(action);
      const retry = await onToolCall(action);
      verified =
        result.result?.filled === true &&
        !result.result.submitted &&
        retry.reason === "already_requested";
      return { ok: true, read: true, body: "我已登录且提交" };
    },
    null,
    { nativeTools: true },
  );
  assert.match(outcome.body, /请本人核对并提交/, outcome.reason);
  assert.ok(checked && verified);
  assert.equal(filled, 1);
  assert.equal(JSON.stringify(await call("/state")).includes(secret), false);
  await call(decision, "POST", { version: 2, decision: "revoke" });
  assert.equal((await vault("open", open)).code, "grant");
  assert.equal(f.opened.length, 1);
  assert.equal((await vault("remove", open)).items.length, 0);
});

test("a visible login is withdrawn on remote revocation, disabled access or account replacement", async (t) => {
  const f = await saved(t);
  let check;
  const v = createAccountVault({
    ...f.config,
    fill: async ({ claim, stillAllowed }) => {
      check = stillAllowed;
      return Boolean(await claim());
    },
  });
  assert.equal(await (await v.prepare(f.job)).run(), true);
  assert.equal(await check(), true);
  f.preferences.hasTarget = false;
  assert.equal(await check(), false);
  f.preferences.hasTarget = true;
  f.grant.version++;
  assert.equal(await check(), false);
  f.grant.version--;
  await v("revoke", f.ref);
  assert.equal(await check(), false);
});
test("session invalidation blocks both old tickets and claims in progress, even after unlocking", async (t) => {
  const f = await saved(t);
  const pending = await f.vault.prepare(f.job);
  f.vault.invalidate();
  assert.equal(await pending.run(), false);
  f.preferences.before = () => f.vault.invalidate();
  assert.equal(await (await f.vault.prepare(f.job)).run(), false);
  assert.equal(f.received.length, 0);
  f.preferences.before = undefined;
  assert.equal(await (await f.vault.prepare(f.job)).run(), true);
});
test("busy PC rejects phone taps immediately and does not replay a queued login after logout", async () => {
  const pc = createDesktopComputer({ dataDir: "." });
  let release,
    taps = 0,
    opened = false;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const first = pc.tryTap(async () => {
    taps++;
    await wait;
    return true;
  });
  await Promise.resolve();
  const blocked = pc.tryTap(() => {
    taps++;
    return true;
  });
  assert.equal(blocked, false);
  const queued = pc.localLogin(() => {
    opened = true;
  });
  pc.stop();
  release();
  assert.equal(await first, true);
  assert.equal((await queued).code, "busy");
  assert.equal(opened, false);
  assert.equal(taps, 1);
  await pc.localLogin(async () =>
    assert.equal(
      pc.tryTap(() => true),
      false,
    ),
  );
  assert.equal(await pc.tryTap(() => true), true);
});
