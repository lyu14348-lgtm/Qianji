import { createApplication } from "../server/index.mjs";
import { readBackupConfiguration } from "../server/backups.mjs";
import { resolve, isAbsolute, join } from "node:path";
import { readFile, writeFile, rename } from "node:fs/promises";
if (!process.parentPort || !isAbsolute(process.env.TB_DESKTOP_STORE || ""))
  throw new Error("Desktop coordinator requires its parent and data directory");
const origins = [];
const application = createApplication({
  dataDir: resolve(process.env.TB_DESKTOP_STORE),
  origins,
  serveStatic: true,
  publicRegistration: true,
  requireEmailVerification: process.env.TB_DESKTOP_TEST !== "1",
  backupConfig: await readBackupConfiguration(),
});
const portFile = join(process.env.TB_DESKTOP_STORE, "desktop-port.json");
let port = 0;
try {
  port = JSON.parse(await readFile(portFile, "utf8")).port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("Invalid desktop port");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
await new Promise((r, reject) => {
  application.server.once("error", reject);
  application.server.listen(port, "127.0.0.1", r);
});
const origin = "http://127.0.0.1:" + application.server.address().port;
if (!port) {
  await writeFile(
    portFile + ".tmp",
    JSON.stringify({ port: application.server.address().port }),
  );
  await rename(portFile + ".tmp", portFile);
}
origins.push(origin);
application.startBackups();
process.parentPort.postMessage({ kind: "ready", origin });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await application.close();
  process.exit(0);
}
process.parentPort.on("message", (event) => {
  if (event.data?.kind === "stop") void close();
});
process.on("SIGTERM", close);
