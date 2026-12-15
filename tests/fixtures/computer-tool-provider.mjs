// Offline Codex app-server double. Every turn runs in a fresh child process.
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
const emit = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const scope = { threadId: "fixture-thread", turnId: "fixture-turn" };
function call(id, tool, args, extra = {}) {
  emit({
    id,
    method: "item/tool/call",
    params: {
      ...scope,
      namespace: null,
      callId: id,
      tool: "three_body_" + tool,
      arguments: args,
      ...extra,
    },
  });
}
function finish(text) {
  emit({
    method: "item/completed",
    params: {
      ...scope,
      item: { id: "answer", type: "agentMessage", phase: "final_answer", text },
    },
  });
  emit({
    method: "turn/completed",
    params: {
      threadId: scope.threadId,
      turn: { id: scope.turnId, status: "completed" },
    },
  });
}
let model,
  started = false;
const url = { url: "https://example.org/" };
const value = (frame) => {
  assert.equal(frame.result.success, true);
  return (
    frame.result.structuredContent ??
    JSON.parse(frame.result.contentItems[0].text)
  );
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  const { method, params: p, id } = frame;
  const reply = (result) => emit({ id, result });
  if (method === "initialize") return reply({});
  if (method === "thread/start") {
    assert.equal(p.approvalPolicy, "never");
    assert.equal(p.config["features.shell_tool"], false);
    assert.deepEqual(p.config.mcp_servers, {});
    assert.equal(
      p.dynamicTools.some((t) => t.name === "three_body_run_command"),
      false,
    );
    assert.ok(p.dynamicTools.some((t) => t.name === "three_body_ask_user"));
    model = p.model;
    return reply({ thread: { id: scope.threadId } });
  }
  if (method === "turn/interrupt") return reply({});
  if (method === "turn/start") {
    assert.equal(started, false);
    started = true;
    assert.equal(p.outputSchema, undefined);
    assert.equal(
      JSON.parse(p.input[0].text)[0].sourceMessage.body,
      "fixture request",
    );
    if (model === "files") {
      call("write", "write_file", {
        path: "generated.txt",
        content: "result",
        expectedHash: "absent",
      });
    } else if (model === "denied") {
      call("first", "open_url", url);
      call("queued", "list_windows", {});
    } else if (model === "wait") {
      call("wait", "ask_user", { tool: "confirm", body: "请人工确认" });
    } else if (model === "repair" || model === "malformed") {
      call("bad", "send_file", {
        path: "hidden.pdf",
        unexpected: "hidden-field",
      });
    } else {
      call("wrong", "open_url", url, { threadId: "wrong" });
      call("other", "open_url", url, { turnId: "other" });
      call("ungranted", "run_command", {
        program: "forbidden",
        args: [],
        cwd: ".",
      });
      emit({
        id: "native",
        method: "item/commandExecution/requestApproval",
        params: scope,
      });
      call("open", "open_url", url);
      call("duplicate", "open_url", url, { callId: "open" });
      call(
        "conflict",
        "open_url",
        { url: "https://invalid.example/" },
        { callId: "open" },
      );
    }
    return reply({ turn: { id: scope.turnId } });
  }
  if (["wrong", "other", "ungranted", "native", "conflict"].includes(id)) {
    assert.ok(frame.error);
    return;
  }
  if (!id) return;
  if (id === "bad") {
    assert.equal(frame.result.success, false);
    assert.match(frame.result.contentItems[0].text, /three_body_send_file/);
    assert.doesNotMatch(frame.result.contentItems[0].text, /hidden/);
    return call(
      "send",
      "send_file",
      model === "repair" ? { path: "result.pdf" } : { path: 45 },
    );
  }
  assert.equal(value(frame).ok, true);
  if (id === "write")
    return call("read", "read_file", { path: "generated.txt" });
  if (id === "read") {
    assert.equal(value(frame).result.content, "result");
    return finish("read after write");
  }
  if (id === "wait") return finish("resumed");
  if (id === "duplicate")
    return call(
      "ask",
      "ask_user",
      {
        tool: "code",
        body: "请本人在官方页面验证",
        handle: "42",
        elementId: "1.3",
      },
      { supportedResultFormat: "structuredContent" },
    );
  if (id === "ask") {
    assert.deepEqual(frame.result.structuredContent, { ok: true });
    return call("send", "send_file", { path: "report.pdf", body: "报告" });
  }
  if (id === "send") return finish("sent");
});
