// Launched ONLY inside the verified native sandbox, with a host-written read-only spec.
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
const spec = JSON.parse(await readFile(process.argv[2], "utf8"));
if (
  !spec ||
  typeof spec.executable !== "string" ||
  !Array.isArray(spec.args) ||
  typeof spec.cwd !== "string" ||
  !spec.env
)
  throw new Error("Invalid local verification spec");
const child = spawn(spec.executable, spec.args, {
  cwd: spec.cwd,
  env: spec.env,
  shell: false,
  windowsHide: true,
  stdio: ["ignore", "inherit", "inherit"],
});
child.once("error", () => {
  process.exitCode = 125;
});
child.once("close", (code, signal) => {
  process.exitCode = signal || !Number.isInteger(code) ? 125 : code;
});
