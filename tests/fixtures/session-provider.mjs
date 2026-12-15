// Disconnected CLI protocol fixture. Never invokes a provider or accesses an account.
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const emit = (f) => process.stdout.write(JSON.stringify(f) + "\n");
const args = process.argv.slice(2);
const arg = (name) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const linked = "00000000-0000-7000-a000-000000000001";
if (args.join(" ") === "status -o json") {
  emit({
    logged_in: true,
    user_id: "fixture",
    auth_source: "local",
    login_method: "browser",
    allow_byok: 0,
  });
} else if (args.join(" ") === "login --status") {
  console.log("Signed in");
} else if (args[0] === "conversations") {
  console.log("busy-session  1 MB 2026-12-13 active busy");
} else if (["acp", "--acp"].includes(args[0])) {
  createInterface({ input: process.stdin }).on("line", (line) => {
    const f = JSON.parse(line);
    const respond = (result) => emit({ id: f.id, result });
    if (f.method === "initialize")
      return respond({
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { list: {}, resume: {} } },
      });
    assert.equal(
      f.method,
      "session/list",
      "catalog must not load or replay turns",
    );
    const item = (id) => ({
      sessionId: id,
      cwd: f.params.cwd,
      title: "Fixture title",
      updatedAt: "2026-12-13T00:00:00Z",
      preview: "never return",
    });
    if (!f.params.cursor)
      return respond({
        sessions: [
          { ...item("other"), cwd: process.cwd() },
          { ...item("child"), parentSessionId: linked },
          { ...item("archived"), archived: true },
          { ...item("busy"), active: true },
          item("--dangerous"),
          ...(args[0] === "acp" ? [item("busy-session")] : []),
        ],
        nextCursor: "more",
      });
    assert.equal(f.params.cursor, "more");
    respond({ sessions: [item(linked)] });
  });
} else if (args.includes("--print")) {
  const id = arg("--resume") || arg("--conversation") || randomUUID();
  const answer = JSON.stringify({
    action: "reply",
    body:
      (arg("--resume") || arg("--conversation") ? "resumed:" : "started:") + id,
  });
  if (args.includes("--permission-mode")) {
    assert.equal(arg("--tools"), "");
    assert.equal(arg("--permission-mode"), "dont_ask");
    assert.equal(arg("--disallowed-tools"), "*");
    assert.ok(!args.includes("--no-session-persistence"));
    emit({
      type: "system",
      subtype: "init",
      permissionMode: "dontAsk",
      session_id: id,
      apiKeySource: "oauth",
      tools: [],
      mcp_servers: [],
    });
    emit({
      type: "result",
      session_id: id,
      subtype: "success",
      is_error: false,
      result: answer,
    });
  } else {
    assert.equal(JSON.parse(arg("--settings")).toolPermission, "strict");
    emit({
      event: "init",
      conversation_id: id,
      init: { permission_mode: "strict" },
    });
    if (arg("--model") === "foreign")
      emit({
        event: "step_update",
        conversation_id: id,
        step_update: {
          conversation_id: randomUUID(),
          step_type: "agent_response",
          text_delta: "must not be consumed",
        },
      });
    emit({
      event: "result",
      result: { status: "SUCCESS", conversation_id: id, response: answer },
    });
  }
} else {
  const item = (id) => ({
    id,
    name: "Desktop",
    preview: "Do not send previews",
    status: { type: "idle" },
    updatedAt: 45,
    ephemeral: false,
  });
  let threadId,
    mode,
    compacted = false;
  const event = (method, params) =>
    emit({ method, params: { threadId, ...params } });
  createInterface({ input: process.stdin }).on("line", (line) => {
    const f = JSON.parse(line),
      p = f.params,
      respond = (result) => emit({ id: f.id, result });
    if (f.method === "initialize") return respond({});
    if (f.method === "account/read")
      return respond({
        userId: "demo",
        workspaceRouting: { chatgptAccountId: "workspace" },
        account: { type: "chatgpt" },
      });
    if (f.method === "thread/list") {
      assert.equal(p.currentAccountOnly, true);
      return respond({
        data: [
          item(linked),
          { ...item(randomUUID()), status: { type: "active" } },
          { ...item(randomUUID()), ephemeral: true },
          { ...item(randomUUID()), originator: "three_body_chat" },
        ],
      });
    }
    if (f.method === "thread/read")
      return respond({ thread: item(p.threadId) });
    if (f.method === "thread/turns/list") {
      assert.deepEqual(p, {
        threadId: p.threadId,
        limit: 1,
        sortDirection: "desc",
        itemsView: "notLoaded",
      });
      return respond({
        data: [
          {
            id: "old",
            itemsView: "notLoaded",
            items: [],
            status: "completed",
            completedAt: 100,
          },
        ],
      });
    }
    if (["thread/start", "thread/resume"].includes(f.method)) {
      assert.equal(p.config.project_doc_max_bytes, 0);
      assert.equal(p.config["features.shell_tool"], false);
      assert.equal(p.approvalPolicy, "never");
      if (f.method === "thread/start") {
        assert.equal(p.ephemeral, false);
        assert.ok(
          p.dynamicTools.some((t) => t.name === "three_body_read_file"),
        );
      } else {
        assert.equal(p.excludeTurns, true);
        assert.equal(p.path, undefined);
        assert.equal(p.history, undefined);
      }
      threadId = p.threadId || randomUUID();
      mode = p.threadId ? "resumed" : "started";
      const thread = item(threadId);
      if (p.model === "busy") thread.status = { type: "active" };
      if (p.model === "foreign") thread.id = randomUUID();
      if (p.model === "missing")
        return emit({ id: f.id, error: { code: -32600 } });
      respond({
        thread,
        activePermissionProfile: { id: p.permissions },
        approvalPolicy: p.approvalPolicy,
      });
    }
    if (f.method === "thread/compact/start") {
      assert.equal(threadId, p.threadId);
      respond({});
      event("turn/started", { turn: { id: "compact", status: "inProgress" } });
      event("item/completed", {
        turnId: "compact",
        item: { type: "contextCompaction" },
      });
      compacted = true;
      event("turn/completed", { turn: { id: "compact", status: "completed" } });
    }
    if (f.method === "turn/start") {
      assert.equal(threadId, p.threadId);
      assert.ok(p.input[0].text.includes("memory-reference"));
      const body = mode + ":" + threadId + (compacted ? ":compressed" : "");
      respond({ turn: { id: "demo" } });
      event("item/completed", {
        turnId: "demo",
        item: {
          id: "reply",
          type: "agentMessage",
          phase: "final_answer",
          text: p.outputSchema
            ? JSON.stringify({ action: "reply", body })
            : body,
        },
      });
      event("turn/completed", { turn: { id: "demo", status: "completed" } });
    }
  });
}
