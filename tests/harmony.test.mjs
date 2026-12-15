import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import ts from "typescript-ast";
import { createApplication } from "../server/index.mjs";
import { listenFixture } from "./fixtures/http.mjs";

async function loadNative(name, dependencies = {}) {
  const source = await readFile(
    `harmony/entry/src/main/ets/lib/${name}.ets`,
    "utf8",
  );
  const compiled = ts.transpileModule(source, {
    fileName: name + ".ts",
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  vm.runInNewContext(
    compiled.outputText,
    {
      exports,
      require(id) {
        if (!(id in dependencies))
          throw new Error("Unexpected native dependency: " + id);
        return dependencies[id];
      },
      Error,
      Uint8Array,
      ArrayBuffer,
      Map,
      JSON,
    },
    { filename: name + ".ets", timeout: 1000 },
  );
  return exports;
}
const protocol = await loadNative("Protocol");
const list = (value) => JSON.parse(JSON.stringify(value));
const memoryVault = () => ({
  value: undefined,
  async secret() {
    return this.value;
  },
  async saveSecret(value) {
    this.value = value;
  },
  async clearSecret() {
    this.value = undefined;
  },
});
function fakeRcp(fetcher) {
  return {
    Request: class {
      constructor(
        url,
        method,
        headers,
        content,
        cookies,
        range,
        configuration,
      ) {
        Object.assign(this, { url, method, headers, content, configuration });
      }
    },
    createSession() {
      return { fetch: fetcher, close() {} };
    },
  };
}

test("native server origin and API paths reject credentials, traversal, public HTTP and port ambiguity", () => {
  assert.equal(
    protocol.normalizeOrigin(" https://EXAMPLE.com:443/ ", false),
    "https://example.com",
  );
  assert.equal(
    protocol.normalizeOrigin("http://192.168.1.8:4318", true),
    "http://192.168.1.8:4318",
  );
  for (const origin of [
    "http://example.com",
    "http://192.168.1.8",
    "https://user:pass@example.com",
    "https://example.com/path",
    "https://example.com?next=1",
    "https://a.com#x",
    "https://a.com:0",
    "https://a.com:99999",
    "https://999.1.1.1",
    "http://0177.0.0.1",
    "https://-a.com",
  ])
    assert.throws(() => protocol.normalizeOrigin(origin, false));
  assert.throws(() => protocol.normalizeOrigin("http://example.com", true));
  for (const path of [
    "//evil.example/path",
    "/../state",
    "/files/%2e%2e",
    "/files/%2Fsecret",
    "/files/x\r\nCookie:x",
  ])
    assert.throws(() => protocol.safeApiPath(path));
  assert.equal(
    protocol.safeApiPath("/channels/x/messages?before=100"),
    "/api/channels/x/messages?before=100",
  );
});

test("native cookies accept only the platform token and distinguish no change from logout", () => {
  const token = "a".repeat(64);
  assert.equal(protocol.sessionCookie(["other_cookie=x; Path=/"]), undefined);
  assert.equal(
    protocol.sessionCookie(["tb_session=" + token + "; HttpOnly; Path=/"]),
    "tb_session=" + token,
  );
  assert.equal(protocol.sessionCookie(["tb_session=; Max-Age=0"]), "");
  assert.equal(
    protocol.sessionCookie(["tb_session=" + token + "; Max-Age=0"]),
    "",
  );
  assert.throws(() => protocol.sessionCookie(["tb_session=bad; Path=/"]));
});

test("native mention offsets survive UTF-16 edits outside a mention and invalidate edited names", () => {
  const body = "😀 @Codex hello";
  const mentions = [
    { kind: "member", memberId: "agent-codex", start: 3, end: 9 },
  ];
  assert.deepEqual(
    list(protocol.rebaseMentions(body, "Hi " + body, mentions)),
    [{ kind: "member", memberId: "agent-codex", start: 6, end: 12 }],
  );
  assert.deepEqual(
    list(protocol.rebaseMentions(body, body + "!", mentions)),
    mentions,
  );
  assert.deepEqual(
    list(protocol.rebaseMentions(body, "😀 @CodeX hello", mentions)),
    [],
  );
  assert.deepEqual(
    list(protocol.rebaseMentions(body, "😀 hello", mentions)),
    [],
  );
});

test("native request blocks redirects and discards responses after a server switch", async () => {
  let resolveResponse, request;
  const rcp = fakeRcp(async (value) => {
    request = value;
    return await new Promise((resolve) => {
      resolveResponse = resolve;
    });
  });
  const { NativeApi } = await loadNative("Api", {
    "@kit.RemoteCommunicationKit": { rcp },
    "./Protocol": protocol,
  });
  const vault = memoryVault(),
    api = new NativeApi(vault);
  await api.configure("https://first.example", false);
  const pending = api.json("/state");
  assert.equal(request.configuration.transfer.autoRedirect, false);
  await api.configure("https://second.example", false);
  resolveResponse({
    statusCode: 200,
    headers: { "set-cookie": "tb_session=" + "a".repeat(64) },
    toJSON: () => ({}),
  });
  await assert.rejects(pending, /Connection changed/);
  assert.equal(vault.value, undefined);
  const redirected = api.json("/login", "POST", {
    name: "fixture",
    password: "fixture-password",
  });
  resolveResponse({
    statusCode: 302,
    headers: { "set-cookie": "tb_session=" + "b".repeat(64) },
    toJSON: () => ({}),
  });
  await assert.rejects(redirected, /Redirects are disabled/);
  assert.equal(vault.value, undefined);
});

test("actual native transport and payload work with the temporary coordinator: upload, mention, retry, memory and sign-out", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "threebody-native-"));
  const origins = [];
  const app = createApplication({
    dataDir: dir,
    origins,
    localDiscovery: false,
    requireEmailVerification: false,
    sendMail: null,
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const origin = await listenFixture(app.server);
  origins.push(origin);
  const rcp = fakeRcp(async (request) => {
    assert.equal(request.configuration.transfer.autoRedirect, false);
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.content,
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    const bytes = await response.arrayBuffer();
    return {
      statusCode: response.status,
      headers: { "set-cookie": response.headers.getSetCookie() },
      body: bytes,
      toJSON: () => JSON.parse(new TextDecoder().decode(bytes)),
    };
  });
  const { NativeApi } = await loadNative("Api", {
    "@kit.RemoteCommunicationKit": { rcp },
    "./Protocol": protocol,
  });
  const vault = memoryVault(),
    api = new NativeApi(vault);
  await api.configure(origin, true);
  await api.json("/setup", "POST", {
    name: "Native fixture",
    password: "test-only-12",
  });
  assert.ok(vault.value.cookie.startsWith("tb_session="));
  const state = await api.json("/state");
  api.userId = state.me.id;
  const channel = state.channels[0].id;
  const upload = await api.request(
    "/channels/" + channel + "/files",
    "POST",
    new TextEncoder().encode("test attachment").buffer,
    "proof.txt",
  );
  const attachment = upload.toJSON();
  const pending = {
    channelId: channel,
    userId: state.me.id,
    requestId: randomUUID(),
    draft: {
      body: "@Codex review this",
      mentions: [{ kind: "member", memberId: "agent-codex", start: 0, end: 6 }],
      attachments: [attachment],
    },
  };
  const payload = protocol.sendPayload(pending);
  assert.deepEqual(list(payload.attachments), [attachment.id]);
  const sent = await api.json(
    "/channels/" + channel + "/messages",
    "POST",
    payload,
  );
  const retry = await api.json(
    "/channels/" + channel + "/messages",
    "POST",
    payload,
  );
  assert.equal(retry.id, sent.id);
  assert.equal(retry.deduplicated, true);
  assert.equal(sent.attachments[0].name, "proof.txt");
  assert.equal(sent.deliveries[0].memberId, "agent-codex");
  await api.json("/memories", "PUT", {
    id: randomUUID(),
    title: "Native fixture memory",
    content: "Same server, same account",
    version: 0,
    deleted: false,
    channelId: channel,
  });
  const restored = new NativeApi(vault);
  await restored.configure(origin, true);
  assert.equal((await restored.json("/state")).me.id, state.me.id);
  assert.equal(
    (await restored.json("/memories")).items[0].content,
    "Same server, same account",
  );
  await api.json("/logout", "POST");
  await assert.rejects(
    restored.json("/state"),
    (error) => error.status === 401,
  );
  assert.equal(vault.value, undefined);
});

test("switching servers while ASSET saves a login never attaches that credential to the new server", async () => {
  let release, started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  const vault = memoryVault();
  vault.saveSecret = async (value) => {
    started();
    await new Promise((resolve) => {
      release = resolve;
    });
    vault.value = value;
  };
  const requests = [];
  const rcp = fakeRcp(async (request) => {
    requests.push(request);
    return {
      statusCode: 200,
      headers: request.url.endsWith("/login")
        ? { "set-cookie": "tb_session=" + "c".repeat(64) }
        : {},
      toJSON: () => ({ ok: true }),
    };
  });
  const { NativeApi } = await loadNative("Api", {
    "@kit.RemoteCommunicationKit": { rcp },
    "./Protocol": protocol,
  });
  const api = new NativeApi(vault);
  await api.configure("https://first.example", false);
  const login = api.json("/login", "POST", {
    name: "fixture",
    password: "fixture",
  });
  const rejected = assert.rejects(login, /Connection changed/);
  await waiting;
  const changed = api.configure("https://second.example", false);
  release();
  await rejected;
  await changed;
  await api.json("/state");
  assert.equal(requests.at(-1).headers.Cookie, undefined);
  assert.equal(requests.at(-1).url, "https://second.example/api/state");
});
