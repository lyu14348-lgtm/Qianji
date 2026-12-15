import { createInterface } from "node:readline";
const mode = process.argv[2];
let asked = false;
const reply = (id, result) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const f = JSON.parse(line);
  if (f.method === "initialize")
    reply(f.id, {
      protocolVersion: 1,
      agentInfo: { name: "fixture" },
      agentCapabilities: {},
    });
  else if (f.method === "session/new") {
    if (mode === "auth")
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: f.id,
          error: { code: -32000, message: "fixture" },
        }) + "\n",
      );
    else {
      asked = f.id;
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "fs/write_text_file",
          params: { path: "outside", content: "denied" },
        }) + "\n",
      );
    }
  } else if (f.id === 99 && f.error)
    reply(asked, {
      sessionId: "fixture",
      models: {
        currentModelId: "fixture-model",
        availableModels: [{ modelId: "fixture-model", name: "Fixture model" }],
      },
    });
  else if (f.method === "session/prompt") process.exit(4);
});
