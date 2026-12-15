import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  cp,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { sourceFingerprint } from "./source-fingerprint.mjs";
import { buildDeskTap } from "./build-desk-tap.mjs";
const root = resolve(".");
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const electronPackage = JSON.parse(
  await readFile("node_modules/electron/package.json", "utf8"),
);
if (electronPackage.version !== pkg.devDependencies.electron)
  throw new Error("Installed Electron must match the pinned package version");
const electronChecksums = JSON.parse(
  await readFile("node_modules/electron/checksums.json", "utf8"),
);
const electronArchive = `electron-v${electronPackage.version}-win32-x64.zip`;
if (!/^[a-f0-9]{64}$/i.test(electronChecksums[electronArchive] || ""))
  throw new Error("Pinned Electron archive checksum is missing");
const evidence = JSON.parse(
  await readFile(`docs/evidence/code-checks-v${pkg.version}.json`, "utf8"),
);
if (
  evidence.version !== pkg.version ||
  evidence.mode !== "code_only" ||
  evidence.build !== "passed" ||
  evidence.sourceHash !== (await sourceFingerprint())
)
  throw new Error(
    "Run npm run verify:code for this exact source before packaging",
  );
await mkdir(".cache", { recursive: true });
const stage = await mkdtemp(resolve(".cache/desktop-stage-"));
try {
  // An explicit source allowlist avoids shipping credentials, developer files, tests or databases.
  for (const directory of ["desktop", "server", "runner", "dist"])
    await cp(join(root, directory), join(stage, directory), {
      recursive: true,
    });
  await buildDeskTap(join(stage, "desktop"));
  for (const name of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"])
    await cp(join(root, name), join(stage, name));
  await mkdir(join(stage, "node_modules"), { recursive: true });
  await cp(
    join(root, "node_modules/nodemailer"),
    join(stage, "node_modules/nodemailer"),
    { recursive: true },
  );
  await writeFile(
    join(stage, "package.json"),
    JSON.stringify({
      name: pkg.name,
      productName: "Qianji",
      version: pkg.version,
      main: "desktop/main.cjs",
      license: pkg.license,
      author: "Qianji contributors",
    }),
  );
  const output = await packager({
    dir: stage,
    // Keep the installed executable path stable for upgrades and launchers.
    name: "ThreeBodyProblem",
    out: resolve("releases", pkg.version),
    platform: "win32",
    arch: "x64",
    electronVersion: pkg.devDependencies.electron,
    asar: false,
    prune: false,
    overwrite: false,
    // The installed, lockfile-pinned Electron package supplies official hashes.
    // Verify cached archives without a redundant network checksum request.
    download: {
      cacheRoot: resolve("../.electron-cache"),
      checksums: { [electronArchive]: electronChecksums[electronArchive] },
    },
    appVersion: pkg.version,
    icon: join(stage, "desktop/app-icon.ico"),
    win32metadata: {
      ProductName: "千机 · Qianji",
      FileDescription: "千机 · Qianji",
    },
  });
  const distribution = output[0];
  if (process.platform === "win32") {
    const expected = resolve(
      "releases",
      pkg.version,
      "ThreeBodyProblem-win32-x64",
    );
    if (resolve(distribution) !== expected)
      throw new Error("Unexpected desktop distribution directory");
    // The allowlisted program files contain no user data. Chromium sandbox
    // tokens need read/execute access even when the build parent has a
    // developer-specific AppContainer ACE. Never grant write or touch data.
    execFileSync(
      join(process.env.SystemRoot || "C:\\Windows", "System32", "icacls.exe"),
      [expected, "/grant", "*S-1-15-2-1:(OI)(CI)(RX)"],
      { windowsHide: true, shell: false, stdio: "pipe" },
    );
  }
  const files = {};
  async function inventory(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await inventory(path);
      else
        files[relative(distribution, path).replaceAll("\\", "/")] = createHash(
          "sha256",
        )
          .update(await readFile(path))
          .digest("hex");
    }
  }
  await inventory(distribution);
  await writeFile(
    join(distribution, "three-body-build.json"),
    JSON.stringify(
      {
        version: pkg.version,
        createdAt: new Date().toISOString(),
        electron: pkg.devDependencies.electron,
        platform: "win32",
        arch: "x64",
        previewOnly: true,
        codeSigned: false,
        sourceAllowlist: true,
        personalDataIncluded: false,
        appContainerProgramReadOnlyAccess: process.platform === "win32",
        verificationMode: "code_only",
        runtimeVerified: false,
        files,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      directory: distribution,
      fileCount: Object.keys(files).length,
      previewOnly: true,
      codeSigned: false,
    }),
  );
} finally {
  const checked = resolve(stage);
  if (
    !checked.startsWith(resolve(".cache") + "\\") &&
    !checked.startsWith(resolve(".cache") + "/")
  )
    throw new Error("Unexpected staging directory");
  await rm(checked, { recursive: true, force: true });
}
