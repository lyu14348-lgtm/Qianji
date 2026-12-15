import { spawn } from "node:child_process";
import { createServer } from "vite";
const api = spawn(process.execPath, ["server/index.mjs"], {
  stdio: "inherit",
  env: process.env,
});
const args = process.argv.slice(2);
const value = (key, fallback) =>
  args.includes(key) ? args[args.indexOf(key) + 1] : fallback;
const vite = await createServer({
  server: {
    host: value("--host", "127.0.0.1"),
    port: Number(value("--port", "4173")),
    strictPort: true,
  },
});
try {
  await vite.listen();
  vite.printUrls();
} catch (error) {
  api.kill();
  await vite.close();
  throw error;
}
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await vite.close();
  api.kill();
  process.exit();
}
process.on("SIGINT", close);
process.on("SIGTERM", close);
api.on("exit", (code) => {
  if (!closing) {
    console.error("Coordinator exited:", code);
    close();
  }
});
