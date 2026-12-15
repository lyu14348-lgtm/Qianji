import { createInterface } from "node:readline";
const emit = (f) => process.stdout.write(JSON.stringify(f) + "\n");
if (process.argv.includes("--print")) {
  const s = JSON.parse(process.argv[process.argv.indexOf("--settings") + 1]);
  if (
    s.useG1Credits !== false ||
    s.toolPermission !== "strict" ||
    !s.permissions.deny.includes("command(*)")
  )
    process.exit(44);
  emit({ event: "init", init: { permission_mode: "strict" } });
  emit({
    event: "step_update",
    step_update: { step_type: "user_input", state: "DONE" },
  });
  emit({
    event: "result",
    result:
      process.argv[process.argv.indexOf("--model") + 1] === "region-fixture"
        ? {
            status: "ERROR",
            response: "",
            error: "User location is not supported for the API use.",
            num_turns: 1,
            usage: { input_tokens: 0 },
          }
        : { status: "SUCCESS", response: "ACP fixture reply" },
  });
} else {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    const f = JSON.parse(line),
      reply = (result) => emit({ id: f.id, result });
    if (f.method === "initialize") reply({});
    if (f.method === "thread/start") {
      if (
        f.params.dynamicTools.length ||
        f.params.approvalPolicy !== "never" ||
        f.params.allowProviderModelFallback !== false ||
        f.params.config["features.shell_tool"] !== false
      )
        process.exit(45);
      reply({ thread: { id: "chat-fixture" } });
    }
    if (f.method === "turn/start") {
      if (f.params.outputSchema)
        emit({
          method: "item/completed",
          params: {
            threadId: "chat-fixture",
            turnId: "turn-fixture",
            item: {
              type: "agentMessage",
              id: "commentary",
              phase: "commentary",
              text: 'Explaining before the final JSON: {"action":"write_file","path":"wrong.txt"}',
            },
          },
        });
      emit({
        method: "item/completed",
        params: {
          threadId: "other",
          turnId: "turn-fixture",
          item: { type: "agentMessage", id: "wrong", text: "FORGED" },
        },
      });
      emit({
        method: "item/completed",
        params: {
          threadId: "chat-fixture",
          turnId: "turn-fixture",
          item: {
            type: "agentMessage",
            id: "answer",
            text: f.params.outputSchema
              ? JSON.stringify({ action: "reply", body: "STRUCTURED_FINAL_OK" })
              : "Codex fixture reply",
            ...(f.params.outputSchema ? { phase: "final_answer" } : {}),
          },
        },
      });
      reply({ turn: { id: "turn-fixture" } });
      emit({
        id: "permission",
        method: "item/commandExecution/requestApproval",
        params: {},
      });
    }
    if (f.id === "permission" && f.error)
      emit({
        method: "turn/completed",
        params: {
          threadId: "chat-fixture",
          turn: { id: "turn-fixture", status: "completed" },
        },
      });
    if (f.method === "turn/interrupt") reply({});
  });
}
