import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  readdir,
  copyFile,
  access,
} from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { harmonyFingerprint } from "./harmony-source.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
if (process.platform !== "win32")
  throw new Error(
    "This build script currently expects the Windows Huawei command-line tool suite.",
  );
const tools =
  process.env.TB_HARMONY_TOOLS ||
  (process.env.DEVECO_SDK_HOME ? dirname(process.env.DEVECO_SDK_HOME) : "");
if (!tools)
  throw new Error(
    "Set TB_HARMONY_TOOLS to the extracted Huawei command-line-tools directory.",
  );
const sdk = join(tools, "sdk"),
  node = join(tools, "tool", "node", "node.exe"),
  wrapper = join(tools, "hvigor", "bin", "hvigorw.js");
await Promise.all([
  access(node),
  access(wrapper),
  access(join(sdk, "default", "sdk-pkg.json")),
]);
const version = JSON.parse(await readFile("package.json", "utf8")).version;
const appProfile = JSON.parse(
  await readFile("harmony/AppScope/app.json5", "utf8"),
);
const product = JSON.parse(
  await readFile("harmony/build-profile.json5", "utf8"),
).app.products.find((item) => item.name === "default");
if (appProfile.app.versionName !== version || !product)
  throw new Error("Native app version/product does not match this release");
const sdkMetadata = JSON.parse(
  await readFile(join(sdk, "default", "sdk-pkg.json"), "utf8"),
);
const sourceHash = await harmonyFingerprint();
await mkdir(".cache", { recursive: true });
const log = [];
const env = {
  ...process.env,
  DEVECO_SDK_HOME: sdk,
  HOS_SDK_HOME: sdk,
  JAVA_HOME: join(tools, "tool", "jre"),
  PATH: [
    join(tools, "tool", "node"),
    join(tools, "tool", "jre", "bin"),
    process.env.PATH,
  ].join(";"),
  HVIGOR_USER_HOME: process.env.HVIGOR_USER_HOME || resolve(".cache/hvigor"),
  npm_config_cache: process.env.npm_config_cache || resolve("../.npm-cache"),
};
const child = spawn(
  node,
  [
    wrapper,
    "--mode",
    "module",
    "-p",
    "product=default",
    "-p",
    "module=entry@default",
    "-p",
    "buildMode=debug",
    "assembleHap",
    "--no-daemon",
  ],
  {
    cwd: resolve("harmony"),
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  },
);
for (const stream of [child.stdout, child.stderr])
  stream.on("data", (chunk) => {
    log.push(chunk.toString());
    process.stdout.write(chunk);
  });
const code = await new Promise((resolve, reject) => {
  child.once("error", reject);
  child.once("close", resolve);
});
const plainLog = log.join("").replace(/\x1b\[[0-9;]*m/g, "");
await writeFile(".cache/harmony-build.log", plainLog);
if (code !== 0 || !plainLog.includes("BUILD SUCCESSFUL"))
  throw new Error("HarmonyOS compile failed. See .cache/harmony-build.log");
if (sourceHash !== (await harmonyFingerprint()))
  throw new Error("Harmony source changed during compilation");
const output = resolve("harmony/entry/build/default/outputs/default");
const artifacts = (await readdir(output)).filter((name) =>
  name.endsWith("-unsigned.hap"),
);
if (artifacts.length !== 1)
  throw new Error("Expected exactly one unsigned HAP");
const artifact = join(output, artifacts[0]);
const data = await readFile(artifact),
  sha256 = createHash("sha256").update(data).digest("hex");
const destination = resolve(`releases/${version}/harmony`);
await mkdir(destination, { recursive: true });
const hap = join(destination, `three-body-v${version}-unsigned.hap`);
await copyFile(artifact, hap);
const evidence = {
  version,
  capturedAt: new Date().toISOString(),
  mode: "code_only",
  arktsBuild: "passed",
  sourceHash,
  sdk: sdkMetadata.data || sdkMetadata,
  minimumCompatibleSdk: product.compatibleSdkVersion,
  targetSdk: product.targetSdkVersion,
  signed: false,
  phoneTested: false,
  emulatorLaunched: false,
  realServerConnected: false,
  warnings: (plainLog.match(/WARN:/g) || []).length,
  artifact: hap,
  sha256,
  bytes: data.length,
  limitations: [
    "A Huawei signing identity and a device-specific profile are required before device installation.",
    "Compilation does not prove visual, keyboard, Push or device compatibility behavior.",
  ],
};
await mkdir("docs/evidence", { recursive: true });
await writeFile(
  `docs/evidence/harmony-build-v${version}.json`,
  JSON.stringify(evidence, null, 2),
);
await writeFile(
  join(destination, "manifest.json"),
  JSON.stringify(evidence, null, 2),
);
console.log(JSON.stringify(evidence));
