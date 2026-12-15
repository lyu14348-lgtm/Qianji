import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { buildDeskTap } from "../../scripts/build-desk-tap.mjs";

const run = promisify(execFile);
const base = await mkdtemp(resolve(".cache/desktop-stage-tap-"));
const folder = join(base, "desktop");
const fx = join(
  process.env.SystemRoot || "C:\\Windows",
  "Microsoft.NET",
  "Framework64",
  "v4.0.30319",
);
const opts = { cwd: folder, windowsHide: true, shell: false, timeout: 20000 };
try {
  await mkdir(folder);
  await buildDeskTap(folder); // Compile only. Never run the live desktop entry point.
  const fixture = join(folder, "TapFixture.exe");
  await run(
    join(fx, "csc.exe"),
    [
      "/nologo",
      "/noconfig",
      "/target:exe",
      "/platform:x64",
      "/main:DeskTapFixture",
      "/out:" + fixture,
      "/reference:" + join(fx, "System.dll"),
      "/reference:" + join(fx, "System.Xaml.dll"),
      ...[
        "WindowsBase",
        "UIAutomationClient",
        "UIAutomationTypes",
        "UIAutomationProvider",
        "PresentationCore",
        "PresentationFramework",
      ].map((name) => "/reference:" + join(fx, "WPF", name + ".dll")),
      resolve("desktop/DeskTap.cs"),
      resolve("tests/native/DeskTapFixture.cs"),
    ],
    opts,
  );
  const result = await run(fixture, [], opts);
  console.log(result.stdout.trim());
} finally {
  if (base.startsWith(resolve(".cache/desktop-stage-tap-"))) {
    await rm(base, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }
}
