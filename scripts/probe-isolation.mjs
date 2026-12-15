import { probeWindowsIsolation } from "../runner/isolation.mjs";
import { mkdir, writeFile } from "node:fs/promises";
const mode = process.argv[2] || "elevated";
const result = await probeWindowsIsolation({ mode });
await mkdir("docs/evidence", { recursive: true });
await writeFile(
  "docs/evidence/windows-isolation-" + mode + ".json",
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify(result));
if (result.status !== "verified") process.exitCode = 1;
