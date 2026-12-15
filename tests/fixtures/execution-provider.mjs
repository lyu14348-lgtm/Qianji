// Explicit wire fixture. Never contacts a model or represents native permission enforcement.
import { createInterface } from "node:readline";
const mode = process.argv[2] || "complete";
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const notify = (method, params) => send({ method, params });
const finish = (status) =>
  notify("turn/completed", {
    threadId: "thread-fixture",
    turn: { id: "turn-fixture", status },
  });
const input = createInterface({ input: process.stdin });
let responseCount = 0;
input.on("line", (line) => {
  const f = JSON.parse(line);
  const reply = (result) => send({ id: f.id, result });
  if (!f.method) {
    if (mode === "help-completes" && f.id === "help-call" && f.result?.success)
      finish("completed");
    if (
      mode === "collaboration" &&
      ["collab-read", "collab-plan"].includes(f.id) &&
      f.result?.success
    ) {
      responseCount++;
      if (responseCount === 2) {
        notify("item/completed", {
          threadId: "thread-fixture",
          turnId: "turn-fixture",
          item: {
            type: "agentMessage",
            id: "final",
            text: "A public fixture plan was proposed",
          },
        });
        finish("completed");
      }
    }
    if (f.id === "forged-approval" && f.error) responseCount++;
    if (f.id === "tool-duplicate" && f.result?.success) responseCount++;
    if (f.id === "tool-first" && f.result?.success) responseCount++;
    if (f.id === "foreign-tool" && f.error) responseCount++;
    if (mode === "tools" && responseCount === 4) {
      notify("item/completed", {
        threadId: "thread-fixture",
        turnId: "turn-fixture",
        item: {
          type: "agentMessage",
          id: "final",
          text: "Public collaboration completed in fixture",
        },
      });
      finish("completed");
    }
    return;
  }
  if (f.method === "initialize")
    return reply({ userAgent: "execution-fixture" });
  if (f.method === "thread/start") {
    if (
      f.params.allowProviderModelFallback !== false ||
      f.params.approvalPolicy !== "never" ||
      f.params.dynamicTools.length !== (f.params.config['features.shell_tool']===false?7:8) ||
      f.params.serviceTier !== "default"
    )
      process.exit(42);
    return reply({ thread: { id: "thread-fixture" } });
  }
  if (f.method === "turn/start") {
    if (
      f.params.effort !== "low" ||
      f.params.additionalContext.group.kind !== "untrusted"
    )
      process.exit(43);
    if (mode === "lost-start") return process.exit(0);
    // Exercise messages arriving before the turn/start response.
    notify("item/completed", {
      threadId: "foreign",
      turnId: "turn-fixture",
      item: { type: "agentMessage", id: "wrong", text: "MUST_NOT_APPEAR" },
    });
    notify("item/completed", {
      threadId: "thread-fixture",
      turnId: "turn-fixture",
      item: { type: "agentMessage", id: "final", text: "Fixture answer" },
    });
    reply({ turn: { id: "turn-fixture", status: "inProgress" } });
    if (["help", "help-completes"].includes(mode)) {
      send({
        id: "help-call",
        method: "item/tool/call",
        params: {
          threadId: "thread-fixture",
          turnId: "turn-fixture",
          callId: "help-fixture",
          tool: "three_body_request_help",
          arguments: {
            question: "Fixture question",
            checkpoint: "Fixture checkpoint",
            acceptance: "Fixture acceptance",
            sourceSeqs: [1],
          },
        },
      });
    } else if (mode === "tools") {
      send({
        id: "forged-approval",
        method: "item/commandExecution/requestApproval",
        params: { threadId: "thread-fixture", turnId: "turn-fixture" },
      });
      for (const id of ["tool-first", "tool-duplicate"])
        send({
          id,
          method: "item/tool/call",
          params: {
            threadId: "thread-fixture",
            turnId: "turn-fixture",
            callId: "call-fixture",
            tool: "three_body_post_message",
            arguments: { body: "Fixture public message" },
          },
        });
      send({
        id: "foreign-tool",
        method: "item/tool/call",
        params: {
          threadId: "foreign",
          turnId: "turn-fixture",
          callId: "call-wrong",
          tool: "three_body_post_message",
          arguments: { body: "MUST_NOT_POST" },
        },
      });
    } else if (mode === "collaboration") {
      for (const [id, tool, args] of [
        ["collab-read", "three_body_read_collaboration", {}],
        [
          "collab-plan",
          "three_body_propose_plan",
          {
            policyVersion: 1,
            summary: "Fixture plan",
            sourceSeqs: [1],
            nodes: [
              {
                key: "one",
                title: "Fixture task",
                goal: "Fixture goal",
                acceptance: "Fixture evidence",
                agentId: "agent-fixture",
                dependsOn: [],
              },
            ],
          },
        ],
      ])
        send({
          id,
          method: "item/tool/call",
          params: {
            threadId: "thread-fixture",
            turnId: "turn-fixture",
            callId: id,
            tool,
            arguments: args,
          },
        });
    } else if (mode === "complete") finish("completed");
    return;
  }
  if (f.method === "turn/interrupt") {
    reply({});
    if (mode !== "no-stop-ack") finish("interrupted");
  }
});
