// Opt-in real UI checks; all platform accounts and provider processes are fixtures.
import { execFile } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";
import { readFile, writeFile, access } from "node:fs/promises";
import { resolve } from "node:path";
import { sourceFingerprint } from "./source-fingerprint.mjs";
const execute = promisify(execFile);
if (process.env.TB_ALLOW_RUNTIME_SMOKE !== "1")
  throw new Error("Explicit opt-in TB_ALLOW_RUNTIME_SMOKE=1 is required");
const version = JSON.parse(await readFile("package.json", "utf8")).version,
  proof = JSON.parse(
    await readFile(`docs/evidence/code-checks-v${version}.json`, "utf8"),
  ),
  sourceHash = await sourceFingerprint();
if (proof.sourceHash !== sourceHash || proof.codeTests.failed !== 0)
  throw new Error(
    "Verify the exact current source before runtime smoke checks",
  );
const executable = resolve(
  "releases",
  version,
  "ThreeBodyProblem-win32-x64",
  "ThreeBodyProblem.exe",
);
await access(executable);
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run through npm run verify:runtime");
// Keep Chrome and packaged Electron from competing for desktop resources.
const checks = [];
for (const [args, env] of [
  [[npm, "run", "test:ui"], process.env],
  [
    ["scripts/test-desktop.mjs"],
    { ...process.env, TB_PACKAGED_EXECUTABLE: executable },
  ],
]) {
  try {
    const value = await execute(process.execPath, args, {
      windowsHide: true,
      maxBuffer: 2e6,
      env,
    });
    checks.push({ status: "fulfilled", value });
  } catch (reason) {
    checks.push({ status: "rejected", reason });
  }
}
for (let index = 0; index < checks.length; index++) {
  const result = checks[index];
  await writeFile(
    `.cache/runtime-${index}-v${version}.log`,
    result.status === "fulfilled"
      ? result.value.stdout + "\n" + result.value.stderr
      : String(result.reason?.stdout || "") +
          "\n" +
          String(result.reason?.stderr || result.reason),
  );
}
if (checks.some((result) => result.status === "rejected"))
  throw new Error(
    "Runtime smoke checks failed; inspect the private .cache logs",
  );
if ((await sourceFingerprint()) !== sourceHash)
  throw new Error("Source changed during runtime smoke checks");
// A clean exit can still hide skipped tests or an accidentally filtered suite.
const log = stripVTControlCharacters(checks[0].value.stdout);
const planned = Number(log.match(/^Running (\d+) tests? using /m)?.[1]);
const passed = Number(log.match(/^\s*(\d+) passed\b/m)?.[1]);
if (
  planned !== passed ||
  planned < 36 ||
  !log.includes("[app]") ||
  !log.includes("[chat]")
)
  throw new Error("Both UI suites must run in full and every test must pass");
const desktop = JSON.parse(
  await readFile("docs/evidence/desktop-packaged-tests.json", "utf8"),
);
const result = {
  version,
  capturedAt: new Date().toISOString(),
  codeSourceHash: sourceHash,
  browserFixtureTests: passed,
  packagedWindowsDesktopTest: desktop.passed === true,
  scope: "isolated_browser_and_packaged_windows_fixture_accounts",
  realProviderCalls: false,
  realEmailSent: false,
  realCloudBackupRequests: false,
  publicServerDeployed: false,
};
if (!result.packagedWindowsDesktopTest)
  throw new Error("Runtime evidence is incomplete");
await writeFile(
  `docs/evidence/runtime-smoke-v${version}.json`,
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify(result));
