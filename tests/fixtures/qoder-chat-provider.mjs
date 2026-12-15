const args = process.argv.slice(2);
const value = (k) => args[args.indexOf(k) + 1];
const settings = JSON.parse(value("--settings"));
if (
  !args.includes("--print") ||
  value("--tools") !== "" ||
  value("--disallowed-tools") !== "*" ||
  settings.permissions.deny.join() !== "*" ||
  value("--permission-mode") !== "dont_ask" ||
  value("--setting-sources") !== "" ||
  !args.includes("--strict-mcp-config") ||
  !args.includes("--no-session-persistence") ||
  value("--max-turns") !== "1" ||
  value("--max-model-request-retries") !== "0" ||
  process.env.OPENAI_API_KEY ||
  process.env.QODER_PERSONAL_ACCESS_TOKEN
)
  process.exit(45);
const mode = value("--model");
const emit = (f) =>
  process.stdout.write(
    JSON.stringify({ session_id: "qoder-test", ...f }) + "\n",
  );
emit({
  type: "system",
  subtype: "init",
  permissionMode: mode === "unsafe" ? "bypassPermissions" : "dontAsk",
  apiKeySource: "none",
  tools: ["ImageUnderstand", "mcp_call", "mcp_get", "mcp_list"],
  mcp_servers: [],
});
if (mode === "timeout") await new Promise(() => setInterval(() => {}, 1000));
else if (mode === "tool")
  emit({
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", name: "Bash", input: { command: "outside" } },
      ],
    },
  });
else if (mode === "forged")
  emit({
    type: "assistant",
    session_id: "foreign",
    message: { content: [{ type: "text", text: "FORGED" }] },
  });
else if (["auth", "quota"].includes(mode))
  emit({
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    error_code: mode === "auth" ? 105 : 118,
    errors: ["redacted"],
  });
else {
  emit({
    type: "assistant",
    message: { content: [{ type: "text", text: "Qoder fixture reply" }] },
  });
  emit({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Qoder fixture reply",
    usage: { input_tokens: 0 },
  });
}
