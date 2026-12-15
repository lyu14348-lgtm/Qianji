import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readDeploymentConfig } from "../server/deployment.mjs";
import { configuredMailer } from "../server/mail.mjs";
import { readBackupConfiguration } from "../server/backups.mjs";

export async function serverPreflight(env = process.env) {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major !== 24 || minor < 18)
    throw new Error(
      "This server package requires the validated Node 24 LTS line, version 24.18.0 or later",
    );
  if (env.TB_MODE !== "server")
    throw new Error("Server preflight requires TB_MODE=server");
  const config = await readDeploymentConfig(env);
  const backups = await readBackupConfiguration(env);
  if (!configuredMailer(env))
    throw new Error("Complete SMTP configuration is required");
  await access(resolve("dist/index.html"));
  return {
    ok: true,
    mode: "configuration_only",
    origin: config.publicOrigin,
    listener: "loopback",
    smtpConfigured: true,
    setupTokenConfigured: true,
    backupKeyConfigured: !!backups.publicKey,
    networkContacted: false,
    databaseOpened: false,
  };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(JSON.stringify(await serverPreflight()));
