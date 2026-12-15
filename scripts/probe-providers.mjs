import { discoverProvider } from "../runner/discovery.mjs";
import { mkdir, writeFile } from "node:fs/promises";
const args = process.argv.slice(2);
const provider =
  args.find((a) => ["codex", "antigravity", "qoder"].includes(a)) || "codex";
const result = await discoverProvider(provider);
const summary = {
  provider,
  status: result.status,
  version: result.version,
  planDetected: !!result.plan,
  accountIdentityDetected: !!result.accountRef,
  modelCount: result.models?.length || 0,
  quotaPoolCount: result.quota?.length || 0,
  modelError: result.modelError ?? null,
  quotaError: result.quotaError ?? null,
  capturedAt: result.capturedAt,
  rawIdentityOmitted: true,
  modelTurnStarted: false,
};
if (args.includes("--save-evidence")) {
  await mkdir("docs/evidence", { recursive: true });
  await writeFile(
    `docs/evidence/${provider}-discovery.json`,
    JSON.stringify(summary, null, 2),
  );
}
// The adapter returns a strict safe projection, never raw account/session credential data.
console.log(
  JSON.stringify(args.includes("--summary") ? summary : result, null, 2),
);
