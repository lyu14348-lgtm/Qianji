import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplication } from "../server/index.mjs";
import { CodexAdapter } from "../runner/providers/codex.mjs";
import { resolve } from "node:path";
export default async function () {
  const dataDir = await mkdtemp(join(tmpdir(), "three-body-ui-"));
  const app = createApplication({
    requireEmailVerification: false,
    dataDir,
    origins: ["http://127.0.0.1:4320"],
    serveStatic: true,
    discovery: async (provider) => ({
      provider,
      status: provider === "codex" ? "login_required" : "not_installed",
      plan: null,
      models:
        provider === "codex"
          ? [
              {
                id: "balanced-ui-fixture",
                name: "Balanced UI fixture",
                isDefault: true,
              },
            ]
          : [],
      quota: [],
      capturedAt: new Date().toISOString(),
      allowExtraCost: false,
    }),
    loginFactory: async () =>
      new CodexAdapter({
        command: process.execPath,
        args: [resolve("tests/fixtures/rpc-provider.mjs"), "login-wait"],
      }),
  });
  await new Promise((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(4320, "127.0.0.1", resolve);
  });
  return async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  };
}
