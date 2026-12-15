import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StdioRpc } from "../rpc.mjs";
import { providerEnvironment } from "../environment.mjs";
/** Discovery never sends a prompt or approves file, terminal, authentication or permission requests. */
export async function discoverAcp(
  provider,
  { command, args, timeoutMs = 12000 } = {},
) {
  const cwd = await mkdtemp(join(tmpdir(), "three-body-discovery-"));
  const rpc = new StdioRpc(
    command,
    args || (["qwen", "qoder"].includes(provider) ? ["--acp"] : ["acp"]),
    { cwd, env: providerEnvironment(), timeoutMs },
  );
  rpc.on("request", (f) =>
    rpc.rejectRequest(
      f.id,
      -32601,
      "Read-only discovery does not grant tools or authentication",
    ),
  );
  try {
    const init = await rpc.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "three-body-discovery", version: "0.16.0" },
    });
    if (init.protocolVersion !== 1) throw Error("ACP_VERSION_UNSUPPORTED");
    let session;
    try {
      session = await rpc.request("session/new", { cwd, mcpServers: [] });
    } catch (e) {
      if (e.code === "RPC_-32000" || e.code === "RPC_-32001") {
        e.code = "AUTH_REQUIRED";
      }
      throw e;
    }
    const models = (session.models?.availableModels || [])
      .slice(0, 500)
      .filter((m) => typeof m.modelId === "string")
      .map((m) => ({
        id: m.modelId,
        name: m.name || m.modelId,
        isDefault: m.modelId === session.models.currentModelId,
      }));
    return {
      provider,
      status: "connected",
      transport: "acp-stdio",
      plan: null,
      models,
      quota: [],
      capturedAt: new Date().toISOString(),
      source: "official_acp",
      allowExtraCost: false,
      reason: "CLI 已连接；厂商未提供的会员套餐和额度显示为未知。",
      capabilities: {
        discovery: "verified",
        execution: "unverified",
        approvals: "unverified",
      },
    };
  } finally {
    await rpc.close();
    // Windows vendor children may release their working directory shortly after
    // the ACP parent exits. Cleanup failure must not replace a successful handshake.
    await rm(cwd, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 150,
    }).catch(() => {});
  }
}
