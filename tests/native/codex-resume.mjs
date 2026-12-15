// Optional integration check. Run node tests/native/codex-resume.mjs with an installed
// Codex binary. No desktop conversation, API key, or online account is needed.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { findProvider } from "../../runner/discovery.mjs";
import { StdioRpc } from "../../runner/rpc.mjs";
import { providerEnvironment } from "../../runner/environment.mjs";
import { tomlValue } from "../../runner/isolation.mjs";
import { requireSettledTurn } from "../../runner/providers/codex-chat.mjs";

const command = await findProvider("codex");
assert.ok(command, "Install Codex CLI to run this local integration check.");
const root = await mkdtemp(join(tmpdir(), "tb-synthetic-cli-")),
  cwd = join(root, "cwd"),
  home = join(root, "profile");
await Promise.all([mkdir(cwd), mkdir(home)]);
const env = providerEnvironment({
  ...process.env,
  CODEX_HOME: home,
  USERPROFILE: root,
  HOME: root,
  APPDATA: root,
  LOCALAPPDATA: root,
  HTTP_PROXY: "http://127.0.0.1:1",
  HTTPS_PROXY: "http://127.0.0.1:1",
  ALL_PROXY: "http://127.0.0.1:1",
  NO_PROXY: "127.0.0.1,localhost",
});
const requests = [];
let during;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url !== "/v1/responses") {
    res.writeHead(404);
    res.end();
    return;
  }
  requests.push({
    tools: body.includes("three_body_fixture"),
    retained: body.includes("TEST_RECEIPT"),
  });
  if (requests.length === 1) {
    try {
      const other = openRPC();
      try {
        await other.request("initialize", {
          clientInfo: { name: "three_body_probe", version: "0.22.0" },
          capabilities: { experimentalApi: true },
        });
        other.notify("initialized");
        await requireSettledTurn(other, threadId);
        during = "accepted";
      } finally {
        await other.close();
      }
    } catch (error) {
      during = error.message;
    }
  }
  const text = "TEST_RECEIPT",
    item = {
      type: "message",
      id: "msg" + requests.length,
      role: "assistant",
      phase: "final_answer",
      status: "completed",
      content: [{ type: "output_text", text }],
    };
  const response = {
    id: "resp" + requests.length,
    object: "response",
    model: "gpt-5",
    status: "completed",
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  const frames = [
    {
      type: "response.created",
      response: { ...response, status: "in_progress", output: [] },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      delta: text,
    },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ];
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    frames
      .map((f) => "event: " + f.type + "\ndata: " + JSON.stringify(f) + "\n\n")
      .join(""),
  );
});
await new Promise((resolve, reject) =>
  server.once("error", reject).listen(0, "127.0.0.1", resolve),
);
const fixture = {
  name: "Fixture",
  base_url: "http://127.0.0.1:" + server.address().port + "/v1",
  wire_api: "responses",
  supports_websockets: false,
  requires_openai_auth: false,
  request_max_retries: 0,
  stream_max_retries: 0,
};
const profile = "three_body_chat";
const options = {
  model: "gpt-5",
  modelProvider: "fixture",
  permissions: profile,
  cwd,
  approvalPolicy: "never",
  serviceTier: "default",
  config: {
    project_doc_max_bytes: 0,
    "features.shell_tool": false,
    "features.unified_exec": false,
    "features.hooks": false,
    "features.memories": false,
    mcp_servers: {},
    web_search: "disabled",
    model_post_turn_compact_threshold_percent: 85,
  },
};
let threadId;
async function turn(rpc, compact) {
  let lifecycle = false,
    resolve;
  const done = new Promise((r) => {
    resolve = r;
  });
  const receive = (f) => {
    if (f.params?.threadId !== threadId) return;
    if (
      f.method === "item/completed" &&
      f.params.item?.type === "contextCompaction"
    )
      lifecycle = true;
    if (f.method === "turn/completed") resolve(f.params.turn.status);
  };
  rpc.on("notification", receive);
  const timeout = setTimeout(() => resolve("timeout"), 40000);
  try {
    if (compact) await rpc.request("thread/compact/start", { threadId });
    else
      await rpc.request("turn/start", {
        threadId,
        input: [{ type: "text", text: "TEST_LOCAL_ONLY", text_elements: [] }],
        permissions: profile,
        environments: [],
      });
    assert.equal(await done, "completed");
    if (compact) assert.equal(lifecycle, true);
  } finally {
    rpc.off("notification", receive);
    clearTimeout(timeout);
  }
}
function openRPC() {
  return new StdioRpc(
    command,
    [
      "-c",
      "model_providers.fixture=" + tomlValue(fixture),
      "-c",
      'model_provider="fixture"',
      "-c",
      'cli_auth_credentials_store="file"',
      "-c",
      "permissions." +
        profile +
        "=" +
        tomlValue({
          filesystem: { ":minimal": "read", [cwd]: "read" },
          network: { enabled: false },
        }),
      "-c",
      "mcp_servers={}",
      "-c",
      "features.hooks=false",
      "-c",
      "features.apps=false",
      "-c",
      'default_permissions="three_body_chat"',
      "app-server",
      "--listen",
      "stdio://",
    ],
    { cwd, env, timeoutMs: 20000 },
  );
}
try {
  for (const mode of ["thread/start", "thread/resume", "thread/resume"]) {
    const rpc = openRPC();
    rpc.on("request", (f) => rpc.rejectRequest(f.id));
    try {
      await rpc.request("initialize", {
        clientInfo: {
          name: threadId ? "three_body_chat" : "local_fixture_origin",
          version: "0.22.0",
        },
        capabilities: { experimentalApi: true },
      });
      rpc.notify("initialized");
      const acct = await rpc.request("account/read", { refreshToken: false });
      if (acct.account)
        throw Error(
          "Aborted. No account should be present in the isolated home.",
        );
      let previousTurn;
      if (threadId) {
        // Confirm a different client can find this specific idle thread using
        // the installed CLI's catalog protocol before reading or resuming it.
        // The empty fixture home has no subscription to filter by account.
        const list = await rpc.request("thread/list", {
          archived: false,
          limit: 80,
          sortKey: "updated_at",
          sourceKinds: ["cli", "vscode", "appServer"],
          useStateDbOnly: true,
          includedThreadIds: [threadId],
        });
        assert.equal(list.data.length, 1);
        assert.equal(list.data[0].id, threadId);
        assert.notEqual(list.data[0].originator, "three_body_chat");
        assert.ok(["idle", "notLoaded"].includes(list.data[0].status.type));
        const r = await rpc.request("thread/read", {
          threadId,
          includeTurns: false,
        });
        assert.equal(r.thread.id, threadId);
        assert.equal(during, "SESSION_BUSY");
        previousTurn = await requireSettledTurn(rpc, threadId);
      }
      const t = await rpc.request(
        mode,
        threadId
          ? { ...options, threadId, excludeTurns: true }
          : {
              ...options,
              ephemeral: false,
              environments: [],
              dynamicTools: [
                {
                  type: "function",
                  name: "three_body_fixture",
                  description: "No action",
                  inputSchema: {
                    type: "object",
                    properties: {},
                    required: [],
                    additionalProperties: false,
                  },
                },
              ],
              allowProviderModelFallback: false,
            },
      );
      assert.equal(t.thread.ephemeral, false);
      assert.equal(t.activePermissionProfile?.id, profile);
      assert.equal(t.thread.status.type, "idle");
      if (threadId) assert.equal(t.thread.id, threadId);
      threadId = t.thread.id;
      if (mode === "thread/resume") {
        await requireSettledTurn(rpc, threadId, previousTurn);
        if (requests.length === 1) await turn(rpc, true);
      }
      await turn(rpc, false);
    } finally {
      await rpc.close();
    }
  }
  assert.equal(requests.length, 4);
  assert.ok(requests[0].tools && !requests[0].retained);
  assert.ok(requests[1].retained);
  assert.ok(requests[2].tools && requests[2].retained);
  assert.ok(requests[3].tools && requests[3].retained);
  console.log(
    "Codex CLI rejected an overlapping turn, resumed twice in separate processes, retained context and restored tools after compaction against an isolated localhost model.",
  );
} finally {
  server.close();
  if (root.startsWith(join(tmpdir(), "tb-synthetic-cli-")))
    await rm(root, {
      recursive: true,
      maxRetries: 4,
      retryDelay: 120,
      force: true,
    });
}
