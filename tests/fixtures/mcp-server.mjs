import { createInterface } from "node:readline";
let initialized = false;
const emit = (f) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...f }) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const r = JSON.parse(line);
  if (r.method === "initialize")
    emit({
      id: r.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      },
    });
  else if (r.method === "notifications/initialized") initialized = true;
  else if (!initialized)
    emit({ id: r.id, error: { code: -32600, message: "not initialized" } });
  else if (r.method === "tools/list")
    emit({
      id: r.id,
      result: {
        tools: [
          {
            name: "fixture_echo",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
            },
          },
        ],
      },
    });
  else if (r.method === "tools/call")
    emit({
      id: r.id,
      result: {
        isError: false,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              echo: r.params.arguments.text,
              secret: process.env.TB_MCP_SECRET || null,
            }),
          },
        ],
      },
    });
});
