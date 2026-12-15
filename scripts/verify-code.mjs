import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { sourceFingerprint } from "./source-fingerprint.mjs";
import { harmonyFingerprint } from "./harmony-source.mjs";
import { createHash } from "node:crypto";
const execute = promisify(execFile),
  npm = process.env.npm_execpath;
if (!npm) throw new Error("Run this through npm run verify:code");
const version = JSON.parse(await readFile("package.json", "utf8")).version;
await execute(process.execPath, ["scripts/localize-source.mjs"], {
  windowsHide: true,
});
let syntaxChecked = 0;
async function checkSyntax(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = directory + "/" + entry.name;
    if (entry.isDirectory()) await checkSyntax(path);
    else if (/\.(mjs|cjs)$/.test(path)) {
      await execute(process.execPath, ["--check", path], { windowsHide: true });
      syntaxChecked++;
    }
  }
}
for (const directory of ["server", "runner", "desktop", "scripts"])
  await checkSyntax(directory);
await execute(process.execPath, [npm, "run", "build"], {
  windowsHide: true,
  maxBuffer: 2000000,
});
await mkdir("docs/evidence", { recursive: true });
const report = `docs/evidence/code-tests-v${version}.xml`;
const tests = (await readdir("tests"))
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => "tests/" + name);
await execute(
  process.execPath,
  [
    "--test",
    "--test-concurrency=4",
    "--test-timeout=30000",
    "--test-reporter=junit",
    "--test-reporter-destination=" + report,
    ...tests,
  ],
  { windowsHide: true, maxBuffer: 2000000 },
);
const xml = await readFile(report, "utf8"),
  count = [...xml.matchAll(/<testcase(?:\s|>)/g)].length;
if (!count || /<(failure|error|skipped)(?:\s|>)/.test(xml))
  throw new Error("Code test report contains an unexpected result");
// A Windows-only release may reuse an unchanged, verified Harmony build.
const harmonyVersion = process.argv.includes("--desktop-only")
  ? JSON.parse(await readFile("harmony/AppScope/app.json5", "utf8")).app.versionName
  : version;
if (!/^\d+\.\d+\.\d+$/.test(harmonyVersion)) throw Error("Invalid Harmony version");
const native = JSON.parse(
  await readFile(`docs/evidence/harmony-build-v${harmonyVersion}.json`, "utf8"),
);
if (
  native.arktsBuild !== "passed" ||
  native.version !== harmonyVersion ||
  native.sourceHash !== (await harmonyFingerprint()) ||
  native.signed !== false ||
  native.phoneTested !== false
)
  throw new Error(
    "Run npm run build:harmony for the current native source before this release verification",
  );
const nativeBytes = await readFile(native.artifact);
if (createHash("sha256").update(nativeBytes).digest("hex") !== native.sha256)
  throw new Error("Native artifact changed after compilation");
const result = {
  version,
  capturedAt: new Date().toISOString(),
  mode: "code_only",
  build: "passed",
  syntaxChecked,
  codeTests: { passed: count, failed: 0 },
  harmonyBuild: {
    version: harmonyVersion,
    sourceHash: native.sourceHash,
    sha256: native.sha256,
    signed: native.signed,
    warnings: native.warnings,
  },
  sourceHash: await sourceFingerprint(),
  realProviderCalls: false,
  realEmailSent: false,
  realDesktopLaunched: false,
  realPhoneTested: false,
  realDeploymentTested: false,
  excludedChecks: [
    "Native Windows DPAPI test",
    "Real provider sign-in and model usage",
    "Browser and native desktop end-to-end",
    "HarmonyOS device installation",
    "SMTP delivery and server deployment",
  ],
  report,
};
await writeFile(
  `docs/evidence/code-checks-v${version}.json`,
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify(result));
