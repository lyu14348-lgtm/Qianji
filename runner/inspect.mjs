import { release, hostname } from "node:os";
// Inspection only: no shell, account login, device pairing or process execution.
console.log(
  JSON.stringify(
    {
      platform: process.platform,
      release: release(),
      hostname: hostname(),
      node: process.version,
      paired: false,
      executionAllowed: false,
      isolation: { status: "unverified" },
      providers: ["codex", "antigravity", "qoder"].map((id) => ({
        id,
        connected: false,
        models: null,
        plan: null,
        quota: null,
      })),
      reason: "真实CLI适配、设备配对和隔离验证尚未完成",
    },
    null,
    2,
  ),
);
